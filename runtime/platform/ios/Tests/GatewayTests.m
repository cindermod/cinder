// Made-up frames only: no account and no network but this machine's own.
#import <XCTest/XCTest.h>
#import <CinderRuntime/CinderRuntime-Swift.h>
#import <dlfcn.h>
#import "CinderTests-Swift.h"
#import "Gateway.h"
#import "GatewayStream.h"
#import "zstd.h"

/// What Discord does with compress=zstd-stream: one stream, one flushed piece for each message.
@interface Packer : NSObject
- (NSData *)pack:(NSData *)data;
@end
@implementation Packer { ZSTD_CCtx *_zstd; }
- (instancetype)init {
    if ((self = [super init])) _zstd = ZSTD_createCCtx();
    return self;
}
- (void)dealloc { ZSTD_freeCCtx(_zstd); }
- (NSData *)pack:(NSData *)data {
    NSMutableData *out = [NSMutableData dataWithLength:ZSTD_compressBound(data.length) + 1024];
    ZSTD_inBuffer in = {data.bytes, data.length, 0};
    ZSTD_outBuffer to = {out.mutableBytes, out.length, 0};
    XCTAssertEqual(ZSTD_compressStream2(_zstd, &to, &in, ZSTD_e_flush), (size_t)0);
    out.length = to.pos;
    return out;
}
@end

@interface FeatureHost : NSObject <CinderFeatureHost>
@property(nonatomic) NSMutableArray *said;
@end
@implementation FeatureHost
- (instancetype)init {
    if ((self = [super init])) _said = [NSMutableArray new];
    return self;
}
- (void)ready { [self say:@"ready"]; }
- (void)missing { [self say:@"missing"]; }
- (void)report:(NSString *)word { [self say:word]; }
- (id)call:(NSString *)name args:(NSArray *)args { return nil; }
- (void)post:(NSString *)name args:(NSArray *)args { [self say:[args.firstObject description]]; }
- (void)later:(NSNumber *)pending done:(void (^)(id))done {}
- (void)say:(NSString *)word { @synchronized (self) { [_said addObject:word]; } }
@end

static NSData *event(NSString *type, NSDictionary *d) {
    return [NSJSONSerialization dataWithJSONObject:@{@"t": type, @"s": @1, @"op": @0, @"d": d} options:0 error:nil];
}
static id parsed(NSString *frame) {
    return [NSJSONSerialization JSONObjectWithData:[frame dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil][@"d"];
}
static NSDictionary *ready(NSString *session) {
    return @{@"session_id": session, @"analytics_token": @"SECRET", @"resume_gateway_url": @"SECRET",
             @"user": @{@"id": @"1", @"username": @"å 🔥", @"email": @"SECRET"},
             @"sessions": @[@{@"session_id": session, @"status": @"online"}, @{@"session_id": @"pc", @"status": @"idle"}]};
}

@interface GatewayTests : XCTestCase
@end
@implementation GatewayTests {
    NSMutableArray<NSArray *> *_events;
    NSMutableArray<NSString *> *_states;
}

- (void)setUp {
    _events = [NSMutableArray new];
    _states = [NSMutableArray new];
}

- (void)listen:(CinderGatewayReader *)reader {
    [reader start:^(NSString *type, NSString *frame) { @synchronized (self) { [self->_events addObject:@[type, parsed(frame) ?: NSNull.null]]; } }
            state:^(NSString *state) { @synchronized (self) { [self->_states addObject:state]; } }];
}

- (void)until:(BOOL (^)(void))done {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:20];
    while (!done() && end.timeIntervalSinceNow > 0) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    XCTAssertTrue(done(), @"%@ %@", _states, _events);
}

- (NSArray *)types {
    NSMutableArray *types = [NSMutableArray new];
    @synchronized (self) { for (NSArray *event in _events) [types addObject:event[0]]; }
    return types;
}
- (NSString *)state { @synchronized (self) { return _states.lastObject; } }

