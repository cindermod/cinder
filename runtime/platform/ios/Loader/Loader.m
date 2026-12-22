// Starts Cinder inside the app that loads this framework (see tools/ios_package.py).
//
// The host never calls us: dyld runs +load because the packaged app's main binary lists this
// framework. All UI waits for an active window. Nothing here reads the account or the network, and
// nothing changes which client Discord chooses to show. Host.mm adds Cinder to Discord's React Native
// client and Phoenix.m to its Phoenix client; messages the user sends pass through the plugins there
// and are not kept or logged.
#import <SafariServices/SafariServices.h>
#import <UIKit/UIKit.h>
#import <os/log.h>
#import <mach-o/dyld.h>
#import <CinderRuntime/CinderRuntime-Swift.h>
#import "HookWatch.h"
#import "Gateway.h"
#import "Host.h"
#import "Loader.h"
#import "Phoenix.h"
#import "PhoenixClient.h"
#import "PhoenixMessages.h"
#import "PhoenixSeen.h"

static NSString *const kHost = @"Cinder.iOS.host";
static NSString *const kMessages = @"Cinder.iOS.messages";  // counts and fixed words, never text or ids
static NSString *const kHint = @"Touch and hold with three fingers anywhere to open Cinder settings.";
static NSString *const kHintSettings = @"You find Cinder at the top of Discord's settings. Touching and holding with three fingers opens it too.";
static NSString *const kHintPhoenix = @"You find Cinder at the end of Discord's settings, under Log Out. Touching and holding with three fingers opens it too.";

static NSString *const kComposer = @"message.send=yes";  // the message box uses the hooked module

static CinderLoader *loader;

@interface CinderLoader () <UIGestureRecognizerDelegate>
@property(nonatomic, strong) CinderClient *client;
@property(nonatomic, weak) UIWindow *window;
@property(nonatomic) os_log_t log;
@property(nonatomic, strong) NSMutableDictionary *host;  // what runs where, main thread only
@property(nonatomic, strong) NSMutableDictionary *counts;  // main thread only
@property(nonatomic) CinderMessagesState messages;  // main thread only
@property(nonatomic) NSInteger skipsLeft;    // launches after this one that leave messages alone
@property(nonatomic) BOOL composer;
@property(nonatomic) BOOL absent;    // nothing of Cinder is in Discord's React Native client in this start
@property(nonatomic, copy) CinderTransform transform;  // nil when the user has switched it off
@end

@implementation CinderLoader

