// core/notify.h on macOS: plugin notifications (Vencord's showNotification) through
// UNUserNotificationCenter, the API Phoenix uses for its own (objective-C++, -fobjc-arc).
//
// Phoenix (com.hnc.Discord) already asks for authorization at startup, so Cinder only checks the
// settings, and asks once itself only while the status is still undetermined.
//
// The notification center has one delegate, and it is Phoenix's: it handles clicks on Phoenix's
// notifications and decides how they show while Discord is in front. Cinder leaves the object in
// place and patches its class, once per class: a presentation or a response whose userInfo has
// Cinder's key is handled here and never reaches Phoenix; everything else goes to Phoenix's own
// method with the same arguments (or, where the class has none, gets what the system does without
// one). setDelegate: is patched too, so a delegate Phoenix sets later is covered the same way.
#include "core/notify.h"
#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#include <objc/runtime.h>
#include <unistd.h>
#include <atomic>
#include <map>
#include <mutex>

void vp_log(const char* fmt, ...);

namespace {

NSString* const kKey = @"cinder.notify";   // userInfo key: the notification's Cinder id

std::mutex g_mu;
std::map<uint64_t, std::function<void()>> g_click;   // by Cinder id; the newest 64
uint64_t g_next_id = 1;

// Per patched class: Phoenix's implementations (nullptr where the class had none).
struct Orig { IMP present = nullptr, respond = nullptr; };
std::map<Class, Orig> g_orig;   // under g_mu
IMP g_orig_set_delegate = nullptr;
std::atomic<bool> g_installed{false};
std::atomic<int> g_passed{0};
std::atomic<int> g_logged_status{-1};   // the authorization status last logged
std::atomic<bool> g_asked{false};       // Cinder asked for authorization in this process
std::atomic<bool> g_said_denied{false};

typedef void (*PresentFn)(id, SEL, UNUserNotificationCenter*, UNNotification*, void (^)(UNNotificationPresentationOptions));
typedef void (*RespondFn)(id, SEL, UNUserNotificationCenter*, UNNotificationResponse*, void (^)(void));
SEL sel_present() { return @selector(userNotificationCenter:willPresentNotification:withCompletionHandler:); }
SEL sel_respond() { return @selector(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:); }

// The Cinder id of a notification, or 0 for one that isn't Cinder's.
uint64_t cinder_id(UNNotification* n) {
    id v = n.request.content.userInfo[kKey];
    return [v isKindOfClass:[NSNumber class]] ? [(NSNumber*)v unsignedLongLongValue] : 0;
}

Orig orig_for(id self) {
    std::lock_guard<std::mutex> lk(g_mu);
    for (Class c = object_getClass(self); c; c = class_getSuperclass(c))
        if (auto it = g_orig.find(c); it != g_orig.end()) return it->second;
    return {};
}

// A few content-free lines show that Phoenix's own notifications still reach its delegate.
void note_passed(const char* what, id self) {
    if (g_passed.fetch_add(1) < 6) vp_log("notify: Phoenix %s passed to %s", what, class_getName(object_getClass(self)));
}

void present_cinder(void (^done)(UNNotificationPresentationOptions)) {
    done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}

void respond_cinder(uint64_t nid, UNNotificationResponse* r, void (^done)(void)) {
    std::function<void()> fn;
    if ([r.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (auto it = g_click.find(nid); it != g_click.end()) { fn = std::move(it->second); g_click.erase(it); }
    }
    vp_log("notify: clicked %llu%s", (unsigned long long)nid, fn ? "" : " (no callback)");
    if (fn) fn();   // js.cpp's callback posts to the JS thread
    done();
}

void hooked_present(id self, SEL cmd, UNUserNotificationCenter* c, UNNotification* n, void (^done)(UNNotificationPresentationOptions)) {
    if (cinder_id(n)) return present_cinder(done);
    note_passed("presentation", self);
    if (IMP f = orig_for(self).present) ((PresentFn)f)(self, cmd, c, n, done);
    else done(UNNotificationPresentationOptionNone);   // what the system does when there is no such method
}

void hooked_respond(id self, SEL cmd, UNUserNotificationCenter* c, UNNotificationResponse* r, void (^done)(void)) {
    if (uint64_t nid = cinder_id(r.notification)) return respond_cinder(nid, r, done);
    note_passed("response", self);
    if (IMP f = orig_for(self).respond) ((RespondFn)f)(self, cmd, c, r, done);
    else done();
}

const char* method_types(SEL sel) {
    objc_method_description d = protocol_getMethodDescription(@protocol(UNUserNotificationCenterDelegate), sel, NO, YES);
    return d.types ? d.types : "v@:@@@?";
}

// Patches the delegate's class once. Called with the delegate about to be set (or already set).
void patch_delegate_class(id delegate) {
    if (!delegate) return;
    Class cls = object_getClass(delegate);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (Class c = cls; c; c = class_getSuperclass(c))
            if (g_orig.count(c)) return;
    }
    Orig o;
    bool had_present = [delegate respondsToSelector:sel_present()], had_respond = [delegate respondsToSelector:sel_respond()];
    if (Method m = class_getInstanceMethod(cls, sel_present())) o.present = method_getImplementation(m);
    if (Method m = class_getInstanceMethod(cls, sel_respond())) o.respond = method_getImplementation(m);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_orig[cls] = o;
    }
    // class_replaceMethod adds the method to cls itself when it is inherited or missing, so a
    // superclass is never changed.
    class_replaceMethod(cls, sel_present(), (IMP)hooked_present, method_types(sel_present()));
    class_replaceMethod(cls, sel_respond(), (IMP)hooked_respond, method_types(sel_respond()));
    vp_log("notify: patched delegate class %s (willPresent %s, didReceive %s)", class_getName(cls),
           had_present ? "forwarded" : "added", had_respond ? "forwarded" : "added");
}

}  // namespace

