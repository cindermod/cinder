#import <XCTest/XCTest.h>
#import <dlfcn.h>
#import "PhoenixMessages.h"
#import "PhoenixSettings.h"
#import "Recovery.h"

static NSString *const kSend = @"https://discord.com/api/v9/channels/123/messages";
static NSString *const kEdit = @"https://discord.com/api/v9/channels/123/messages/456";
static CinderTransform const upper = ^NSString *(NSString *text, NSString *channel) {
    return [NSString stringWithFormat:@"%@ in %@", text.uppercaseString, channel];
};

static NSMutableURLRequest *request(NSString *method, NSString *url) {
    NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:url]];
    r.HTTPMethod = method;
    return r;
}

static NSData *json(id value) { return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil]; }
static id parsed(NSData *data) { return data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil; }

/// Answers every request itself and keeps what it was sent. Nothing reaches the network.
@interface Wire : NSURLProtocol
@end
static NSData *g_body;
static NSString *g_length;
@implementation Wire
+ (BOOL)canInitWithRequest:(NSURLRequest *)request { return YES; }
+ (NSURLRequest *)canonicalRequestForRequest:(NSURLRequest *)request { return request; }
- (void)startLoading {
    NSMutableData *body = [NSMutableData new];
    NSInputStream *stream = self.request.HTTPBodyStream;
    [stream open];
    uint8_t bytes[1024];
    for (NSInteger n; (n = [stream read:bytes maxLength:sizeof bytes]) > 0;) [body appendBytes:bytes length:n];
    g_body = self.request.HTTPBody ?: body;
    g_length = [self.request valueForHTTPHeaderField:@"Content-Length"];
    NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:self.request.URL statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:nil];
    [self.client URLProtocol:self didReceiveResponse:response cacheStoragePolicy:NSURLCacheStorageNotAllowed];
    [self.client URLProtocolDidFinishLoading:self];
}
- (void)stopLoading {}
@end

@interface Waiter : NSObject <NSURLSessionDataDelegate>
@property(nonatomic) XCTestExpectation *done;
@end
@implementation Waiter
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error { [self.done fulfill]; }
@end

@interface Base : NSObject
- (int)value;
@end
@implementation Base
- (int)value { return 1; }
@end
@interface Child : Base
@end
@implementation Child
@end

@interface PhoenixTests : XCTestCase
@end

@implementation PhoenixTests

- (void)testRewritesSentAndEditedMessagesOnly {
    NSDictionary *message = @{@"content": @"hi / \"é\" 🔥", @"nonce": @"1183000000000000000", @"tts": @NO, @"flags": @4096,
                              @"attachments": @[@{@"id": @"0", @"duration_secs": @1.25}], @"message_reference": @{@"message_id": @"9"}};
    for (NSArray *route in @[@[@"POST", kSend], @[@"PATCH", kEdit], @[@"POST", @"https://canary.discord.com/api/channels/123/messages"]]) {
        NSMutableDictionary *expected = [message mutableCopy];
        expected[@"content"] = @"HI / \"É\" 🔥 in 123";
        XCTAssertEqualObjects(parsed(CinderRewriteMessage(request(route[0], route[1]), json(message), upper)), expected);
    }
    for (NSArray *route in @[@[@"PATCH", kSend], @[@"POST", kEdit], @[@"GET", kSend], @[@"DELETE", kEdit],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/typing"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/456/ack"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/bulk-delete"],
                             @[@"PATCH", @"https://discord.com/api/v9/users/@me"],
                             @[@"POST", @"http://discord.com/api/v9/channels/123/messages"],
                             @[@"POST", @"https://notdiscord.com/api/v9/channels/123/messages"],
                             @[@"POST", @"https://discord.com.example.org/api/v9/channels/123/messages"]])
        XCTAssertNil(CinderRewriteMessage(request(route[0], route[1]), json(message), upper), @"%@", route);
}

- (void)testLeavesOtherBodiesAlone {
    NSMutableURLRequest *send = request(@"POST", kSend);
    XCTAssertNil(CinderRewriteMessage(send, nil, upper));
    XCTAssertNil(CinderRewriteMessage(send, [@"{" dataUsingEncoding:NSUTF8StringEncoding], upper));
    for (id body in @[@[@"content"], @{}, @{@"content": @""}, @{@"content": NSNull.null}, @{@"content": @7}, @{@"flags": @4}])
        XCTAssertNil(CinderRewriteMessage(send, json(body), upper), @"%@", body);
    NSData *body = json(@{@"content": @"hi"});
    XCTAssertNil(CinderRewriteMessage(send, body, ^NSString *(NSString *text, NSString *channel) { return nil; }));
    XCTAssertNil(CinderRewriteMessage(send, body, ^NSString *(NSString *text, NSString *channel) { return text; }));
    [send setValue:@"zstd" forHTTPHeaderField:@"Content-Encoding"];
    XCTAssertNil(CinderRewriteMessage(send, body, upper));
}

