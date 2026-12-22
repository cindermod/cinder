// Cinder in Discord's Phoenix client. Its interface and logic are Rust, but its host is Swift on UIKit
// and URLSession, and that is where the hooks are: PhoenixDraft.m, PhoenixMessages.m and
// PhoenixSettings.m. Discord's code is not changed. Messages and settings each keep their own note
// about crashes (Recovery.h).
#import "Phoenix.h"
#import <UIKit/UIKit.h>
#import <CinderRuntime/CinderRuntime-Swift.h>
#import <os/log.h>
#import "PhoenixClient.h"
#import "PhoenixDraft.h"
#import "PhoenixMessages.h"
#import "PhoenixSettings.h"
#import "Toast.h"
#import "Recovery.h"

static const int64_t kStartSeconds = 10, kRowSeconds = 5;
static const NSTimeInterval kAnswerSeconds = 5;

static void after(int64_t seconds, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, seconds * NSEC_PER_SEC), dispatch_get_main_queue(), block);
}

// Discord can take a window of ours away together with its own, and then none of the buttons is ever pressed.
static void whenGone(UIViewController *shown, dispatch_block_t gone) {
    after(2, ^{ if (shown.presentingViewController) whenGone(shown, gone); else gone(); });
}

// One question at a time, each about one message.
static void askAboutMessage(NSString *lost, BOOL files, BOOL (^still)(void), void (^answer)(CinderChoice)) {
    static NSMutableArray<dispatch_block_t> *questions;   // main thread only. The first one is on the screen
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!questions) questions = [NSMutableArray new];
        __block BOOL over = NO;
        void (^end)(CinderChoice) = ^(CinderChoice choice) {
            if (over) return;
            over = YES;
            answer(choice);
            [questions removeObjectAtIndex:0];
            dispatch_block_t next = questions.firstObject;   // kept while it runs
            if (next) next();
        };
        dispatch_block_t question = ^{
            if (!still()) return end(CinderChoiceAgain);
            NSString *why = lost ?: CinderHost.shared.protection == CinderProtectionYes
                ? @"Cinder couldn't run your plugins on this message, and one of them protects something in it."
                : @"Cinder couldn't run your plugins on this message, and can't tell whether one of them protects something in it.";
            UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"Not sent yet"
                message:[why stringByAppendingString:@"\n\n\u201cSend anyway\u201d sends it without that protection."] preferredStyle:UIAlertControllerStyleAlert];
            void (^add)(NSString *, UIAlertActionStyle, CinderChoice) = ^(NSString *title, UIAlertActionStyle style, CinderChoice choice) {
                [alert addAction:[UIAlertAction actionWithTitle:title style:style handler:^(UIAlertAction *action) { end(choice); }]];
            };
            // After a crash the user also decides about the plugin itself. Then the message is asked about anew.
            NSString *crashed = lost ? [CinderHost.shared crashedProtector:files] : nil;
            void (^decide)(NSString *, UIAlertActionStyle, BOOL) = ^(NSString *title, UIAlertActionStyle style, BOOL again) {
                [alert addAction:[UIAlertAction actionWithTitle:title style:style handler:^(UIAlertAction *action) {
                    [CinderHost.shared decide:crashed again:again];
                    end(CinderChoiceAgain);
                }]];
            };
            if (crashed) decide(@"Try again", UIAlertActionStyleDefault, YES); else add(@"Try again", UIAlertActionStyleDefault, CinderChoiceAgain);
            add(@"Send anyway", UIAlertActionStyleDefault, CinderChoiceAnyway);
            if (crashed) decide(@"Switch it off", UIAlertActionStyleDestructive, NO);
            add(@"Not now", UIAlertActionStyleCancel, CinderChoiceNot);
            BOOL (^present)(NSObject *) = CinderHost.shared.present;
            if (present && present(alert)) return whenGone(alert, ^{ end(CinderChoiceNot); });
            CinderShowToast(@"Not sent: Cinder couldn't run your plugins on this message. Send it again.", 2);
            end(CinderChoiceNot);
        };
        [questions addObject:[question copy]];
        if (questions.count == 1) question();
    });
}