// Cinder's own delegate, only when Phoenix has none (see ensure_delegate_on_main). Empty:
// patch_delegate_class gives it the two methods.
@interface CinderNotifyDelegate : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation CinderNotifyDelegate
@end

namespace {
CinderNotifyDelegate* g_own_delegate = nil;

// On the main thread.
void install_on_main() {
    static bool tried = false;
    if (tried) return;
    tried = true;
    UNUserNotificationCenter* center = [UNUserNotificationCenter currentNotificationCenter];
    if (!center) { vp_log("notify: no notification center"); return; }
    Method m = class_getInstanceMethod(object_getClass(center), @selector(setDelegate:));
    if (!m) { vp_log("notify: no -setDelegate: on %s", class_getName(object_getClass(center))); return; }
    IMP hook = imp_implementationWithBlock(^(id obj, id<UNUserNotificationCenterDelegate> d) {
        patch_delegate_class(d);
        ((void (*)(id, SEL, id))g_orig_set_delegate)(obj, @selector(setDelegate:), d);
    });
    g_orig_set_delegate = method_setImplementation(m, hook);
    // No delegate of Cinder's here: a click that launched Discord waits for Phoenix's delegate,
    // and must not be taken by another one first.
    if (id current = center.delegate) {
        vp_log("notify: Phoenix's delegate is %s", class_getName(object_getClass(current)));
        center.delegate = current;   // through the hook: patches its class, and the center sees the new methods
    }
    g_installed = true;
}

// At the first notification, on the main thread: Phoenix has had time to set its delegate. If it
// has none, Cinder's own gets the clicks (a later setDelegate: of Phoenix's replaces it).
void ensure_delegate_on_main() {
    UNUserNotificationCenter* center = [UNUserNotificationCenter currentNotificationCenter];
    if (center.delegate) return;
    vp_log("notify: Phoenix has no notification delegate, Cinder sets its own");
    g_own_delegate = [CinderNotifyDelegate new];   // the center holds its delegate weakly
    center.delegate = g_own_delegate;
}

void post_request(NSString* title, NSString* body, uint64_t nid) {
    UNMutableNotificationContent* content = [UNMutableNotificationContent new];
    content.title = title;
    content.body = body;
    content.sound = [UNNotificationSound defaultSound];
    content.userInfo = @{kKey: @(nid)};
    NSString* ident = [NSString stringWithFormat:@"cinder.%d.%llu", (int)getpid(), (unsigned long long)nid];
    UNNotificationRequest* req = [UNNotificationRequest requestWithIdentifier:ident content:content trigger:nil];
    [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:req withCompletionHandler:^(NSError* err) {
        if (err) vp_log("notify: %llu not shown: %s", (unsigned long long)nid, err.localizedDescription.UTF8String ?: "?");
        else vp_log("notify: %llu shown", (unsigned long long)nid);
    }];
}

void forget(uint64_t nid) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_click.erase(nid);
}
}  // namespace

// From install_hooks (main_mac.cpp): patch the delegate as early as possible, so a click on a
// notification from an earlier Cinder process never reaches Phoenix's delegate.
void notify_mac_install() {
    dispatch_async(dispatch_get_main_queue(), ^{ install_on_main(); });
}

void cinder_notify(const std::string& title_utf8, const std::string& body_utf8, std::function<void()> on_click) {
    if (!g_installed.load()) {
        static std::once_flag once;
        std::call_once(once, [] { vp_log("notify: off (hooks are off)"); });
        return;
    }
    static std::once_flag delegate_once;
    std::call_once(delegate_once, [] { dispatch_async(dispatch_get_main_queue(), ^{ ensure_delegate_on_main(); }); });
    NSString* title = [[NSString alloc] initWithBytes:title_utf8.data() length:title_utf8.size() encoding:NSUTF8StringEncoding] ?: @"Cinder";
    NSString* body = [[NSString alloc] initWithBytes:body_utf8.data() length:body_utf8.size() encoding:NSUTF8StringEncoding] ?: @"";
    uint64_t nid;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        nid = g_next_id++;
        if (on_click) g_click[nid] = std::move(on_click);
        while (g_click.size() > 64) g_click.erase(g_click.begin());
    }
    [[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings* s) {
        int status = (int)s.authorizationStatus;
        if (g_logged_status.exchange(status) != status) vp_log("notify: authorization status %d", status);
        switch (s.authorizationStatus) {
        case UNAuthorizationStatusAuthorized:
        case UNAuthorizationStatusProvisional:
            post_request(title, body, nid);
            return;
        case UNAuthorizationStatusNotDetermined: {
            // Phoenix normally asks first; ask only once per process, never again after an answer.
            if (g_asked.exchange(true)) { forget(nid); return; }
            UNAuthorizationOptions opts = UNAuthorizationOptionAlert | UNAuthorizationOptionSound;
            [[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:opts
                completionHandler:^(BOOL granted, NSError* err) {
                    vp_log("notify: authorization %s%s%s", granted ? "granted" : "not granted", err ? ": " : "",
                           err ? (err.localizedDescription.UTF8String ?: "?") : "");
                    if (granted) post_request(title, body, nid);
                    else forget(nid);
                }];
            return;
        }
        default: {   // denied, or a status this build doesn't know
            if (!g_said_denied.exchange(true)) vp_log("notify: notifications are not allowed for Discord, not showing them");
            forget(nid);
            return;
        }
        }
    }];
}