static NSURL *gateway(NSString *query) { return [NSURL URLWithString:[@"wss://gateway.discord.gg/?" stringByAppendingString:query]]; }
static NSURLSessionWebSocketMessage *binary(NSData *data) { return [[NSURLSessionWebSocketMessage alloc] initWithData:data]; }

- (void)testOnlyDiscordsGateway {
    for (NSString *url in @[@"wss://gateway.discord.gg/?v=9", @"wss://gateway-us-east1-b.discord.gg/", @"wss://GATEWAY.discord.gg"])
        XCTAssertTrue(CinderIsGateway([NSURL URLWithString:url]), @"%@", url);
    for (NSString *url in @[@"wss://remote-auth-gateway.discord.gg/?v=2", @"ws://gateway.discord.gg", @"https://gateway.discord.gg", @"wss://gateway.discord.gg.example.org", @"wss://sweden1.discord.media", @"wss://gatewaydiscord.gg"])
        XCTAssertFalse(CinderIsGateway([NSURL URLWithString:url]), @"%@", url);
    XCTAssertFalse(CinderIsGateway(nil));
}

/// Through a real socket, with the hook, and a client in Swift.
- (void)testReadsAlong {
    static CinderGatewayReader *reader;
    static BOOL mine = YES;
    reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    XCTAssertTrue(CinderHookGateway(^BOOL(const void *caller) {
        Dl_info info, me;
        return mine && dladdr(caller, &info) && dladdr((__bridge const void *)GatewayTests.class, &me) && info.dli_fbase == me.dli_fbase;
    }, ^BOOL(NSURL *url) { return [url.query containsString:@"encoding"]; }, reader));
    Packer *packer = [Packer new];
    NSMutableArray<NSData *> *frames = [NSMutableArray new];
    NSMutableString *large = [NSMutableString new];
    for (int i = 0; i < 60000; i++) [large appendFormat:@"%d å ", i * 7919];
    NSDictionary *hello = @{@"op": @10, @"d": @{@"heartbeat_interval": @41250}};
    [frames addObject:[packer pack:[NSJSONSerialization dataWithJSONObject:hello options:0 error:nil]]];
    [frames addObject:[packer pack:event(@"READY", ready(@"mine"))]];
    [frames addObject:[packer pack:event(@"VOICE_SERVER_UPDATE", @{@"token": @"SECRET", @"endpoint": @"SECRET"})]];
    [frames addObject:[packer pack:event(@"MESSAGE_CREATE", @{@"id": @"5", @"content": large, @"author": @{@"id": @"2"}, @"new_field": @"SECRET"})]];
    [frames addObject:[packer pack:event(@"VOICE_STATE_UPDATE", @{@"user_id": @"1", @"session_id": @"mine"})]];
    [frames addObject:[packer pack:event(@"VOICE_STATE_UPDATE", @{@"user_id": @"1", @"session_id": @"pc"})]];

    GatewaySocket *socket = [GatewaySocket new];
    NSURLSession *session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    [socket open:session query:@"encoding=json&v=9&compress=zstd-stream"];
    for (NSData *frame in frames) [socket send:frame text:NO];
    [self until:^{ return (BOOL)(socket.received.count == frames.count); }];
    XCTAssertEqualObjects(socket.received, frames, @"Discord gets what it always got");
    [self listen:reader];
    [self until:^{ return (BOOL)(self.types.count == 4); }];
    XCTAssertEqualObjects(self.types, (@[@"READY", @"MESSAGE_CREATE", @"VOICE_STATE_UPDATE", @"VOICE_STATE_UPDATE"]), @"kept until someone listened, in order");
    XCTAssertEqualObjects(self.state, @"reading");
    XCTAssertEqualObjects(_events[0][1], (@{@"session_id": @"this-device", @"user": @{@"id": @"1", @"username": @"å 🔥"},
        @"sessions": @[@{@"session_id": @"this-device", @"status": @"online"}, @{@"session_id": @"other-device-1", @"status": @"idle"}]}));
    XCTAssertEqualObjects(_events[1][1], (@{@"id": @"5", @"content": large, @"author": @{@"id": @"2"}}));
    XCTAssertEqualObjects(_events[2][1][@"session_id"], @"this-device");
    XCTAssertEqualObjects(_events[3][1][@"session_id"], @"other-device-1");

    [reader want:@[@"TYPING_START"]];
    [socket send:[packer pack:event(@"MESSAGE_DELETE", @{@"id": @"5"})] text:NO];
    [socket send:[packer pack:event(@"TYPING_START", @{@"user_id": @"2"})] text:NO];
    [self until:^{ return (BOOL)(self.types.count == 5); }];
    XCTAssertEqualObjects(self.types.lastObject, @"TYPING_START", @"only what is wanted");

    // Somebody else's socket, and one that isn't the gateway.
    for (int i = 0; i < 2; i++) {
        mine = i;
        GatewaySocket *other = [GatewaySocket new];
        [other open:session query:i ? @"v=9" : @"encoding=json"];
        NSData *typing = event(@"TYPING_START", @{@"user_id": @"3"});
        [other send:typing text:YES];
        [self until:^{ return (BOOL)(other.received.count == 1); }];
        [other end];
    }
    // Broken data: Cinder is out, Discord is not.
    NSData *broken = [@"not zstd at all" dataUsingEncoding:NSUTF8StringEncoding];
    [socket send:broken text:NO];
    [socket send:[packer pack:event(@"TYPING_START", @{@"user_id": @"4"})] text:NO];
    [self until:^{ return [self.state hasPrefix:@"stopped"]; }];
    XCTAssertEqualObjects(self.state, @"stopped-broken");
    [self until:^{ return (BOOL)(socket.received.count == frames.count + 4); }];
    XCTAssertEqualObjects(socket.received[frames.count + 2], broken);
    XCTAssertEqual(self.types.count, 5u);
    [socket end];
    [self until:^{ return socket.isOver; }];
    [session invalidateAndCancel];
}