static CinderHold *holdRules(void) {
    CinderHold *rules = [CinderHold new];
    rules.fault = ^BOOL { return NO; };
    rules.unprotected = ^NSString *(BOOL files) { return [CinderHost.shared unprotected:files]; };
    rules.ask = ^(NSString *why, BOOL files, BOOL (^still)(void), void (^answer)(CinderChoice)) { askAboutMessage(why, files, still, answer); };
    rules.late = ^{ dispatch_async(dispatch_get_main_queue(), ^{ CinderShowToast(@"Discord has stopped waiting for this message. Touch and hold it, then choose Retry. It goes out without another question.", 0); }); };
    return rules;
}

// Messages go without the plugins in this start. If one of them says on and protects something in messages, the
// user must hear of it. Nothing of the plugins runs here, so it can't be what the app died with.
static void hookProtection(void) {
    CinderHost.shared.messagesLeftOut = YES;
    CinderHost.shared.unheld = CinderUnheldThisStart;   // also when a plugin is switched on later in this start
    if (![CinderHost.shared unprotected:YES]) return;
    BOOL hooked = CinderHookRequests(^BOOL(const void *caller) { return CinderIsPhoenix(caller); },
                       ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) { done(CinderOutcomeSame, nil); }, holdRules(), ^{});
    CinderHost.shared.unheld = hooked ? CinderUnheldNo : CinderUnheldThisDiscord;
}

static void hookMessages(CinderRecovery *notes, CinderTransform transform, CinderPhoenixStatus status, dispatch_block_t draft) {
    BOOL (^ours)(const void *) = ^BOOL(const void *caller) { return CinderIsPhoenix(caller); };
    // The first message starts the plugin engine, so that one is watched for a crash.
    static dispatch_once_t first, reported;
    CinderTransform watched = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        __block BOOL isFirst = NO;
        dispatch_once(&first, ^{ isFirst = YES; });
        if (!isFirst) return transform(text, channel, edited, done);
        if (![notes arm]) return done(CinderOutcomeNone, nil);
        transform(text, channel, edited, ^(CinderOutcome outcome, NSString *changed) {
            [notes worked];
            done(outcome, changed);
        });
    };
    CinderHold *rules = holdRules();
    rules.fault = ^BOOL {
        BOOL held = CinderHost.shared.protection != CinderProtectionNo;
        os_log_error(os_log_create("dev.inimi.cinder", "phoenix"), "no answer for a message, %{public}s", held ? "held until the user decides" : "sent as Discord wrote it");
        if (CinderHost.shared.onReport) CinderHost.shared.onReport(held ? @"held" : @"unanswered");
        return held;
    };
    watched = CinderInTime(watched, kAnswerSeconds, rules.fault);
    BOOL hooked = CinderHookRequests(ours, watched, rules, ^{
        dispatch_once(&reported, ^{ dispatch_async(dispatch_get_main_queue(), ^{ status(@"messages", 0); }); });
    });
    CinderHost.shared.unheld = hooked ? CinderUnheldNo : CinderUnheldThisDiscord;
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
    if (called || !CinderPhoenixImage()) return;
    called = YES;
    CinderRecovery *messages = [CinderRecovery notesFor:@"phoenix-messages"], *settings = [CinderRecovery notesFor:@"phoenix-settings"];
    // Both notes are written before either hook goes in, and stay until the app has run for a while,
    // the user leaves it or it ends by itself (Discord does that to switch clients).
    BOOL first = transform && [messages begin] && [messages arm], second = [settings begin] && [settings arm];
    CinderRecovery *features = [CinderRecovery notesFor:@"phoenix-features"];
    [CinderPhoenixClient.shared startWithFeatures:[features begin] && [features arm]];
    if (first) hookMessages(messages, transform, status, draft);
    else {
        status(transform ? @"messages-skipped" : @"messages-off", messages.skipsLeft);
        hookProtection();
    }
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
