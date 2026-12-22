// Runs Discord's real Phoenix framework with Cinder in the simulator, offline and without an account
// (see run.sh). Every network task is cancelled before it starts. It checks what a phone would show:
// Phoenix's own requests come past Cinder's hook, a text changed right before a press is the one Phoenix
// sends, and the Cinder row works in one of Phoenix's scroll views. Chats and the settings page need an
// account, so a signed-out form and two cards named like the settings rows stand in for them.
#import <UIKit/UIKit.h>
#import <dlfcn.h>
#import <objc/message.h>
#import <objc/runtime.h>

// PhoenixDraft.h
extern BOOL CinderHookDrafts(NSString *send, BOOL (^isBox)(UIView *), void (^transform)(NSString *, NSString *, NSString *, void (^)(NSInteger, NSString *)), dispatch_block_t changed);

static int g_failed;
static NSString *g_body;  // of the last request that carried the form's field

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
    SEL send = @selector(dataTaskWithRequest:completionHandler:);
    for (Class cls = object_getClass(session); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) {
        unsigned count = 0;
        Method *methods = class_copyMethodList(cls, &count);
        for (unsigned i = 0; i < count; i++) {
            if (method_getName(methods[i]) != send) continue;
            IMP original = method_getImplementation(methods[i]);
            method_setImplementation(methods[i], imp_implementationWithBlock(^id(id me, NSURLRequest *request, id done) {
                NSString *body = [[NSString alloc] initWithData:request.HTTPBody ?: NSData.data encoding:NSUTF8StringEncoding];
                if ([body containsString:@"\"login\""]) g_body = body;
                return ((id (*)(id, SEL, id, id))original)(me, send, request, done);
            }));
        }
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

static UIView *named(UIView *in, NSString *name) {
    return find(in, ^BOOL(UIView *view) { return [view.accessibilityIdentifier isEqual:name]; });
}

// What a finger on one of Phoenix's buttons ends in: its recognizer calls -pressed.
static void press(UIView *button) {
    for (UIGestureRecognizer *recognizer in button.gestureRecognizers)
        for (id entry in [recognizer valueForKey:@"_targets"]) {
            id target = [entry valueForKey:@"_target"];
            if ([target respondsToSelector:NSSelectorFromString(@"pressed")]) ((void (*)(id, SEL))objc_msgSend)(target, NSSelectorFromString(@"pressed"));
        }
}

// What VoiceOver can reach: a view's own list if it has one, otherwise its subviews.
static BOOL reaches(UIView *view, UIView *goal, int depth) {
    if (view == goal) return YES;
    if (depth > 60 || view.hidden || view.accessibilityElementsHidden || view.isAccessibilityElement) return NO;
    for (id child in view.accessibilityElements ?: view.subviews)
        if (child == goal || ([child isKindOfClass:UIView.class] && reaches(child, goal, depth + 1))) return YES;
    return NO;
}

// Runs `then` once `ready` says YES, or after `seconds`: a first start can take long.
static void when(BOOL (^ready)(void), double seconds, dispatch_block_t then) {
    if (seconds <= 0 || ready()) return then();
    after(0.5, ^{ when(ready, seconds - 0.5, then); });
}

static NSArray *parts(void) { return [NSUserDefaults.standardUserDefaults dictionaryForKey:@"Cinder.iOS.host"][@"phoenixParts"]; }

static UIView *box(UIWindow *window) {
    return find(window, ^BOOL(UIView *view) { return [NSStringFromClass(view.class) hasSuffix:@"ScrollBox"]; });
}

// The sign-in form's field and its "Forgot your password?" button, as message box and send button.
static void checkDraft(UIWindow *window, dispatch_block_t then) {
    check([parts() containsObject:@"draft-ready"], @"Phoenix has the message box and buttons Cinder needs");
    NSString *forgot = @"Forgot your password?";
    CinderHookDrafts(forgot, ^BOOL(UIView *box) { return [box.accessibilityIdentifier isEqual:@"login"]; },
                     ^(NSString *text, NSString *channel, NSString *edited, void (^done)(NSInteger, NSString *)) { done(1, [text stringByReplacingOccurrencesOfString:@"/hi" withString:@"hello there"]); }, ^{});
    press(named(window, @"Log In"));
    when(^BOOL { return named(window, forgot) != nil; }, 10, ^{
        after(1, ^{
            UITextField *field = (UITextField *)find(window, ^BOOL(UIView *view) { return [view isKindOfClass:UITextField.class] && [view.accessibilityIdentifier isEqual:@"login"]; });
            [field becomeFirstResponder];
            [field insertText:@"one /hi two"];
            check([field.text isEqual:@"one /hi two"], @"nothing changes while typing");
            press(named(window, forgot));
            check([field.text isEqual:@"one hello there two"], @"the text changes on the press");
            when(^BOOL { return g_body != nil; }, 10, ^{
                check([g_body containsString:@"one hello there two"], @"and Phoenix uses the changed text for that press");
                after(4, ^{
                    check([field.text isEqual:@"one /hi two"], @"what was typed comes back when nothing was sent");
                    [field resignFirstResponder];
                    then();
                });
            });
        });
    });
}

static int g_layouts;

static void countLayouts(Class cls) {
    Method method = class_getInstanceMethod(cls, @selector(layoutSubviews));
    IMP original = method_getImplementation(method);
    method_setImplementation(method, imp_implementationWithBlock(^(UIView *view) {
        g_layouts++;
        ((void (*)(id, SEL))original)(view, @selector(layoutSubviews));
    }));
}

static void checkRow(UIWindow *window, dispatch_block_t then) {
    UIScrollView *scroll = (UIScrollView *)box(window);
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
        check(reaches(window, row, 0), @"VoiceOver reaches it");
        scroll.contentOffset = CGPointMake(0, MAX(0, scroll.contentSize.height + scroll.contentInset.bottom - scroll.bounds.size.height));
        [scroll layoutIfNeeded];
        check([window hitTest:[row convertPoint:CGPointMake(100, 20) toView:window] withEvent:nil] == row, @"it can be reached and tapped");
        CFTimeInterval start = CACurrentMediaTime();
        for (int i = 0; i < 1000; i++) {
            [scroll setNeedsLayout];
            [scroll layoutIfNeeded];
        }
        printf("     1000 layouts of this page took %.0f ms\n", 1000 * (CACurrentMediaTime() - start));
        // At rest nothing may ask for another layout: that would be Phoenix and Cinder answering each other.
        countLayouts(scroll.class);
        g_layouts = 0;
        after(3, ^{
            check(g_layouts <= 2 && scroll.contentInset.bottom > 0, @"the page stays at rest with it");
            printf("     %d layouts in 3 s\n", g_layouts);
            [row sendActionsForControlEvents:UIControlEventTouchUpInside];
        });
        after(5, ^{
            check([NSStringFromClass(window.rootViewController.presentedViewController.class) containsString:@"CinderRuntime"], @"it opens Cinder's settings");
            BOOL (^asked)(void) = ^{ return [parts() containsObject:@"messages"]; };
            when(asked, 40, ^{
                check(asked(), @"Phoenix's own API requests come past the plugins");
                [window.rootViewController dismissViewControllerAnimated:NO completion:then];
            });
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
        [NSUserDefaults.standardUserDefaults removeObjectForKey:@"Cinder.iOS.host"];  // from the last run
        BOOL crash = [NSUserDefaults.standardUserDefaults boolForKey:@"crash"];
        __block UIWindow *window;
        BOOL (^started)(void) = ^BOOL {
            for (UIScene *scene in UIApplication.sharedApplication.connectedScenes)
                for (UIWindow *w in ((UIWindowScene *)scene).windows) if (w.isKeyWindow) window = w;
            NSArray *found = parts();
            if (crash) return [found containsObject:@"messages"] || [found containsObject:@"messages-skipped"];
            return [found containsObject:@"settings-ready"] && [NSStringFromClass([box(window) class]) hasSuffix:@"ScrollBox"];
        };
        when(started, 90, ^{
            if (!crash) return after(2, ^{ checkRow(window, ^{ checkDraft(window, ^{ exit(g_failed ? 1 : 0); }); }); });
            after(1, ^{
                printf("crashing with %s\n", [parts() componentsJoinedByString:@" "].UTF8String);
                fflush(stdout);
                abort();
            });
        });
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(appDelegate()));
    }
}