- (void)testANewConnectionStartsOver {
    CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    [self listen:reader];
    id last;
    for (NSString *session in @[@"first", @"second"]) {
        id connection = [reader connect:gateway(@"encoding=json&compress=zstd-stream")];
        [reader message:binary([[Packer new] pack:event(@"READY", ready(session))]) on:connection];
        if (last) [reader message:binary(NSData.data) on:last];
        [reader closed:last ?: connection];
        last = connection;
    }
    id plain = [reader connect:gateway(@"encoding=json&v=9")];
    [reader message:[[NSURLSessionWebSocketMessage alloc] initWithString:[[NSString alloc] initWithData:event(@"VOICE_STATE_UPDATE", @{@"session_id": @"first"}) encoding:NSUTF8StringEncoding]] on:plain];
    [self until:^{ return (BOOL)(self.types.count == 3); }];
    XCTAssertEqualObjects(_events[1][1][@"session_id"], @"this-device");
    XCTAssertEqualObjects(_events[2][1][@"session_id"], @"other-device-2", @"this device's old session is another one now");
    XCTAssertEqualObjects(_states, (@[@"waiting", @"reading"]));
}

- (void)testAConnectionThatResumesHasNoReady {
    CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    NSMutableArray *sizes = [NSMutableArray new];
    reader.onSize = ^(NSString *word) { @synchronized (sizes) { [sizes addObject:word]; } };
    [self listen:reader];
    Packer *packer = [Packer new];
    id connection = [reader connect:gateway(@"encoding=json&compress=zstd-stream")];
    [reader message:binary([packer pack:event(@"RESUMED", @{@"_trace": @[@"SECRET"]})]) on:connection];
    [reader message:binary([packer pack:event(@"TYPING_START", @{@"user_id": @"2"})]) on:connection];
    [self until:^{ return (BOOL)(self.types.count == 1); }];
    XCTAssertEqualObjects(self.state, @"resumed");
    connection = [reader connect:gateway(@"encoding=json&compress=zstd-stream")];
    [reader message:binary([[Packer new] pack:event(@"READY", ready(@"mine"))]) on:connection];
    [self until:^{ return [self.state isEqual:@"reading"]; }];
    [reader message:binary([[Packer new] pack:event(@"RESUMED", @{})]) on:[reader connect:gateway(@"encoding=json&compress=zstd-stream")]];
    [reader message:binary(event(@"TYPING_START", @{@"user_id": @"2"})) on:[reader connect:gateway(@"encoding=json")]];
    [self until:^{ return (BOOL)(self.types.count == 3); }];
    XCTAssertEqualObjects(self.state, @"reading", @"what READY said is still there");
    @synchronized (sizes) {
        XCTAssertEqual(sizes.count, 4u);
        XCTAssertTrue([sizes[0] hasPrefix:@"window-2"], @"%@", sizes);
        XCTAssertTrue([sizes containsObject:@"ready-1mb"], @"%@", sizes);
    }
}

