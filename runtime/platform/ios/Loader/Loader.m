// Starts Cinder inside the app that loads this framework (see tools/ios_package.py).
//
// The host never calls us: dyld runs +load because the packaged app's main binary lists this
// framework. All UI waits for an active window. Nothing here reads messages, the account or the
// network, and nothing changes which client Discord chooses to show.
#import <UIKit/UIKit.h>
#import <os/log.h>
#import <CinderRuntime/CinderRuntime-Swift.h>

static NSString *const kStarting = @"Cinder.iOS.starting";
static NSString *const kHint = @"Touch and hold with three fingers anywhere to open Cinder settings.";

@interface CinderLoader : NSObject <UIGestureRecognizerDelegate>
@property(nonatomic, strong) CinderClient *client;
@property(nonatomic, weak) UIWindow *window;
@property(nonatomic) os_log_t log;
@end

@implementation CinderLoader

+ (void)load {
    static CinderLoader *loader;
    loader = [CinderLoader new];
    loader.log = os_log_create("dev.inimi.cinder", "loader");
    [NSNotificationCenter.defaultCenter addObserver:loader selector:@selector(appActive:)
                                              name:UIApplicationDidBecomeActiveNotification object:nil];
    os_log(loader.log, "loaded");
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
            os_log(self.log, "attached to %{public}@, root %{public}@, phoenix framework loaded: %d",
                   NSStringFromClass(window.class), NSStringFromClass(window.rootViewController.class),
                   [self phoenixLoaded]);
        }
        [self showWelcome];
    });
}

- (BOOL)phoenixLoaded {
    for (NSBundle *bundle in NSBundle.allFrameworks)
        if ([bundle.bundlePath.lastPathComponent isEqualToString:@"PhoenixFatClient.framework"]) return bundle.isLoaded;
    return NO;
}

- (CinderClient *)cinder {
    if (!self.client) {
        self.client = [CinderClient new];
        self.client.settingsHint = kHint;
    }
    return self.client;
}

// If the app died while the welcome was coming up, the next launch leaves it out once.
- (void)showWelcome {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    static BOOL tried;
    if (tried) return;
    tried = YES;
    if ([defaults boolForKey:kStarting]) {
        [defaults removeObjectForKey:kStarting];
        os_log_error(self.log, "the last start did not finish, skipping the welcome once");
        return;
    }
    UIViewController *top = [self topController];
    UIViewController *welcome = [[self cinder] welcomeControllerIfNeeded];
    if (!top || !welcome) { os_log(self.log, "welcome not needed"); return; }
    [defaults setBool:YES forKey:kStarting];
    [top presentViewController:welcome animated:YES completion:^{ os_log(self.log, "welcome shown"); }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [defaults removeObjectForKey:kStarting];
    });
}

- (void)openSettings:(UILongPressGestureRecognizer *)hold {
    if (hold.state != UIGestureRecognizerStateBegan) return;
    UIViewController *top = [self topController];
    static __weak UIViewController *open;
    if (!top || open.presentingViewController) return;
    UIViewController *settings = [[self cinder] settingsController];
    open = settings;
    [top presentViewController:settings animated:YES completion:^{ os_log(self.log, "settings shown"); }];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)a shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)b { return YES; }

@end
