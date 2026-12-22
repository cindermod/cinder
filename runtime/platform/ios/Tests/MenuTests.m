#import <XCTest/XCTest.h>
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
    event(@"READY", @{});
    XCTAssertNil([seen message:@"6"], @"it can be another account");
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