- (void)testFormatsItCantRead {
    for (NSString *query in @[@"encoding=json&compress=zlib-stream", @"encoding=etf&compress=zstd-stream"]) {
        CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:nil];
        [self listen:reader];
        XCTAssertNil([reader connect:gateway(query)]);
        [self until:^{ return [self.state isEqual:@"stopped-format"]; }];
        XCTAssertNil([reader connect:gateway(@"encoding=json&compress=zstd-stream")], @"final");
        [self setUp];
    }
}

- (void)testLimits {
    CinderGatewayStream *stream = CinderGatewayStreamNew(100000);
    Packer *packer = [Packer new];
    CinderBuffer out = {0};
    for (NSUInteger size = 99990; size <= 100001; size++) {
        NSData *packed = [packer pack:[NSMutableData dataWithLength:size]];
        XCTAssertLessThan(packed.length, 1000u);
        XCTAssertEqual(CinderGatewayStreamRead(stream, packed.bytes, packed.length, &out), size <= 100000, @"%lu", (unsigned long)size);
        if (size <= 100000) XCTAssertEqual(out.length, size);
        XCTAssertLessThanOrEqual(out.capacity, 100001u);
    }
    CinderGatewayStreamFree(stream);
    free(out.data);

    CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    [self listen:reader];
    NSData *bomb = [[Packer new] pack:[NSMutableData dataWithLength:(64 << 20) + 1]];
    [reader message:binary(bomb) on:[reader connect:gateway(@"encoding=json&compress=zstd-stream")]];
    [self until:^{ return [self.state isEqual:@"stopped-broken"]; }];

    reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    [self listen:reader];
    [reader message:binary([NSMutableData dataWithLength:(32 << 20) + 1]) on:[reader connect:gateway(@"encoding=json&compress=zstd-stream")]];
    [self until:^{ return [self.state isEqual:@"stopped-behind"]; }];
}

- (void)testHoldsOnlySoMuchBeforeAnyoneListens {
    CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:nil];
    id connection = [reader connect:gateway(@"encoding=json&compress=zstd-stream")];
    Packer *packer = [Packer new];
    NSString *text = [@"" stringByPaddingToLength:9 << 20 withString:@"text " startingAtIndex:0];
    for (int i = 0; i < 6; i++) [reader message:binary([packer pack:event(@"MESSAGE_CREATE", @{@"content": text})]) on:connection];
    [self listen:reader];
    [self until:^{ return [self.state isEqual:@"stopped-behind"]; }];
    XCTAssertEqual(self.types.count, 0u);
}