+ (void)load {
    loader = [CinderLoader new];
    loader.log = os_log_create("dev.inimi.cinder", "loader");
    [NSNotificationCenter.defaultCenter addObserver:loader selector:@selector(appActive:)
                                              name:UIApplicationDidBecomeActiveNotification object:nil];
    os_log(loader.log, "loaded");

    // Phoenix connects and loads its chat long before the plugins are up, and what came before can't be
    // read later.
    BOOL menus = [CinderHost.shared needs:@"menu.message"];
    if (menus || [CinderHost.shared needs:@"gateway.events"]) {
        CinderGatewayReader *reader = CinderReadGateway(NULL);
        if (menus) {
            CinderSeen *seen = CinderSeen.shared;
            seen.needed = ^BOOL { return [CinderHost.shared needs:@"menu.message"]; };
            reader.onMessage = ^(NSString *type, NSString *frame) { [seen event:type frame:frame]; };
            CinderHookHistory(^BOOL(const void *caller) { return CinderIsPhoenix(caller); }, ^(NSData *messages) { [seen add:messages]; }, ^{ [seen clear]; });
        }
    }
    loader.host = [NSMutableDictionary new];
    [NSUserDefaults.standardUserDefaults removeObjectForKey:@"Cinder.iOS.hooking"];  // an earlier version's crash flag
    // Before anything of Cinder runs: what closed Discord the last time, if that is known.
    CinderRecovery.explained = CinderHost.shared.crashExplained;
    NSMutableArray *without = [CinderHost.shared.featuresOff mutableCopy];
    BOOL on = CinderHost.shared.changesMessages && ![without containsObject:@"message.send"];
    if (!on) [without addObject:@"message.send"];
    [loader followApp];
    [NSNotificationCenter.defaultCenter addObserverForName:CinderHost.forgot object:nil queue:NSOperationQueue.mainQueue
                                                usingBlock:^(NSNotification *note) { loader.counts = nil; }];
    loader.messages = on ? CinderMessagesStateLooking : CinderMessagesStateLeftOut;
    CinderHost.shared.onReport = ^(NSString *word) { [loader count:word]; };
    CinderHost.shared.openLink = ^(NSURL *url) { [UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil]; };
    CinderHost.shared.openPage = ^(NSURL *url) {
        [[loader topController] presentViewController:[[SFSafariViewController alloc] initWithURL:url] animated:YES completion:nil];
    };
    CinderHost.shared.present = ^BOOL(NSObject *screen) {
        UIViewController *top = [loader topController];
        [top presentViewController:(UIViewController *)screen animated:YES completion:nil];
        return top != nil;
    };
    CinderPhoenixClient.shared.onState = ^(NSString *part) { [loader phoenix:part skipsLeft:0]; };
    if (on) loader.transform = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        [CinderPhoenixClient.shared message:text channel:channel edited:edited done:done];
    };
    CinderHookWatch *watch = [[CinderHookWatch alloc] initWithRecovery:[CinderRecovery notesFor:@"react-native"]
                                                                 clock:^{ return NSProcessInfo.processInfo.systemUptime; }];
    if (![watch begin]) {
        loader.host[@"reactNative"] = @[@"skipped"];
        if (on) loader.messages = CinderMessagesStateSkipped;
        loader.skipsLeft = watch.skipsLeft;
        loader.absent = YES;
        CinderHost.shared.unheld = CinderUnheldThisStart;
        os_log_error(loader.log, "a start did not finish, leaving React Native alone this time");
        return;
    }
    atexit_b(^{ [watch leaving]; });
    for (NSNotificationName name in @[UIApplicationDidEnterBackgroundNotification, UIApplicationWillTerminateNotification])
        [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) { [watch leaving]; }];

    // Off until reading events has proven stable: they change what Discord itself gets to see.
    NSArray *notReady = @[@"gateway.inject", @"gateway.rewrite"];
    for (NSString *feature in notReady) if (![CinderHost.shared.triedFeatures containsObject:feature]) [without addObject:feature];
    BOOL hooked = CinderHookReactNative(without, ^{ [loader showSettings]; }, ^{ return [watch engineStarts]; }, ^(NSString *part) {
        if ([part isEqualToString:@"started"]) [CinderHost.shared prepare];
        if ([part isEqualToString:@"running"]) {
            [watch engineRuns];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [watch settle:loader.composer]; });
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [loader reactNative:part];
            if ([part isEqualToString:kComposer]) [watch settle:YES];
        });
    }, ^(NSString *what) {
        [loader count:what];
        if ([what isEqualToString:@"no-gate"]) CinderHost.shared.unheld = CinderUnheldThisDiscord;   // always/gate.js
        if ([what isEqualToString:@"messages"]) dispatch_async(dispatch_get_main_queue(), ^{ [loader inPlace]; });
    });
    if (!hooked) {
        if (on) loader.messages = CinderMessagesStateUnsupported;
        loader.absent = YES;
        CinderHost.shared.unheld = CinderUnheldThisDiscord;
        os_log_error(loader.log, "React Native host not found, Cinder stays out of Discord's settings");
    }
}

+ (void)messagesHooked {
    loader.messages = CinderMessagesStateActive;
    if (loader.client) [loader describeHost];
}

// Only a crash while Discord is in front of the user says something about Cinder. Discord also ends itself
// to switch between its clients.
- (void)followApp {
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    void (^when)(NSNotificationName, dispatch_block_t) = ^(NSNotificationName name, dispatch_block_t block) {
        [center addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) { block(); }];
    };
    when(UIApplicationDidBecomeActiveNotification, ^{ [CinderHost.shared appIsOpen:YES]; });
    for (NSNotificationName name in @[UIApplicationWillResignActiveNotification, UIApplicationDidEnterBackgroundNotification, UIApplicationWillTerminateNotification])
        when(name, ^{ [CinderHost.shared appIsOpen:NO]; });
    when(UIApplicationDidReceiveMemoryWarningNotification, ^{ [CinderHost.shared memoryIsShort]; });
    // The system can also start the app in the background, and end it there.
    when(UIApplicationDidFinishLaunchingNotification, ^{
        if (UIApplication.sharedApplication.applicationState == UIApplicationStateBackground) [CinderHost.shared appIsOpen:NO];
    });
    atexit_b(^{ [CinderHost.shared appIsOpen:NO]; });
}