- (void)testHooksEveryWayASessionSends {
    static BOOL mine = YES;
    static int seen;
    static const void *caller;
    XCTAssertTrue(CinderHookRequests(^BOOL(const void *address) { caller = address; return mine; }, upper, ^{ seen++; }));
    NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.protocolClasses = @[Wire.class];
    Waiter *waiter = [Waiter new];
    NSURLSession *session = [NSURLSession sessionWithConfiguration:config delegate:waiter delegateQueue:nil];
    NSData *body = json(@{@"content": @"hi"});
    NSMutableURLRequest *send = request(@"POST", kSend), *plain = request(@"POST", kSend);
    send.HTTPBody = body;
    [send setValue:@(body.length).stringValue forHTTPHeaderField:@"Content-Length"];
    NSURLSessionTask *(^start)(int, dispatch_block_t) = ^NSURLSessionTask *(int way, dispatch_block_t done) {
        void (^finish)(NSData *, NSURLResponse *, NSError *) = ^(NSData *d, NSURLResponse *r, NSError *e) { done(); };
        if (way == 0) return [session dataTaskWithRequest:send];
        if (way == 1) return [session dataTaskWithRequest:send completionHandler:finish];
        return [session uploadTaskWithRequest:plain fromData:body completionHandler:finish];
    };
    for (int own = 1; own >= 0; own--)
        for (int way = 0; way < 3; way++) {
            mine = own;
            seen = 0;
            g_body = nil;
            XCTestExpectation *done = [self expectationWithDescription:@"sent"];
            waiter.done = way == 0 ? done : nil;
            [start(way, ^{ [done fulfill]; }) resume];
            [self waitForExpectations:@[done] timeout:10];
            XCTAssertEqualObjects(parsed(g_body), @{@"content": own ? @"HI in 123" : @"hi"}, @"way %d", way);
            if (way < 2) XCTAssertEqual(g_length.integerValue, (NSInteger)g_body.length);
            XCTAssertEqual(seen, own, @"changed once, not once per class: way %d", way);
            Dl_info info, me;
            XCTAssertTrue(dladdr(caller, &info) && dladdr((__bridge const void *)PhoenixTests.class, &me));
            if (own) XCTAssertEqual(info.dli_fbase, me.dli_fbase, @"the caller is the code that sent the request");
        }
    XCTAssertEqualObjects(parsed(send.HTTPBody), @{@"content": @"hi"}, @"the app's own request object stays as it was");
    [session invalidateAndCancel];
}

- (void)testReplacingAnInheritedMethodLeavesTheParentAlone {
    XCTAssertTrue(CinderReplaceMethod(Child.class, @selector(value), ^id(IMP original) {
        return ^int(id me) { return 10 + ((int (*)(id, SEL))original)(me, @selector(value)); };
    }));
    XCTAssertEqual([Child new].value, 11);
    XCTAssertEqual([Base new].value, 1);
    XCTAssertFalse(CinderReplaceMethod(Child.class, NSSelectorFromString(@"nothing"), ^id(IMP original) { return ^{}; }));
}

// Discord's settings home, reduced: a page of cards in a scroll view, with room for the tab bar below.
- (UIScrollView *)settingsIn:(UIWindow *)window page:(UIView **)page {
    UIScrollView *scroll = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 0, 390, 700)];
    scroll.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    UIView *content = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 390, 1000)];
    content.backgroundColor = UIColor.blackColor;
    NSArray *names = @[@"settings.row.account", @"settings.row.logout"];
    for (NSUInteger i = 0; i < names.count; i++) {
        UIView *card = [[UIView alloc] initWithFrame:CGRectMake(16, 100 + 400 * i, 358, 300)];
        card.backgroundColor = [UIColor colorWithWhite:0.15 alpha:1];
        card.layer.cornerRadius = 12;
        UIView *row = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 358, 56)];
        row.accessibilityIdentifier = names[i];
        [card addSubview:row];
        [content addSubview:card];
    }
    [scroll addSubview:content];
    scroll.contentSize = content.bounds.size;
    [window addSubview:scroll];
    *page = content;
    return scroll;
}

