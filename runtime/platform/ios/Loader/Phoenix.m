// Cinder in Discord's Phoenix client. Its interface and logic are Rust, but its host is Swift on UIKit
// and URLSession, and that is where the hooks are: PhoenixDraft.m, PhoenixMessages.m and
// PhoenixSettings.m. Discord's code is not changed. Messages and settings each keep their own note
// about crashes (Recovery.h).
#import "Phoenix.h"
#import <UIKit/UIKit.h>
#import <dlfcn.h>
#import <mach-o/dyld.h>
#import "PhoenixClient.h"
#import "PhoenixDraft.h"
#import "PhoenixMessages.h"
#import "PhoenixSettings.h"
#import "Recovery.h"

static const int64_t kStartSeconds = 10, kRowSeconds = 5;

static const void *phoenixImage(void) {
    for (uint32_t i = 0; i < _dyld_image_count(); i++) {
        const char *name = _dyld_get_image_name(i);
        if (name && strstr(name, "/PhoenixFatClient.framework/")) return _dyld_get_image_header(i);
    }
    return NULL;
}

static void after(int64_t seconds, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, seconds * NSEC_PER_SEC), dispatch_get_main_queue(), block);
}

static void hookMessages(const void *image, CinderRecovery *notes, CinderTransform transform, CinderPhoenixStatus status, dispatch_block_t draft) {
    BOOL (^ours)(const void *) = ^BOOL(const void *caller) {
        Dl_info info;
        return dladdr(caller, &info) && info.dli_fbase == image;
    };
    // The first message starts the plugin engine, so that one is watched for a crash.
    static dispatch_once_t first, reported;
    CinderTransform watched = ^NSString *(NSString *text, NSString *channel) {
        __block NSString *out;
        __block BOOL done = NO;
        dispatch_once(&first, ^{
            done = YES;
            if (![notes arm]) return;
            out = transform(text, channel);
            [notes worked];
        });
        return done ? out : transform(text, channel);
    };
    BOOL hooked = CinderHookRequests(ours, watched, ^{
        dispatch_once(&reported, ^{ dispatch_async(dispatch_get_main_queue(), ^{ status(@"messages", 0); }); });
    });
    status(hooked ? @"messages-ready" : @"messages-missing", 0);
    [CinderPhoenixClient.shared messagesHooked:hooked];
    // The request hook stays the one that counts: without it a change that the box can't make is lost.
    if (!hooked) return;
    BOOL drafts = CinderHookDrafts(@"send", ^BOOL(UIView *box) { return CinderIsMessageBox(box); }, watched, draft);
    status(drafts ? @"draft-ready" : @"draft-missing", 0);
}

static void hookSettings(CinderRecovery *notes, dispatch_block_t open, CinderPhoenixStatus status) {
    Class box = NSClassFromString(@"_TtC14LibdiscordHost9ScrollBox");
    if (![box isSubclassOfClass:UIScrollView.class]) return status(@"settings-missing", 0);
    __block BOOL shown = NO;
    CinderReplaceMethod(box, @selector(layoutSubviews), ^id(IMP original) {
        return ^(UIScrollView *scroll) {
            ((void (*)(id, SEL))original)(scroll, @selector(layoutSubviews));
            @try {
                if (!CinderPlaceSettingsRow(scroll, open, ^BOOL { return shown || [notes arm]; }) || shown) return;
                shown = YES;
                after(kRowSeconds, ^{ [notes worked]; });
                status(@"settings", 0);
            } @catch (NSException *) {}
        };
    });
    // Phoenix's boxes and navigator can list their elements for VoiceOver themselves.
    for (NSString *name in @[@"_TtC14LibdiscordHost9ScrollBox", @"_TtC14LibdiscordHost7BoxView", @"_TtC14LibdiscordHost12NavigatorBox"]) {
        Class cls = NSClassFromString(name);
        if (![cls isSubclassOfClass:UIView.class]) continue;
        CinderReplaceMethod(cls, @selector(accessibilityElements), ^id(IMP original) {
            return ^NSArray *(UIView *view) {
                return CinderWithSettingsRow(view, ((NSArray *(*)(id, SEL))original)(view, @selector(accessibilityElements)));
            };
        });
    }
    status(@"settings-ready", 0);
}

void CinderHookPhoenix(CinderTransform transform, dispatch_block_t openSettings, CinderPhoenixStatus status, dispatch_block_t draft) {
    static BOOL called;
    const void *image = phoenixImage();
    if (called || !image) return;
    called = YES;
    CinderRecovery *messages = [CinderRecovery notesFor:@"phoenix-messages"], *settings = [CinderRecovery notesFor:@"phoenix-settings"];
    // Both notes are written before either hook goes in, and stay until the app has run for a while,
    // the user leaves it or it ends by itself (Discord does that to switch clients).
    BOOL first = transform && [messages begin] && [messages arm], second = [settings begin] && [settings arm];
    CinderRecovery *features = [CinderRecovery notesFor:@"phoenix-features"];
    [CinderPhoenixClient.shared startWithFeatures:[features begin] && [features arm]];
    if (first) hookMessages(image, messages, transform, status, draft);
    else status(transform ? @"messages-skipped" : @"messages-off", messages.skipsLeft);
    if (second) hookSettings(settings, openSettings, status);
    else status(@"settings-skipped", settings.skipsLeft);
    dispatch_block_t settle = ^{
        [messages settle];
        [settings settle];
        [features settle];
    };
    after(kStartSeconds, settle);
    atexit_b(settle);
    for (NSNotificationName name in @[UIApplicationDidEnterBackgroundNotification, UIApplicationWillTerminateNotification])
        [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) { settle(); }];
}
