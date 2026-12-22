#import <XCTest/XCTest.h>
#import "PhoenixMenus.h"
#import "PhoenixSeen.h"
#import "PluginMenu.h"

/// The runtime's half: answers `entries` with what the test sets, and notes the rest.
@interface MenuHost : NSObject <CinderFeatureHost>
@property(atomic) NSArray *entries;
@property(nonatomic) NSMutableArray *said;
@property(atomic) int number;
@end
@implementation MenuHost
- (void)ready {}
- (void)missing {}
- (void)report:(NSString *)word {}
- (void)later:(NSNumber *)pending done:(void (^)(id))done {}
- (id)call:(NSString *)name args:(NSArray *)args {
    XCTAssertFalse(NSThread.isMainThread, @"never holds up Discord");
    if (![name isEqual:@"entries"]) { [self post:name args:args]; return nil; }
    self.number++;
    return @{@"n": @(self.number), @"entries": self.entries ?: @[]};
}
- (void)post:(NSString *)name args:(NSArray *)args { @synchronized (self) { [self.said = self.said ?: [NSMutableArray new] addObject:[@[name] arrayByAddingObjectsFromArray:args]]; } }
@end

static NSData *json(id value) { return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil]; }
static NSDictionary *message(NSString *id, NSString *text) {
    return @{@"id": id, @"channel_id": @"20", @"content": text, @"author": @{@"id": @"7", @"username": @"å", @"email": @"SECRET"}, @"interaction_token": @"SECRET"};
}

/// Phoenix's classes, reduced to what the hooks use.
@interface FakeGestures : NSObject
@property(nonatomic) int held;
- (void)held:(UIGestureRecognizer *)recognizer;
@end
@implementation FakeGestures
- (void)held:(UIGestureRecognizer *)recognizer { self.held++; }
@end
@interface FakeHold : UILongPressGestureRecognizer
@property(nonatomic) UIGestureRecognizerState now;
@property(nonatomic) CGPoint at;  // in the window
@end
@implementation FakeHold
- (UIGestureRecognizerState)state { return self.now; }
- (CGPoint)locationInView:(UIView *)view { return [self.view.window convertPoint:self.at toView:view]; }
@end
@interface FakeRow : UIView
@end
@implementation FakeRow
@end
@interface FakeScroll : UIScrollView
@end
@implementation FakeScroll
@end
@interface FakeSheet : UIView
@property(nonatomic) int closed;
@end
@implementation FakeSheet
- (NSArray *)accessibilityElements { return @[self.subviews.firstObject.subviews.firstObject]; }
- (BOOL)accessibilityPerformEscape { self.closed++; return YES; }
@end

@interface MenuTests : XCTestCase
@end
@implementation MenuTests