- (void)testPlacesTheSettingsRow {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *page;
    UIScrollView *scroll = [self settingsIn:window page:&page];
    __block int opened = 0;
    dispatch_block_t open = ^{ opened++; };
    BOOL (^yes)(void) = ^{ return YES; };
    NSUInteger views = scroll.subviews.count;
    XCTAssertNil(CinderPlaceSettingsRow(scroll, open, ^{ return NO; }), @"left out when the crash note can't be written");
    XCTAssertEqual(scroll.subviews.count, views);

    [NSThread sleepForTimeInterval:0.6];
    UIControl *row = CinderPlaceSettingsRow(scroll, open, yes);
    XCTAssertTrue(CGRectEqualToRect(row.frame, CGRectMake(16, 816, 358, 56)), @"%@", NSStringFromCGRect(row.frame));
    XCTAssertEqual(scroll.contentInset.bottom, 72, @"the same space below as before");
    XCTAssertEqual(row.layer.cornerRadius, 12);
    XCTAssertEqual(row.superview, scroll);
    [row sendActionsForControlEvents:UIControlEventTouchUpInside];
    XCTAssertTrue([row accessibilityActivate]);
    XCTAssertEqual(opened, 2);
    scroll.contentOffset = CGPointMake(0, 372);
    XCTAssertEqual([scroll hitTest:CGPointMake(200, 840) withEvent:nil], row);

    XCTAssertEqual(CinderPlaceSettingsRow(scroll, open, yes), row);
    XCTAssertEqual(scroll.contentInset.bottom, 72, @"added once");
    scroll.contentInset = UIEdgeInsetsMake(0, 0, 30, 0);
    CinderPlaceSettingsRow(scroll, open, yes);
    XCTAssertEqual(scroll.contentInset.bottom, 102, @"Discord's own inset stays");

    [page.subviews[1] setFrame:CGRectMake(16, 700, 358, 300)];
    page.frame = CGRectMake(0, 0, 390, 1200);
    scroll.contentSize = page.bounds.size;
    CinderPlaceSettingsRow(scroll, open, yes);
    XCTAssertEqual(row.frame.origin.y, 1016, @"follows the page");

    for (UIView *card in page.subviews) [card.subviews[0] setAccessibilityIdentifier:@"settings-search"];
    scroll.contentSize = CGSizeMake(390, 1100);
    XCTAssertNil(CinderPlaceSettingsRow(scroll, open, yes), @"gone while searching");
    XCTAssertNil(row.superview);
    XCTAssertEqual(scroll.contentInset.bottom, 30);
}

- (void)testOtherPagesStayAsTheyAre {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *page;
    UIScrollView *scroll = [self settingsIn:window page:&page];
    for (UIView *card in page.subviews) [card.subviews[0] setAccessibilityIdentifier:@"account-email"];
    NSUInteger views = scroll.subviews.count;
    __block BOOL asked = NO;
    XCTAssertNil(CinderPlaceSettingsRow(scroll, ^{}, ^BOOL { asked = YES; return YES; }));
    XCTAssertFalse(asked);
    XCTAssertEqual(scroll.subviews.count, views);
    XCTAssertEqual(scroll.contentInset.bottom, 0);
}

- (void)testRecovery {
    NSURL *file = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[NSString stringWithFormat:@"%@/note.plist", NSUUID.UUID.UUIDString]];
    CinderRecovery *(^launch)(NSString *) = ^(NSString *build) { return [[CinderRecovery alloc] initWithFile:file build:build]; };
    CinderRecovery *app = launch(@"1");
    XCTAssertTrue([app begin]);
    [app settle];
    app = launch(@"1");
    XCTAssertTrue([app begin], @"a good start stays on");
    // It dies here: never settled. Skips 1, 2, 4, 8, 8 launches, and always starts on the next one.
    for (NSNumber *skipped in @[@1, @2, @4, @8, @8]) {
        for (int i = 0; i < skipped.intValue; i++) XCTAssertFalse([launch(@"1") begin], @"%@: %d", skipped, i);
        app = launch(@"1");
        XCTAssertTrue([app begin]);
    }
    XCTAssertTrue([launch(@"2") begin], @"a new build starts over");
    app = launch(@"2");
    XCTAssertFalse([app begin]);
    app = launch(@"2");
    XCTAssertTrue([app begin]);
    [app settle];
    XCTAssertTrue([app arm]);  // dies in the risky part, after a good start
    XCTAssertFalse([launch(@"2") begin]);
    XCTAssertFalse([launch(@"2") begin], @"a good start alone doesn't forget the crashes");
    app = launch(@"2");
    XCTAssertTrue([app begin]);
    [app worked];
    XCTAssertTrue([launch(@"2") begin]);
    XCTAssertFalse([launch(@"2") begin]);
    XCTAssertTrue([launch(@"2") begin], @"only one launch is skipped again");

    NSURL *blocked = [NSURL fileURLWithPath:@"/dev/null/note.plist"];
    XCTAssertFalse([[[CinderRecovery alloc] initWithFile:blocked build:@"1"] begin], @"no note, no risk");
}

@end
