// Runs Discord's real Phoenix framework with Cinder in the simulator, offline and without an account
// (see run.sh). Every network task is cancelled before it starts. It checks what a phone would show:
// Phoenix's own requests come past Cinder's hook, and the Cinder row works in one of Phoenix's scroll
// views. The settings page itself needs an account, so two cards named like its rows stand in for it.
#import <UIKit/UIKit.h>
#import <dlfcn.h>
#import <objc/runtime.h>

static int g_failed;

static void check(BOOL ok, NSString *what) {
    printf("%s %s\n", ok ? "ok  " : "FAIL", what.UTF8String);
    fflush(stdout);
    if (!ok) g_failed++;
}

static void after(double seconds, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), block);
}

static void stayOffline(void) {
    NSURLSession *session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    NSURL *url = [NSURL URLWithString:@"https://example.invalid"];
    NSArray *tasks = @[[session dataTaskWithURL:url], [session downloadTaskWithURL:url],
                       [session uploadTaskWithRequest:[NSURLRequest requestWithURL:url] fromData:NSData.data],
                       [session webSocketTaskWithURL:[NSURL URLWithString:@"wss://example.invalid"]]];
    NSMutableSet *classes = [NSMutableSet new];
    for (id task in tasks)
        for (Class cls = object_getClass(task); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) [classes addObject:cls];
    IMP cancel = imp_implementationWithBlock(^(NSURLSessionTask *task) { [task cancel]; });
    for (Class cls in classes) {
        unsigned count = 0;
        Method *methods = class_copyMethodList(cls, &count);
        for (unsigned i = 0; i < count; i++)
            if (method_getName(methods[i]) == @selector(resume)) method_setImplementation(methods[i], cancel);
        free(methods);
    }
}

static UIView *find(UIView *view, BOOL (^match)(UIView *)) {
    if (match(view)) return view;
    for (UIView *child in view.subviews) {
        UIView *found = find(child, match);
        if (found) return found;
    }
    return nil;
}

static NSArray *parts(void) { return [NSUserDefaults.standardUserDefaults dictionaryForKey:@"Cinder.iOS.host"][@"phoenixParts"]; }

static void checkRow(UIWindow *window) {
    UIScrollView *scroll = (UIScrollView *)find(window, ^BOOL(UIView *view) { return [NSStringFromClass(view.class) hasSuffix:@"ScrollBox"]; });
    check([scroll isKindOfClass:UIScrollView.class], @"Phoenix shows a scroll view");
    check(find(window, ^BOOL(UIView *view) { return view.accessibilityIdentifier.length > 0; }) != nil, @"Phoenix names its views");
    NSArray *names = @[@"settings.row.account", @"settings.row.logout"];
    for (NSUInteger i = 0; i < names.count; i++) {
        UIView *card = [[UIView alloc] initWithFrame:CGRectMake(16, 10 + 80 * i, scroll.bounds.size.width - 32, 56)];
        card.backgroundColor = UIColor.darkGrayColor;
        card.accessibilityIdentifier = names[i];
        [scroll.subviews.firstObject addSubview:card];
    }
    after(1, ^{
        for (int i = 0; i < 20; i++) {
            [scroll setNeedsLayout];
            [scroll layoutIfNeeded];
        }
        UIControl *row = (UIControl *)find(scroll, ^BOOL(UIView *view) { return [view.accessibilityIdentifier isEqual:@"cinder.settings"]; });
        check(row != nil, @"the Cinder row is there");
        scroll.contentOffset = CGPointMake(0, MAX(0, scroll.contentSize.height + scroll.contentInset.bottom - scroll.bounds.size.height));
        [scroll layoutIfNeeded];
        check([window hitTest:[row convertPoint:CGPointMake(100, 20) toView:window] withEvent:nil] == row, @"it can be reached and tapped");
        [row sendActionsForControlEvents:UIControlEventTouchUpInside];
        after(2, ^{
            check([NSStringFromClass(window.rootViewController.presentedViewController.class) containsString:@"CinderRuntime"], @"it opens Cinder's settings");
            check([parts() containsObject:@"messages"], @"Phoenix's own API requests come past the plugins");
            exit(g_failed ? 1 : 0);
        });
    });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        stayOffline();
        NSString *path = [NSBundle.mainBundle.privateFrameworksPath stringByAppendingPathComponent:@"PhoenixFatClient.framework/PhoenixFatClient"];
        void *phoenix = dlopen(path.fileSystemRepresentation, RTLD_NOW);
        Class (*appDelegate)(void) = phoenix ? dlsym(phoenix, "phoenix_fat_client_app_delegate") : NULL;
        if (!appDelegate) {
            check(NO, [NSString stringWithFormat:@"Phoenix loads: %s", dlerror()]);
            return 1;
        }
        BOOL crash = [NSUserDefaults.standardUserDefaults boolForKey:@"crash"];
        after(crash ? 6 : 25, ^{
            NSString *found = [parts() componentsJoinedByString:@" "];
            if (crash) {
                printf("crashing with %s\n", found.UTF8String);
                fflush(stdout);
                abort();
            }
            UIWindow *window;
            for (UIScene *scene in UIApplication.sharedApplication.connectedScenes)
                for (UIWindow *w in ((UIWindowScene *)scene).windows) if (w.isKeyWindow) window = w;
            checkRow(window);
        });
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(appDelegate()));
    }
}