- (void)testKeepsWhatDiscordReceived {
    CinderSeen *seen = [[CinderSeen alloc] initWithChats:2 messages:3 bytes:100000];
    void (^event)(NSString *, NSDictionary *) = ^(NSString *type, NSDictionary *d) {
        [seen event:type frame:[[NSString alloc] initWithData:json(@{@"d": d}) encoding:NSUTF8StringEncoding]];
    };
    [seen add:json(@[message(@"3", @"c"), message(@"2", @"b"), message(@"1", @"a")])];
    XCTAssertEqualObjects([seen message:@"2"], (@{@"id": @"2", @"channel_id": @"20", @"content": @"b", @"author": @{@"id": @"7", @"username": @"å"}}), @"only named fields");
    event(@"MESSAGE_CREATE", @{@"id": @"4", @"channel_id": @"20", @"content": @"d"});
    XCTAssertNil([seen message:@"1"], @"the oldest goes");
    event(@"MESSAGE_UPDATE", @{@"id": @"2", @"channel_id": @"20", @"embeds": @[]});
    XCTAssertEqualObjects([seen message:@"2"][@"content"], @"b", @"an update without a text keeps it");
    XCTAssertEqualObjects([seen message:@"2"][@"embeds"], @[]);
    event(@"MESSAGE_CREATE", @{@"id": @"5", @"channel_id": @"20", @"content": @"e"});
    XCTAssertNil([seen message:@"2"], @"an edit doesn't make it newer");
    event(@"MESSAGE_UPDATE", @{@"id": @"9", @"channel_id": @"20", @"embeds": @[]});
    XCTAssertNil([seen message:@"9"], @"half a message is none");
    [seen add:json(message(@"4", @"edited"))];
    XCTAssertEqualObjects([seen message:@"4"][@"content"], @"edited", @"a single one");
    for (NSString *bad in @[@"", @"{", @"[1]", @"\"x\"", @"{\"message\":\"Missing Access\",\"code\":50001}", @"[{\"id\":5}]"]) [seen add:[bad dataUsingEncoding:NSUTF8StringEncoding]];
    [seen event:@"MESSAGE_CREATE" frame:@"[]"];
    XCTAssertNotNil([seen message:@"4"]);

    event(@"MESSAGE_DELETE", @{@"id": @"4", @"channel_id": @"20"});
    XCTAssertNil([seen message:@"4"]);
    event(@"MESSAGE_DELETE_BULK", @{@"ids": @[@"3", @"x"], @"channel_id": @"20"});
    XCTAssertNil([seen message:@"3"]);
    XCTAssertNotNil([seen message:@"5"]);
    event(@"MESSAGE_CREATE", @{@"id": @"6", @"channel_id": @"21"});
    event(@"MESSAGE_CREATE", @{@"id": @"7", @"channel_id": @"22"});
    XCTAssertNil([seen message:@"5"], @"only the last chats");
    XCTAssertNotNil([seen message:@"6"]);
    // Phoenix loads the open chat before its first READY.
    for (int i = 0; i < 2; i++) event(@"READY", @{@"user": @{@"id": @"1"}});
    XCTAssertNotNil([seen message:@"6"], @"the same account");
    event(@"READY", @{@"user": @{@"id": @"2"}});
    XCTAssertNil([seen message:@"6"], @"another account");
    event(@"MESSAGE_CREATE", @{@"id": @"8", @"channel_id": @"22"});
    event(@"READY", @{});
    XCTAssertNil([seen message:@"8"], @"nobody knows whose it is");
}

- (void)testIsEmptyWhenNobodyNeedsIt {
    CinderSeen *seen = [[CinderSeen alloc] initWithChats:2 messages:3 bytes:100000];
    [seen add:json(message(@"1", @"a"))];
    XCTAssertNotNil([seen message:@"1"]);
    seen.needed = ^{ return NO; };
    [seen add:json(message(@"2", @"b"))];
    XCTAssertNil([seen message:@"1"]);
    XCTAssertNil([seen message:@"2"]);
}

- (void)testKeepsOnlySoManyBytes {
    CinderSeen *seen = [[CinderSeen alloc] initWithChats:5 messages:100 bytes:5000];
    NSString *text = [@"" stringByPaddingToLength:2000 withString:@"x" startingAtIndex:0];
    for (int i = 0; i < 20; i++) [seen add:json(message(@(i).stringValue, text))];
    XCTAssertNil([seen message:@"17"]);
    XCTAssertNotNil([seen message:@"18"]);
    for (int i = 0; i < 20; i++) [seen add:json(message(@"19", text))];
    XCTAssertNotNil([seen message:@"18"], @"the same one again doesn't count twice");
}

- (void)until:(BOOL (^)(void))done {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:10];
    while (!done() && end.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    XCTAssertTrue(done());
}

static UIControl *row(UIView *in, NSString *label) {
    if ([in isKindOfClass:UIControl.class] && [in.accessibilityLabel isEqual:label]) return (UIControl *)in;
    for (UIView *child in in.subviews) if (row(child, label)) return row(child, label);
    return nil;
}

static UIView *named(NSString *name, CGRect frame, UIView *in) {
    UIView *view = [[UIView alloc] initWithFrame:frame];
    view.accessibilityIdentifier = name;
    [in addSubview:view];
    return view;
}