// Discord's functions for messages are hooked. Whether its message box uses them shows with the first one.
- (void)inPlace {
    if (self.messages != CinderMessagesStateLooking) return;
    self.messages = CinderMessagesStateReady;
    if (self.client) [self describeHost];
}

// What is saved and what the system's log gets: the fixed words of our own code. Anything longer or with other
// signs in it isn't one, wherever it came from.
static NSString *word(NSString *text) {
    static NSRegularExpression *fixed;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ fixed = [NSRegularExpression regularExpressionWithPattern:@"^(?!.*[0-9]{4})[A-Za-z0-9.=: -]{1,48}$" options:0 error:nil]; });
    return [fixed firstMatchInString:text options:0 range:NSMakeRange(0, text.length)] ? text : @"other";
}

- (void)count:(NSString *)what {
    what = word(what);
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.counts) self.counts = [NSMutableDictionary new];
        self.counts[what] = @([self.counts[what] integerValue] + 1);
        [NSUserDefaults.standardUserDefaults setObject:self.counts forKey:kMessages];
        [NSUserDefaults.standardUserDefaults synchronize];  // the app may be closed right after a send
    });
}

- (void)reactNative:(NSString *)part {
    part = word(part);
    os_log(self.log, "react native: %{public}@", part);
    // Discord starts a new engine when it reloads itself; its parts report again.
    if ([part isEqualToString:@"started"]) {
        self.host[@"reactNative"] = @[part];
        self.composer = NO;
        if (self.messages == CinderMessagesStateActive || self.messages == CinderMessagesStateReady) self.messages = CinderMessagesStateLooking;
    } else self.host[@"reactNative"] = [self.host[@"reactNative"] ?: @[] arrayByAddingObject:part];
    [NSUserDefaults.standardUserDefaults setObject:self.host forKey:kHost];
    if ([part isEqualToString:kComposer]) {
        self.composer = YES;
        [CinderLoader messagesHooked];
    } else if (self.client) [self describeHost];
}

- (void)phoenix:(NSString *)part skipsLeft:(NSInteger)skipsLeft {
    part = word(part);
    os_log(self.log, "phoenix: %{public}@", part);
    self.host[@"phoenixParts"] = [self.host[@"phoenixParts"] ?: @[] arrayByAddingObject:part];
    [NSUserDefaults.standardUserDefaults setObject:self.host forKey:kHost];
    // What the loader said at launch was about React Native.
    NSNumber *state = @{@"messages": @(CinderMessagesStateActive), @"messages-ready": @(CinderMessagesStateReady),
                        @"messages-skipped": @(CinderMessagesStateSkipped), @"messages-missing": @(CinderMessagesStateUnsupported)}[part];
    if (state) {
        self.messages = state.integerValue;
        self.skipsLeft = skipsLeft;
    }
    if (self.client) [self describeHost];
}

- (void)describeHost {
    NSArray *parts = self.host[@"reactNative"], *phoenix = self.host[@"phoenixParts"];
    self.client.skipsLeft = self.skipsLeft;
    self.client.messages = self.messages;
    self.client.rowLeftOut = [phoenix ?: parts containsObject:phoenix ? @"settings-skipped" : @"skipped"];
    self.client.settingsHint = [parts containsObject:@"settings.open=yes"] ? kHintSettings
        : [phoenix containsObject:@"settings-ready"] ? kHintPhoenix : kHint;
}

- (UIWindow *)hostWindow {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
        for (UIWindow *window in ((UIWindowScene *)scene).windows)
            if (window.isKeyWindow && window.rootViewController) return window;
    }
    return nil;
}

- (UIViewController *)topController {
    UIViewController *top = [self hostWindow].rootViewController;
    while (top.presentedViewController && !top.presentedViewController.isBeingDismissed) top = top.presentedViewController;
    return top;
}

- (void)appActive:(NSNotification *)note { [self attach:0]; }