- (void)testACrashWhileReadingLeavesItOutNextTime {
    NSURL *file = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
    CinderRecovery *(^launch)(void) = ^{ return [[CinderRecovery alloc] initWithFile:file build:@"1"]; };
    CinderRecovery *notes = launch();
    XCTAssertTrue([notes begin]);
    CinderGatewayReader *reader = [[CinderGatewayReader alloc] initWithNotes:notes];
    [self listen:reader];
    id connection = [reader connect:gateway(@"encoding=json&compress=zstd-stream")];
    [reader message:binary([[Packer new] pack:event(@"READY", ready(@"mine"))]) on:connection];
    [self until:^{ return (BOOL)(self.types.count == 1); }];
    XCTAssertFalse([launch() begin], @"the app died right after its READY");
    XCTAssertTrue([launch() begin], @"once");

    notes = launch();
    XCTAssertTrue([notes begin]);
    reader = [[CinderGatewayReader alloc] initWithNotes:notes];
    connection = [reader connect:gateway(@"encoding=json")];
    [reader message:binary(event(@"READY", ready(@"mine"))) on:connection];
    [reader closed:connection];
    XCTestExpectation *closed = [self expectationWithDescription:@"closed"];
    [reader start:^(NSString *t, NSString *f) {} state:^(NSString *s) { [closed fulfill]; }];
    [self waitForExpectations:@[closed] timeout:10];
    XCTAssertTrue([launch() begin], @"a connection that ended is no crash");
}

- (void)testTheFeatureStaysOutWithoutAPluginThatNeedsIt {
    FeatureHost *host = [FeatureHost new];
    id<CinderFeature> feature = [[NSClassFromString(@"CinderPhoenix_gateway_events") alloc] initWithHost:host];
    XCTAssertNotNil(feature);
    XCTAssertEqualObjects(host.said, (@[@"gateway-not-needed"]));
    (void)[feature receive:@"wanted" args:@[@[@"READY"]]];
}

#pragma mark - toast

- (UIView *)toastIn:(UIWindow *)window {
    for (UIView *view in window.subviews) if ([view.accessibilityIdentifier isEqual:@"cinder-toast"]) return view;
    return nil;
}

static UILabel *labelIn(UIView *view) {
    if ([view isKindOfClass:UILabel.class]) return (UILabel *)view;
    for (UIView *child in view.subviews) if (labelIn(child)) return labelIn(child);
    return nil;
}

- (void)testToast {
    UIWindow *window;
    for (UIWindowScene *scene in UIApplication.sharedApplication.connectedScenes)
        if ([scene isKindOfClass:UIWindowScene.class]) window = scene.keyWindow ?: window;
    XCTAssertNotNil(window);
    FeatureHost *host = [FeatureHost new];
    id<CinderFeature> toast = [[NSClassFromString(@"CinderPhoenix_toast") alloc] initWithHost:host];
    XCTAssertEqualObjects(host.said, @[@"ready"]);
    for (NSArray *args in @[@[], @[@""], @[@"  \n"], @[NSNull.null], @[@5, @0]]) (void)[toast receive:@"show" args:args];
    (void)[toast receive:@"other" args:@[@"no"]];
    dispatch_async(dispatch_get_global_queue(0, 0), ^{ (void)[toast receive:@"show" args:@[@" Copied ", @1]]; });
    [self until:^{ return (BOOL)([self toastIn:window] != nil); }];
    UIView *first = [self toastIn:window];
    XCTAssertEqualObjects(labelIn(first).text, @"Copied");
    [window layoutIfNeeded];
    XCTAssertGreaterThanOrEqual(first.frame.origin.y, window.safeAreaInsets.top);
    XCTAssertTrue(CGRectContainsRect(window.bounds, first.frame), @"%@", NSStringFromCGRect(first.frame));
    XCTAssertNil([first hitTest:CGPointMake(20, 20) withEvent:nil], @"never takes a touch");

    (void)[toast receive:@"show" args:@[[@"" stringByPaddingToLength:2000 withString:@"long 👩‍👩‍👧 " startingAtIndex:0], @2]];
    [self until:^{ return (BOOL)([self toastIn:window] != first); }];
    UIView *second = [self toastIn:window];
    XCTAssertNil(first.superview, @"one at a time");
    XCTAssertLessThan(labelIn(second).text.length, 320u);
    [window layoutIfNeeded];
    XCTAssertTrue(CGRectContainsRect(window.bounds, second.frame), @"%@", NSStringFromCGRect(second.frame));
    [self until:^{ return (BOOL)([self toastIn:window] == nil); }];
}

@end