- (void)testMenusBelongToTheirPress {
    XCTAssertTrue(CinderHookMenus(FakeGestures.class, FakeRow.class, FakeScroll.class, FakeSheet.class));
    XCTAssertFalse(CinderHookMenus(nil, FakeRow.class, FakeScroll.class, FakeSheet.class));
    NSMutableArray<CinderOpenMenu *> *opened = [NSMutableArray new];
    XCTAssertFalse(CinderWatchMenus(@"message", ^(CinderOpenMenu *menu) { [opened addObject:menu]; }), @"Phoenix isn't here");

    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 402, 874)];
    window.hidden = NO;
    UIView *list = [[UIView alloc] initWithFrame:window.bounds];
    [window addSubview:list];
    NSArray *names = @[@[@"message.content:101", @"message.timestamp:101", @"message.author:7"], @[@"message.content:102"], @[@"message.attachment:5"],
                       @[@"message.content:104", @"message.content:101"], @[@"navigation.channel:20"], @[@"message.content:unicode"]];
    for (NSUInteger i = 0; i < names.count; i++) {
        FakeRow *row = [[FakeRow alloc] initWithFrame:CGRectMake(0, 100 * i, 402, 100)];
        [list addSubview:row];
        UIView *inside = named(nil, row.bounds, row);
        for (NSString *name in names[i]) named(name, CGRectMake(68, 10, 300, 20), inside);
    }
    FakeGestures *gestures = [FakeGestures new];
    FakeHold *hold = [FakeHold new];
    [list addGestureRecognizer:hold];
    void (^press)(int) = ^(int row) {
        hold.at = CGPointMake(100, 100 * row + 50);
        for (NSNumber *state in @[@(UIGestureRecognizerStateBegan), @(UIGestureRecognizerStateEnded)]) {
            hold.now = state.integerValue;
            [gestures held:hold];
        }
    };
    FakeSheet *(^show)(NSString *) = ^FakeSheet *(NSString *root) {
        FakeSheet *sheet = [[FakeSheet alloc] initWithFrame:window.bounds];
        FakeScroll *scroll = [[FakeScroll alloc] initWithFrame:CGRectMake(0, 350, 402, 524)];
        scroll.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
        scroll.contentSize = CGSizeMake(402, 990);
        named(root, CGRectMake(0, 28, 402, 962), scroll);
        [sheet addSubview:scroll];
        [window addSubview:sheet];
        [scroll layoutIfNeeded];
        return sheet;
    };
    show(@"message.actions.root");
    XCTAssertEqual(opened.count, 0u, @"opened without a press");
    press(0);
    XCTAssertEqual(gestures.held, 2, @"Discord hears of every step");
    // New messages: the rows move and other ones take their place.
    for (UIView *row in list.subviews) row.frame = CGRectOffset(row.frame, 0, -100);
    FakeSheet *sheet = show(@"message.actions.root");
    XCTAssertEqual(opened.count, 1u);
    XCTAssertEqualObjects(opened[0].press.id, @"101");
    show(@"message.actions.root");
    XCTAssertEqual(opened.count, 1u, @"one press, one menu");
    for (UIView *row in list.subviews) row.frame = CGRectOffset(row.frame, 0, 100);
    for (NSNumber *row in @[@2, @3, @5]) {
        press(row.intValue);
        show(@"message.actions.root");
        XCTAssertEqual(opened.count, 1u, @"row %@ doesn't say which message it is", row);
    }
    press(4);
    show(@"message.actions.root");
    XCTAssertEqual(opened.count, 1u, @"a channel was pressed");
    press(1);
    show(@"Mute Channel");
    show(@"message.actions.root");
    XCTAssertEqual(opened.count, 1u, @"the press was used up");
    press(1);
    show(@"message.actions.root");
    XCTAssertEqualObjects(opened.lastObject.press.id, @"102");

    // The rows, below Discord's.
    FakeScroll *scroll = (FakeScroll *)sheet.subviews[0];
    UIView *rows = [UIView new];
    [rows.heightAnchor constraintEqualToConstant:112].active = YES;
    UIView *entry = named(@"cinder.menu.A.one", CGRectMake(0, 0, 370, 56), rows);
    entry.isAccessibilityElement = YES;
    [opened[0] add:rows];
    XCTAssertTrue(CGRectEqualToRect(rows.frame, CGRectMake(16, 990, 370, 112)), @"%@", NSStringFromCGRect(rows.frame));
    XCTAssertEqual(scroll.contentInset.bottom, 136);
    XCTAssertEqualObjects(sheet.accessibilityElements.lastObject, entry, @"VoiceOver finds it");
    named(nil, CGRectMake(0, 3000, 402, 3), scroll);  // like a scroll bar
    scroll.contentSize = CGSizeMake(402, 728);
    [scroll setNeedsLayout];
    [scroll layoutIfNeeded];
    XCTAssertEqual(rows.frame.origin.y, 728, @"follows Discord's");
    XCTAssertEqual(scroll.contentInset.bottom, 136, @"added once");
    [opened[0] close];
    XCTAssertEqual(sheet.closed, 1);
}