// Discord swaps its root view while it starts, so wait for a window that has settled.
- (void)attach:(int)attempt {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        UIWindow *window = [self hostWindow];
        if (!window) {
            if (attempt < 20) [self attach:attempt + 1];
            else os_log_error(self.log, "no active window after 20 s, not attached");
            return;
        }
        if (window != self.window) {
            UILongPressGestureRecognizer *hold = [[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(openSettings:)];
            hold.numberOfTouchesRequired = 3;
            hold.minimumPressDuration = 0.6;
            hold.cancelsTouchesInView = NO;
            hold.delegate = self;
            [window addGestureRecognizer:hold];
            self.window = window;
            [self recordHost:window];
            os_log(self.log, "attached to %{public}@, root %{public}@, phoenix framework loaded: %d",
                   NSStringFromClass(window.class), NSStringFromClass(window.rootViewController.class),
                   [self phoenixLoaded]);
        }
        CinderHost.shared.isPhoenix = [self phoenixLoaded];
        CinderHookPhoenix(self.transform, ^{ [self showSettings]; }, ^(NSString *part, NSInteger skipsLeft) { [self phoenix:part skipsLeft:skipsLeft]; },
                          ^{ [self count:@"draft"]; });
        [self cinder];
        [self sayAbsent];
    });
}

// A plugin that says it protects something must not say so while nothing of Cinder runs. Nothing can be held back then, so
// the user hears it, once in each such start. In Phoenix some of it, like typing, is never held back: about that the
// user hears once for each plugin.
- (void)sayAbsent {
    if ([self phoenixLoaded]) {
        NSArray<NSString *> *names = CinderHost.shared.untold;
        if (names.count && [self warn:[NSString stringWithFormat:@"%@ %@ on, but %@ protect anything in this version of Discord yet. What %@ there to hide still goes out.",
                [names componentsJoinedByString:@", "], names.count == 1 ? @"is" : @"are", names.count == 1 ? @"doesn’t" : @"don’t", names.count == 1 ? @"it is" : @"they are"]])
            [CinderHost.shared told:names];
        return;
    }
    if (!self.absent) return;
    self.absent = NO;
    NSArray<NSString *> *on = CinderHost.shared.protectors;
    if (!on.count) return;
    [self warn:[NSString stringWithFormat:@"%@ %@ on, but Cinder isn’t running in this start of Discord%@. Nothing is protected until it runs again.",
                      [on componentsJoinedByString:@", "], on.count == 1 ? @"is" : @"are", self.skipsLeft || self.messages == CinderMessagesStateSkipped ? @", because Discord closed unexpectedly" : @""]];
}

- (BOOL)warn:(NSString *)text {
    UIViewController *top = [self topController];
    UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"Not protected" message:text preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"Cinder’s settings" style:UIAlertActionStyleDefault handler:^(UIAlertAction *action) { [self showSettings]; }]];
    [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleCancel handler:nil]];
    [top presentViewController:alert animated:YES completion:nil];
    return top != nil;
}

// Discord opens PhoenixFatClient with dlopen, and only when it starts that client.
- (BOOL)phoenixLoaded {
    for (uint32_t i = 0; i < _dyld_image_count(); i++) {
        const char *name = _dyld_get_image_name(i);
        if (name && strstr(name, "/PhoenixFatClient.framework/")) return YES;
    }
    return NO;
}

// Which of Discord's two clients is on screen. Class names and flags only.
- (void)recordHost:(UIWindow *)window {
    self.host[@"window"] = NSStringFromClass(window.class);
    self.host[@"root"] = NSStringFromClass(window.rootViewController.class);
    self.host[@"phoenix"] = @([self phoenixLoaded]);
    [NSUserDefaults.standardUserDefaults setObject:self.host forKey:kHost];
}

- (CinderClient *)cinder {
    if (!self.client) {
        self.client = [[CinderClient alloc] initWithHost:CinderHost.shared];
        [self describeHost];
    }
    return self.client;
}

- (void)openSettings:(UILongPressGestureRecognizer *)hold {
    if (hold.state == UIGestureRecognizerStateBegan) [self showSettings];
}

- (void)showSettings {
    UIViewController *top = [self topController];
    static __weak UIViewController *open;
    if (!top || open.presentingViewController) return;
    UIViewController *settings = [[self cinder] settingsController];
    [self describeHost];
    open = settings;
    [top presentViewController:settings animated:YES completion:^{ os_log(self.log, "settings shown"); }];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)a shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)b { return YES; }

@end
