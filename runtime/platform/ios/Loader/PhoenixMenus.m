// Phoenix's lists have one method for a press that is held on a row, and its sheets one scroll view with
// the menu in it. The menu doesn't say which message or channel it is for, but the row does: Phoenix names
// its views for its own UI tests. So the press is noted with what the row says, and the next menu that
// opens within a moment belongs to it. New messages move rows, not what was noted.
#import "PhoenixMenus.h"
#import <objc/runtime.h>
#import "PhoenixMessages.h"

static const NSTimeInterval kOpens = 3;   // from the press to its menu
static const CGFloat kGap = 24, kSide = 16;
static const int kMostViews = 2000, kMostTries = 20;

static void each(UIView *root, BOOL (^visit)(UIView *)) {
    NSMutableArray<UIView *> *queue = [NSMutableArray arrayWithObject:root];
    for (NSUInteger i = 0; i < queue.count && i < kMostViews; i++) {
        if (!visit(queue[i])) return;
        [queue addObjectsFromArray:queue[i].subviews];
    }
}

#pragma mark - What was pressed

@implementation CinderPress

+ (instancetype)pressIn:(UIView *)row {
    static NSDictionary<NSString *, NSString *> *names;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        names = @{@"message.content": @"message", @"message.timestamp": @"message", @"message.add_reaction": @"message",
                  @"navigation.channel": @"channel", @"navigation.category": @"channel", @"navigation.server": @"server"};
    });
    NSCharacterSet *other = NSCharacterSet.decimalDigitCharacterSet.invertedSet;
    NSMutableSet<NSArray<NSString *> *> *found = [NSMutableSet new];
    each(row, ^BOOL(UIView *view) {
        NSArray<NSString *> *parts = [view.accessibilityIdentifier componentsSeparatedByString:@":"];
        if (parts.count < 2 || !names[parts[0]] || !parts[1].length || [parts[1] rangeOfCharacterFromSet:other].location != NSNotFound) return YES;
        [found addObject:@[names[parts[0]], parts[1]]];
        return found.count < 2;
    });
    if (found.count != 1) return nil;
    CinderPress *press = [CinderPress new];
    press->_kind = found.anyObject[0];
    press->_id = found.anyObject[1];
    return press;
}

@end

#pragma mark - An open menu

@implementation CinderOpenMenu {
    __weak UIScrollView *_scroll;
    __weak UIView *_sheet;
    UIView *_rows;
    CGFloat _added;
    int _tries;
}

- (instancetype)initWithPress:(CinderPress *)press scroll:(UIScrollView *)scroll sheet:(UIView *)sheet {
    if ((self = [super init])) {
        _press = press;
        _scroll = scroll;
        _sheet = sheet;
    }
    return self;
}

- (UIView *)rows { return _rows; }

- (void)add:(UIView *)rows {
    [_rows removeFromSuperview];
    _rows = rows;
    [self place];
}

// Called after each layout of the menu, which can move and change what is in it.
- (void)place {
    UIScrollView *scroll = _scroll;
    if (!scroll || !_rows || _tries > kMostTries) return;
    CGFloat end = 0;
    for (UIView *view in scroll.subviews) if (view != _rows && !view.hidden && view.frame.size.width > kSide * 2) end = MAX(end, CGRectGetMaxY(view.frame));
    CGFloat width = scroll.bounds.size.width - kSide * 2;
    if (end <= 0 || width <= 0) return;
    CGFloat height = [_rows systemLayoutSizeFittingSize:CGSizeMake(width, 0) withHorizontalFittingPriority:UILayoutPriorityRequired verticalFittingPriority:UILayoutPriorityFittingSizeLevel].height;
    CGRect frame = CGRectMake(kSide, end, width, height);
    if (_rows.superview != scroll) [scroll addSubview:_rows];
    if (!CGRectEqualToRect(_rows.frame, frame)) _rows.frame = frame;
    if (ABS(_added - height - kGap) < 0.5) return;
    _tries++;
    UIEdgeInsets inset = scroll.contentInset;
    inset.bottom += height + kGap - _added;
    _added = height + kGap;
    scroll.contentInset = inset;
}

- (void)close {
    if (![_sheet.nextResponder accessibilityPerformEscape]) [_sheet accessibilityPerformEscape];
}

- (NSArray *)readableIn:(UIView *)view elements:(NSArray *)elements {
    if (!elements || !_rows.superview || ![_rows isDescendantOfView:view]) return elements;
    for (id element in elements) if ([element isKindOfClass:UIView.class] && [_rows isDescendantOfView:element]) return elements;
    NSMutableArray *all = [elements mutableCopy];
    each(_rows, ^BOOL(UIView *child) {
        if (child.isAccessibilityElement) [all addObject:child];
        return YES;
    });
    return all;
}