- (void)testEntries {
    UIWindow *window;
    for (UIWindowScene *scene in UIApplication.sharedApplication.connectedScenes) if ([scene isKindOfClass:UIWindowScene.class]) window = scene.keyWindow ?: window;
    MenuHost *host = [MenuHost new];
    __block int closed = 0;
    NSDictionary *target = @{@"id": @"5", @"channel_id": @"20"};
    CinderPluginMenu *menu = [[CinderPluginMenu alloc] initWithHost:host target:target close:^{ closed++; }];
    __block UIView *rows = window;
    [menu load:^(UIView *made) { rows = made; }];
    [self until:^{ return (BOOL)(rows != window); }];
    XCTAssertNil(rows, @"no plugin has any");

    NSArray *path = @[@{@"id": @"sub", @"label": @"More"}];
    host.entries = @[@{@"plugin": @"A", @"id": @"one", @"label": @"One"}, @{@"plugin": @"A", @"id": @"gone", @"label": @"Gone", @"disabled": @YES},
                     @{@"plugin": @"A", @"id": @"info", @"label": @"Info", @"plain": @YES}, @{@"plugin": @"B", @"id": @"x", @"label": @"More / X", @"text": @"X", @"path": path, @"type": @"check", @"checked": @NO},
                     @{@"plugin": @"B", @"id": @"y", @"label": @"More / Y", @"text": @"Y", @"path": path, @"danger": @YES}, @"broken"];
    [menu load:^(UIView *made) { rows = made; }];
    [self until:^{ return (BOOL)(rows != nil); }];
    rows.frame = CGRectMake(16, 200, 370, 4 * 56);
    [window addSubview:rows];
    [window layoutIfNeeded];
    XCTAssertEqual(rows.subviews.count, 4u, @"the submenu is one row");
    XCTAssertEqual(row(rows, @"One").frame.size.height, 56);
    XCTAssertFalse(row(rows, @"Gone").enabled);
    XCTAssertFalse([row(rows, @"Info") accessibilityActivate]);
    XCTAssertTrue(row(rows, @"Info").accessibilityTraits & UIAccessibilityTraitStaticText);

    [row(rows, @"One") sendActionsForControlEvents:UIControlEventTouchUpInside];
    XCTAssertEqual(closed, 1);
    XCTAssertEqualObjects(host.said, (@[@[@"act", @2, target, @"A", @"one"]]), @"what was pressed, and which menu");

    [row(rows, @"More") sendActionsForControlEvents:UIControlEventTouchUpInside];
    UIViewController *(^sheet)(void) = ^{ return window.rootViewController.presentedViewController; };
    [self until:^{ return (BOOL)(row(sheet().view, @"X") != nil && !sheet().isBeingPresented); }];
    XCTAssertFalse(row(sheet().view, @"X").accessibilityTraits & UIAccessibilityTraitSelected);
    NSMutableArray *now = [host.entries mutableCopy];
    NSMutableDictionary *on = [now[3] mutableCopy];
    on[@"checked"] = @YES;
    now[3] = on;
    host.entries = now;
    [row(sheet().view, @"X") accessibilityActivate];
    [self until:^{ return (BOOL)((row(sheet().view, @"X").accessibilityTraits & UIAccessibilityTraitSelected) != 0); }];
    XCTAssertEqual(closed, 1, @"a switch stays open");
    XCTAssertEqualObjects(host.said.lastObject, (@[@"act", @2, target, @"B", @"x"]));
    [row(sheet().view, @"Y") accessibilityActivate];
    [self until:^{ return (BOOL)(closed == 2); }];
    XCTAssertEqualObjects(host.said.lastObject, (@[@"act", @3, target, @"B", @"y"]), @"the new build of the menu");
    [self until:^{ return (BOOL)(sheet() == nil); }];
    [rows removeFromSuperview];
}

@end