@end

#pragma mark - The hooks

static NSMutableDictionary<NSString *, void (^)(CinderOpenMenu *)> *watchers;
static CinderPress *lastPress;
static NSTimeInterval lastAt;

static UIView *rowUnder(UIGestureRecognizer *recognizer, Class row) {
    __block UIView *found = nil;
    __block int rows = 0;
    each(recognizer.view, ^BOOL(UIView *view) {
        if (![view isKindOfClass:row] || view.hidden || !CGRectContainsPoint(view.bounds, [recognizer locationInView:view])) return YES;
        found = view;
        return ++rows < 2;
    });
    return rows == 1 ? found : nil;
}

// Whose menu this is, by the names of its rows. nil: not one of ours, or not there yet.
static NSString *kindOf(UIScrollView *scroll) {
    static NSSet *channel;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ channel = [NSSet setWithObjects:@"Mark As Read", @"Mute Channel", @"Mute Category", @"Notification Settings", nil]; });
    __block NSString *kind = nil;
    each(scroll, ^BOOL(UIView *view) {
        NSString *name = view.accessibilityIdentifier;
        if ([name isEqualToString:@"message.actions.root"]) kind = @"message";
        else if (name && [channel containsObject:name]) kind = @"channel";
        return kind == nil;
    });
    return kind;
}

BOOL CinderHookMenus(Class gestures, Class row, Class scroll, Class sheet) {
    SEL held = NSSelectorFromString(@"held:");
    if (![row isSubclassOfClass:UIView.class] || ![scroll isSubclassOfClass:UIScrollView.class] || ![sheet isSubclassOfClass:UIView.class]
        || !class_getInstanceMethod(gestures, held)) return NO;
    static char key;
    CinderReplaceMethod(gestures, held, ^id(IMP original) {
        return ^(id me, UIGestureRecognizer *recognizer) {
            @try {
                if (recognizer.state == UIGestureRecognizerStateBegan) {
                    UIView *under = watchers.count ? rowUnder(recognizer, row) : nil;
                    lastPress = under ? [CinderPress pressIn:under] : nil;
                    lastAt = NSProcessInfo.processInfo.systemUptime;
                }
            } @catch (NSException *) { lastPress = nil; }
            ((void (*)(id, SEL, id))original)(me, held, recognizer);
        };
    });
    CinderReplaceMethod(scroll, @selector(layoutSubviews), ^id(IMP original) {
        return ^(UIScrollView *me) {
            ((void (*)(id, SEL))original)(me, @selector(layoutSubviews));
            @try {
                CinderOpenMenu *menu = objc_getAssociatedObject(me, &key);
                if (menu) return [menu place];
                if (!lastPress || !me.window) return;
                if (NSProcessInfo.processInfo.systemUptime > lastAt + kOpens) { lastPress = nil; return; }
                NSString *kind = kindOf(me);
                if (!kind) return;
                // One press, one menu. A menu of another kind isn't for this press.
                CinderPress *press = lastPress;
                lastPress = nil;
                void (^opened)(CinderOpenMenu *) = [press.kind isEqualToString:kind] ? watchers[kind] : nil;
                UIView *around = me.superview;
                while (around && ![around isKindOfClass:sheet]) around = around.superview;
                if (!opened || !around) return;
                menu = [[CinderOpenMenu alloc] initWithPress:press scroll:me sheet:around];
                objc_setAssociatedObject(me, &key, menu, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
                objc_setAssociatedObject(around, &key, menu, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
                opened(menu);
            } @catch (NSException *) {}
        };
    });
    CinderReplaceMethod(sheet, @selector(accessibilityElements), ^id(IMP original) {
        return ^NSArray *(UIView *me) {
            NSArray *elements = ((NSArray *(*)(id, SEL))original)(me, @selector(accessibilityElements));
            @try { return [objc_getAssociatedObject(me, &key) readableIn:me elements:elements] ?: elements; } @catch (NSException *) { return elements; }
        };
    });
    return YES;
}

BOOL CinderWatchMenus(NSString *kind, void (^opened)(CinderOpenMenu *)) {
    static BOOL hooked;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        Class (^named)(NSString *) = ^Class(NSString *name) { return NSClassFromString([@"_TtC14LibdiscordHost" stringByAppendingString:name]); };
        hooked = CinderHookMenus(named(@"11RowGestures"), named(@"7RowCell"), named(@"15HostSheetScroll"), named(@"13HostSheetView"));
    });
    if (!watchers) watchers = [NSMutableDictionary new];
    watchers[kind] = [opened copy];
    return hooked;
}
