#import <XCTest/XCTest.h>
#import <dlfcn.h>
#import "PhoenixMessages.h"
#import "PhoenixSettings.h"
#import "Recovery.h"

static NSString *const kSend = @"https://discord.com/api/v9/channels/123/messages";
static NSString *const kEdit = @"https://discord.com/api/v9/channels/123/messages/456";
/// Plugins that answer at once: the text to send, nil to leave it, or kStop.
static NSString *const kStop = @"stop!";
static CinderTransform at_once(NSString *(^plugins)(NSString *text, NSString *channel, NSString *edited)) {
    return ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        NSString *out = plugins(text, channel, edited);
        done(out == kStop ? CinderOutcomeStopped : out ? CinderOutcomeChanged : CinderOutcomeSame, out);
    };
}
static NSString *(^const loud)(NSString *, NSString *, NSString *) = ^NSString *(NSString *text, NSString *channel, NSString *edited) {
    return [NSString stringWithFormat:@"%@ in %@", text.uppercaseString, channel];
};
#define upper at_once(loud)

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
static NSData *g_answer;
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
    if (g_answer) [self.client URLProtocol:self didLoadData:g_answer];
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

/// Counts how often someone looks for a settings row here.
@interface CountedView : UIView
@property(nonatomic) int asked;
@end
@implementation CountedView
- (NSString *)accessibilityIdentifier {
    self.asked++;
    return nil;
}
@end

/// Undoes any inset in its own layout, which asks for the next one.
@interface StubbornScroll : UIScrollView
@property(nonatomic) int changes;
@end
@implementation StubbornScroll
- (void)setContentInset:(UIEdgeInsets)inset {
    if (!UIEdgeInsetsEqualToEdgeInsets(inset, self.contentInset)) self.changes++;
    [super setContentInset:inset];
    [self setNeedsLayout];
}
- (void)layoutSubviews {
    [super layoutSubviews];
    if (self.contentInset.bottom) self.contentInset = UIEdgeInsetsZero;
    CinderPlaceSettingsRow(self, ^{}, ^{ return YES; });
}
@end

@interface PhoenixTests : XCTestCase
@end

@implementation PhoenixTests

- (void)testRewritesSentAndEditedMessagesOnly {
    NSDictionary *message = @{@"content": @"hi / \"é\" 🔥", @"nonce": @"1183000000000000000", @"tts": @NO, @"flags": @4096,
                              @"attachments": @[@{@"id": @"0", @"duration_secs": @1.25}], @"message_reference": @{@"message_id": @"9"}};
    for (NSArray *route in @[@[@"POST", kSend], @[@"PATCH", kEdit], @[@"POST", @"https://canary.discord.com/api/channels/123/messages"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/announcement"]]) {
        NSMutableDictionary *expected = [message mutableCopy];
        expected[@"content"] = @"HI / \"É\" 🔥 in 123";
        XCTAssertEqualObjects(parsed(CinderRewriteMessage(request(route[0], route[1]), json(message), upper, NULL)), expected);
    }
    for (NSArray *route in @[@[@"PATCH", kSend], @[@"POST", kEdit], @[@"GET", kSend], @[@"DELETE", kEdit],
                             @[@"PATCH", @"https://discord.com/api/v9/channels/123/messages/announcement"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/456/crosspost"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/456/threads"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/threads"],
                             @[@"GET", @"https://discord.com/api/v9/channels/123/threads/search"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/typing"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/456/ack"],
                             @[@"POST", @"https://discord.com/api/v9/channels/123/messages/bulk-delete"],
                             @[@"PATCH", @"https://discord.com/api/v9/users/@me"],
                             @[@"POST", @"http://discord.com/api/v9/channels/123/messages"],
                             @[@"POST", @"https://notdiscord.com/api/v9/channels/123/messages"],
                             @[@"POST", @"https://discord.com.example.org/api/v9/channels/123/messages"]])
        XCTAssertNil(CinderRewriteMessage(request(route[0], route[1]), json(message), upper, NULL), @"%@", route);
}

// A message it can't read is a fault, so that the user is asked when a plugin protects something. Only a message.
- (void)testAMessageItCantRead {
    NSMutableURLRequest *packed = request(@"POST", kSend), *stream = request(@"POST", kSend), *other = request(@"POST", @"https://discord.com/api/v9/channels/123/typing");
    for (NSMutableURLRequest *r in @[packed, other]) [r setValue:@"zstd" forHTTPHeaderField:@"Content-Encoding"];
    stream.HTTPBodyStream = [NSInputStream inputStreamWithData:json(@{@"content": @"hi"})];
    NSData *body = json(@{@"content": @"hi"});
    XCTAssertThrows(CinderRewriteMessage(packed, body, upper, NULL));
    XCTAssertThrows(CinderRewriteMessage(stream, nil, upper, NULL));
    for (NSData *odd in @[[@"{" dataUsingEncoding:NSUTF8StringEncoding], json(@[@"content"])]) XCTAssertThrows(CinderRewriteMessage(request(@"POST", kSend), odd, upper, NULL));
    XCTAssertNil(CinderRewriteMessage(other, body, upper, NULL));
}

- (void)testLeavesOtherBodiesAlone {
    NSMutableURLRequest *send = request(@"POST", kSend);
    XCTAssertNil(CinderRewriteMessage(send, nil, upper, NULL));
    for (id body in @[@{}, @{@"content": @""}, @{@"content": NSNull.null}, @{@"content": @7}, @{@"flags": @4}])
        XCTAssertNil(CinderRewriteMessage(send, json(body), upper, NULL), @"%@", body);
    NSData *body = json(@{@"content": @"hi"});
    XCTAssertNil(CinderRewriteMessage(send, body, at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return nil; }), NULL));
    XCTAssertNil(CinderRewriteMessage(send, body, at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return text; }), NULL));
}

- (void)testKeepsPickedLinks {
    NSMutableURLRequest *send = request(@"POST", kSend);
    for (NSString *link in @[@"https://tenor.com/view/cat-123", @"https://media.tenor.com/a/cat.mp4 ", @"https://giphy.com/gifs/x",
                             @"https://klipy.com/gifs/x", @"https://example.org/a/cat.GIF?size=2", @"https://discord.gg/abc",
                             @"https://discord.com/invite/abc", @"https://ptb.discord.com/invite/abc",
                             @"https://discord.gift/abc", @"https://discord.com/gifts/abc"])
        XCTAssertNil(CinderRewriteMessage(send, json(@{@"content": link}), upper, NULL), @"%@", link);
    for (NSString *text in @[@"https://example.org/page", @"look https://discord.gg/abc", @"https://nottenor.com/view/1", @"https://discord.com/channels/1/2", @"a: b"])
        XCTAssertNotNil(CinderRewriteMessage(send, json(@{@"content": text}), upper, NULL), @"%@", text);
}

- (void)testChangesAMessageOnce {
    NSMutableURLRequest *send = request(@"POST", kSend);
    CinderTransform more = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return [text stringByAppendingString:@"!"]; });
    NSString *(^sent)(NSDictionary *) = ^NSString *(NSDictionary *message) { return parsed(CinderRewriteMessage(send, json(message), more, NULL))[@"content"]; };
    CinderChange *change = CinderMarkChanged(@"once", @"once!", nil);
    XCTAssertEqualObjects(sent(@{@"content": @"other"}), @"other!");
    XCTAssertFalse(change.sent);
    XCTAssertNil(sent(@{@"content": @"once! "}), @"changed before it got here");
    XCTAssertTrue(change.sent);
    XCTAssertNil(sent(@{@"content": @"once!"}), @"also when it is sent again");
    XCTAssertEqualObjects(sent(@{@"content": @"once"}), @"once!", @"the change was not taken, so it is made here");
    for (int i = 0; i < 200; i++) CinderMarkChanged(@"x", @(i).stringValue, nil);
    XCTAssertNotNil(sent(@{@"content": @"once!"}), @"only the last ones are kept");
}

- (void)testRecognisesAChangedMessageInAnotherForm {
    NSMutableURLRequest *send = request(@"POST", kSend);
    CinderTransform more = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return [text stringByAppendingString:@"!"]; });
    NSString *(^nonce)(NSTimeInterval) = ^(NSTimeInterval ago) {
        return @(((unsigned long long)((NSDate.date.timeIntervalSince1970 - ago) * 1000) - 1420070400000ull) << 22).stringValue;
    };
    BOOL (^changes)(NSString *, NSString *) = ^BOOL(NSString *text, NSString *when) {
        return CinderRewriteMessage(send, json(when ? @{@"content": text, @"nonce": when} : @{@"content": text}), more, NULL) != nil;
    };
    CinderMarkChanged(@"@Bob /hi", @"@Bob hello there", @[@"hello there"]);
    XCTAssertTrue(changes(@"<@9> /hi", nonce(0)), @"without the new part it still has to be changed");
    XCTAssertTrue(changes(@"<@9> hello there", nonce(120)), @"sent long before");
    XCTAssertFalse(changes(@"<@9> hello there", nonce(0)));
    XCTAssertFalse(changes(@"<@9> hello there", nonce(0)), @"sent again");
    XCTAssertTrue(changes(@"<@8> hello there", nonce(0)), @"another message");
    CinderMarkChanged(@":a: /hi", @":a: hello there", @[@"hello there"]);
    XCTAssertFalse(changes(@"<:a:1> hello there", nil), @"also without a nonce");
}

- (void)testForumPosts {
    NSString *url = @"https://discord.com/api/v9/channels/123/threads?use_nested_fields=1";
    NSDictionary *post = @{@"name": @"a title", @"auto_archive_duration": @4320, @"applied_tags": @[@"5"],
                           @"message": @{@"content": @"first", @"sticker_ids": @[], @"attachments": @[@{@"id": @"0", @"filename": @"a.png"}]}};
    NSMutableDictionary *expected = [post mutableCopy], *message = [post[@"message"] mutableCopy];
    message[@"content"] = @"FIRST in 123";
    expected[@"message"] = message;
    XCTAssertEqualObjects(parsed(CinderRewriteMessage(request(@"POST", url), json(post), upper, NULL)), expected, @"the title stays");
    for (id other in @[@{@"name": @"a", @"type": @11}, @{@"name": @"a", @"message": @"x"}, @{@"name": @"a", @"message": @{}},
                       @{@"name": @"a", @"message": @{@"content": @""}}, @{@"name": @"a", @"content": @"x"}])
        XCTAssertNil(CinderRewriteMessage(request(@"POST", url), json(other), upper, NULL), @"%@", other);
    for (NSString *method in @[@"PATCH", @"GET"]) XCTAssertNil(CinderRewriteMessage(request(method, url), json(post), upper, NULL));
}

- (void)testPluginsHearWhichMessageIsEdited {
    __block NSString *heard = @"nothing";
    CinderTransform listen = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { heard = edited; return nil; });
    CinderRewriteMessage(request(@"PATCH", kEdit), json(@{@"content": @"hi"}), listen, NULL);
    XCTAssertEqualObjects(heard, @"456");
    CinderRewriteMessage(request(@"POST", kSend), json(@{@"content": @"hi"}), listen, NULL);
    XCTAssertNil(heard);
}

- (void)testAnEditThatTheBoxTookForANewMessage {
    // Changes new messages only, as Text Replace does.
    CinderTransform onlyNew = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) {
        return edited ? nil : [text stringByReplacingOccurrencesOfString:@"/hi" withString:@"hello"];
    });
    NSString *(^edit)(NSString *) = ^NSString *(NSString *text) {
        return parsed(CinderRewriteMessage(request(@"PATCH", kEdit), json(@{@"content": text}), onlyNew, NULL))[@"content"];
    };
    CinderChange *change = CinderMarkChanged(@"e1 /hi @Bob /hi", @"e1 hello @Bob hello", @[@"hello", @"hello"]);
    change.removed = @[@"/hi", @"/hi"];
    XCTAssertEqualObjects(edit(@"e1 hello <@9> hello"), @"e1 /hi <@9> /hi", @"back to what was typed, also in the form it is sent in");
    change = CinderMarkChanged(@"e2 a b", @"e2 b", @[@""]);
    change.removed = @[@"a "];
    XCTAssertNil(edit(@"e2 b"), @"no telling where it was");
    CinderMarkChanged(@"e3", @"e3!", nil);
    XCTAssertNil(edit(@"e3!"));
    // The words of a message that was sent earlier, typed by hand into an edit.
    change = CinderMarkChanged(@"e4 /hi", @"e4 hello", @[@"hello"]);
    change.removed = @[@"/hi"];
    CinderRewriteMessage(request(@"POST", kSend), json(@{@"content": @"e4 hello"}), onlyNew, NULL);
    XCTAssertTrue(change.sent);
    XCTAssertNil(edit(@"e4 hello"), @"stays as it was typed");
}

- (void)testACancelledMessageIsNeverSent {
    BOOL cancelled = NO;
    CinderTransform refuse = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return [text isEqual:@"no"] ? kStop : nil; });
    XCTAssertNil(CinderRewriteMessage(request(@"POST", kSend), json(@{@"content": @"yes"}), refuse, &cancelled));
    XCTAssertFalse(cancelled);
    XCTAssertNil(CinderRewriteMessage(request(@"POST", kSend), json(@{@"content": kStop.mutableCopy}), refuse, &cancelled), @"a text like it is a text");
    XCTAssertFalse(cancelled);
    for (NSArray *route in @[@[@"POST", kSend], @[@"PATCH", kEdit]]) {
        cancelled = NO;
        XCTAssertNil(CinderRewriteMessage(request(route[0], route[1]), json(@{@"content": @"no"}), refuse, &cancelled));
        XCTAssertTrue(cancelled);
    }
}

- (void)testHooksEveryWayASessionSends {
    static BOOL mine = YES;
    static int seen;
    static const void *caller;
    static NSMutableArray *history;
    history = [NSMutableArray new];
    static int left;
    XCTAssertTrue(CinderHookHistory(^BOOL(const void *address) { return mine; }, ^(NSData *data) { @synchronized (history) { [history addObject:data]; } }, ^{ left++; }));
    static BOOL held;
    static int faults;
    static NSMutableArray<void (^)(CinderChoice)> *questions;
    questions = [NSMutableArray new];
    static BOOL works, lost, needed;
    static NSString *said;
    CinderHold *rules = [CinderHold new];
    rules.fault = ^BOOL { faults++; return held; };
    rules.unprotected = ^NSString *(BOOL files) { return lost && files ? @"names" : nil; };
    rules.ask = ^(NSString *why, BOOL files, BOOL (^still)(void), void (^answer)(CinderChoice)) {
        said = why;
        needed = still();
        @synchronized (questions) { [questions addObject:[answer copy]]; }
    };
    CinderTransform answers = at_once(^NSString *(NSString *text, NSString *channel, NSString *edited) { return [text isEqual:@"stop"] ? kStop : loud(text, channel, edited); });
    XCTAssertTrue(CinderHookRequests(^BOOL(const void *address) { caller = address; return mine; }, ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        if ([text isEqual:@"odd"] && !works) done(CinderOutcomeChanged, nil); else answers(text, channel, edited, done);
    }, rules, ^{ seen++; }));
    NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.protocolClasses = @[Wire.class];
    Waiter *waiter = [Waiter new];
    NSURLSession *session = [NSURLSession sessionWithConfiguration:config delegate:waiter delegateQueue:nil];
    __block NSData *body = json(@{@"content": @"hi"});
    NSMutableURLRequest *send = request(@"POST", kSend), *plain = request(@"POST", kSend);
    send.HTTPBody = body;
    for (NSMutableURLRequest *r in @[send, plain]) [r setValue:@(body.length).stringValue forHTTPHeaderField:@"Content-Length"];
    static NSInteger status;   // what the app's code heard
    NSURLSessionTask *(^start)(int, dispatch_block_t) = ^NSURLSessionTask *(int way, dispatch_block_t done) {
        void (^finish)(NSData *, NSURLResponse *, NSError *) = ^(NSData *d, NSURLResponse *r, NSError *e) { status = [r isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)r).statusCode : 0; done(); };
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
            XCTAssertEqual(g_length.integerValue, (NSInteger)g_body.length, @"way %d", way);
            XCTAssertEqual(seen, own, @"changed once, not once per class: way %d", way);
            Dl_info info, me;
            XCTAssertTrue(dladdr(caller, &info) && dladdr((__bridge const void *)PhoenixTests.class, &me));
            if (own) XCTAssertEqual(info.dli_fbase, me.dli_fbase, @"the caller is the code that sent the request");
        }
    XCTAssertEqualObjects(parsed(send.HTTPBody), @{@"content": @"hi"}, @"the app's own request object stays as it was");
    // A plugin that cancels: nothing goes out, whichever way, and the app hears that it failed.
    mine = YES;
    body = json(@{@"content": @"stop"});
    send.HTTPBody = body;
    for (int way = 0; way < 3; way++) {
        g_body = nil;
        XCTestExpectation *done = [self expectationWithDescription:@"failed"];
        waiter.done = way == 0 ? done : nil;
        NSURLSessionTask *task = start(way, ^{ [done fulfill]; });
        [task resume];
        [self waitForExpectations:@[done] timeout:10];
        XCTAssertEqual(task.error.code, NSURLErrorCancelled, @"way %d", way);
        if (way) XCTAssertEqual(status, 403, @"refused, so nobody tries it again by itself");
        XCTAssertNil(g_body, @"way %d", way);
    }
    XCTAssertEqual(faults, 0);
    // A fault of ours: as Discord wrote it when nothing is protected.
    body = json(@{@"content": @"odd"});
    send.HTTPBody = body;
    for (int way = 0; way < 3; way++) {
        g_body = nil;
        XCTestExpectation *done = [self expectationWithDescription:@"over"];
        waiter.done = way == 0 ? done : nil;
        [start(way, ^{ [done fulfill]; }) resume];
        [self waitForExpectations:@[done] timeout:10];
        XCTAssertEqualObjects(g_body, body, @"way %d", way);
    }
    XCTAssertEqual(faults, 3);
    // Otherwise it is held, and Discord's code hears nothing until the user has decided. Then once.
    held = YES;
    void (^wait)(BOOL (^)(void)) = ^(BOOL (^until)(void)) {
        NSDate *end = [NSDate dateWithTimeIntervalSinceNow:5];
        while (end.timeIntervalSinceNow > 0 && !until()) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        XCTAssertTrue(until());
    };
    int (^asked)(void) = ^int { @synchronized (questions) { return (int)questions.count; } };
    for (int way = 1; way < 3; way++)
        for (NSNumber *choice in @[@(CinderChoiceNot), @(CinderChoiceAnyway), @(CinderChoiceAgain)]) {
            works = NO;
            g_body = nil;
            __block int heard = 0;
            [questions removeAllObjects];
            [start(way, ^{ heard++; }) resume];
            wait(^BOOL { return asked() == 1; });
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
            XCTAssertEqual(heard, 0, @"it waits");
            XCTAssertNil(g_body);
            if (choice.integerValue == CinderChoiceAgain) {
                questions[0](CinderChoiceAgain);
                wait(^BOOL { return asked() == 2; });   // it still doesn't work
                XCTAssertEqual(heard, 0);
                works = YES;
            }
            questions.lastObject(choice.integerValue);
            wait(^BOOL { return heard == 1; });
            NSDictionary *expected = @{@(CinderChoiceAnyway): @{@"content": @"odd"}, @(CinderChoiceAgain): @{@"content": @"ODD in 123"}}[choice];
            if (expected) XCTAssertEqualObjects(parsed(g_body), expected); else XCTAssertNil(g_body);
            XCTAssertEqual(status == 403, expected == nil);
        }
    works = NO;
    held = NO;
    XCTAssertNil(said, @"a fault has no sentence of its own");
    // A protection that says on and doesn't run: a text goes out, files ask once for the upload and their message.
    lost = YES;
    NSURL *messages = send.URL, *uploads = [NSURL URLWithString:@"https://discord.com/api/v9/channels/123/attachments"];
    void (^put)(NSURL *, id) = ^(NSURL *url, id what) { body = json(what); send.URL = url; send.HTTPBody = body; g_body = nil; [questions removeAllObjects]; };
    __block int over = 0;
    void (^sent)(void) = ^{ over = 0; [start(1, ^{ over++; }) resume]; };
    id file = @{@"files": @[@{@"filename": @"a.png"}]}, withFile = @{@"content": @"hi", @"attachments": @[@{@"id": @"0", @"filename": @"a.png", @"uploaded_filename": @"place-1/a.png"}]},
        other = @{@"content": @"hi", @"attachments": @[@{@"id": @"0", @"filename": @"a.png", @"uploaded_filename": @"place-2/a.png"}]};
    NSData *(^places)(NSString *) = ^NSData *(NSString *place) { return json(@{@"attachments": @[@{@"id": @0, @"upload_url": @"https://x", @"upload_filename": place}]}); };
    put(messages, @{@"content": @"hi"});
    sent();
    wait(^BOOL { return over == 1; });
    XCTAssertEqualObjects(parsed(g_body), @{@"content": @"HI in 123"});
    XCTAssertEqual(asked(), 0);
    for (id what in @[file, withFile]) {   // not let through: neither goes
        put(what == file ? uploads : messages, what);
        sent();
        wait(^BOOL { return asked() == 1; });
        XCTAssertEqualObjects(said, @"names");
        XCTAssertTrue(needed);
        questions[0](CinderChoiceNot);
        wait(^BOOL { return over == 1; });
        XCTAssertNil(g_body);
    }
    put(uploads, file);
    g_answer = places(@"place-1/a.png");
    sent();
    wait(^BOOL { return asked() == 1; });
    questions[0](CinderChoiceAnyway);
    wait(^BOOL { return over == 1; });
    XCTAssertEqualObjects(g_body, body, @"the upload as it was");
    // Cancelled, so its message never comes with it. The next file is asked about, also one of the same name.
    put(messages, @{@"content": @"hi"});
    sent();
    wait(^BOOL { return over == 1; });
    for (NSString *name in @[@"b.png", @"a.png"]) {
        put(uploads, @{@"files": @[@{@"filename": name}]});
        sent();
        wait(^BOOL { return asked() == 1; });
        questions[0](CinderChoiceNot);
        wait(^BOOL { return over == 1; });
        XCTAssertNil(g_body, @"%@", name);
    }
    g_answer = nil;
    put(messages, withFile);
    sent();
    wait(^BOOL { return over == 1; });
    XCTAssertEqual(asked(), 0, @"the same message isn't asked about twice");
    XCTAssertEqualObjects(g_body, body, @"and goes as it was written");
    put(messages, @{@"content": @"hi", @"attachments": @[withFile[@"attachments"][0], other[@"attachments"][0]]});
    sent();
    wait(^BOOL { return asked() == 1; });   // one file of it wasn't let through
    questions[0](CinderChoiceNot);
    wait(^BOOL { return over == 1; });
    XCTAssertNil(g_body);
    put(messages, other);
    sent();
    wait(^BOOL { return asked() == 1; });   // the next one is
    questions[0](CinderChoiceAnyway);
    wait(^BOOL { return over == 1; });
    XCTAssertEqualObjects(g_body, body);
    // TextReplace has changed the text in the box when it was sent. "Send anyway" sends what was typed.
    CinderChange *change = CinderMarkChanged(@"/brb you", @"be right back you", @[@"be right back"]);
    change.removed = @[@"/brb"];
    put(messages, @{@"content": @"be right back you", @"attachments": other[@"attachments"]});
    sent();
    wait(^BOOL { return asked() == 1; });
    questions[0](CinderChoiceAnyway);
    wait(^BOOL { return over == 1; });
    XCTAssertEqualObjects(parsed(g_body), (@{@"content": @"/brb you", @"attachments": other[@"attachments"]}));
    // The three files of a message come at the same moment, and Discord makes a request again when the user takes long.
    // All of that is one question.
    NSMutableArray<NSNumber *> *statuses = [NSMutableArray new];
    void (^more)(id) = ^(id what) {
        send.HTTPBody = json(what);
        [[session dataTaskWithRequest:send completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) { @synchronized (statuses) { [statuses addObject:@(((NSHTTPURLResponse *)r).statusCode)]; } }] resume];
    };
    int (^count)(NSInteger) = ^int(NSInteger code) { @synchronized (statuses) { return (int)[statuses indexesOfObjectsPassingTest:^BOOL(NSNumber *n, NSUInteger i, BOOL *stop) { return n.integerValue == code; }].count; } };
    put(uploads, file);
    for (NSString *name in @[@"1.png", @"2.png", @"3.png"]) more(@{@"files": @[@{@"filename": name}]});
    wait(^BOOL { return asked() == 1; });
    more(@{@"files": @[@{@"filename": @"2.png"}]});   // again
    wait(^BOOL { return count(403) == 1; });   // nobody listens to the first one any more
    XCTAssertNil(g_body);
    questions[0](CinderChoiceAnyway);
    wait(^BOOL { return count(200) == 3; });
    XCTAssertEqual(asked(), 1);
    XCTAssertEqual(count(403), 1);
    // The answer comes when Discord has given up: nothing goes out by itself, and the same goes once when it is made again.
    static int late;
    rules.late = ^{ late++; };
    NSTimeInterval listens = CinderListens;
    CinderListens = 0;
    [statuses removeAllObjects];
    put(uploads, file);
    more(@{@"files": @[@{@"filename": @"late.png"}]});
    wait(^BOOL { return asked() == 1; });
    questions[0](CinderChoiceAnyway);
    wait(^BOOL { return count(403) == 1; });
    wait(^BOOL { return late == 1; });
    XCTAssertNil(g_body);
    CinderListens = listens;
    more(@{@"files": @[@{@"filename": @"late.png"}]});
    wait(^BOOL { return count(200) == 1; });
    XCTAssertEqual(asked(), 1, @"no other question");
    more(@{@"files": @[@{@"filename": @"late.png"}]});
    wait(^BOOL { return asked() == 2; });
    questions[1](CinderChoiceNot);
    wait(^BOOL { return count(403) == 2; });
    put(messages, other);
    sent();
    wait(^BOOL { return asked() == 1; });   // once was once
    lost = NO;   // the plugin runs again, or the user has switched it off
    questions[0](CinderChoiceAgain);
    wait(^BOOL { return over == 1; });
    XCTAssertEqualObjects(parsed(g_body)[@"content"], @"HI in 123");
    send.URL = messages;
    // What Discord loads of a chat comes to us as well, after Discord has it.
    void (^ask)(NSString *, NSString *) = ^(NSString *method, NSString *url) {
        XCTestExpectation *done = [self expectationWithDescription:@"answered"];
        [[session dataTaskWithRequest:request(method, url) completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            XCTAssertEqualObjects(data, g_answer);
            [done fulfill];
        }] resume];
        [self waitForExpectations:@[done] timeout:10];
    };
    g_answer = json(@[@{@"id": @"1"}]);
    ask(@"GET", [kSend stringByAppendingString:@"?limit=50"]);
    ask(@"GET", @"https://discord.com/api/v9/channels/123/messages/456/reactions/x");
    ask(@"GET", @"https://discord.com/api/v9/users/@me");
    mine = NO;
    ask(@"GET", kSend);
    mine = YES;
    XCTAssertEqual(left, 0);
    ask(@"POST", @"https://discord.com/api/v9/auth/logout");
    XCTAssertEqual(left, 1);
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:2];
    while (end.timeIntervalSinceNow > 0 && !history.count) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    @synchronized (history) { XCTAssertEqualObjects(history, @[g_answer]); }
    g_answer = nil;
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
    UIView *other;
    UIScrollView *unsafe = [self settingsIn:window page:&other];
    NSUInteger views = unsafe.subviews.count;
    XCTAssertNil(CinderPlaceSettingsRow(unsafe, open, ^{ return NO; }), @"left out when the crash note can't be written");
    XCTAssertEqual(unsafe.subviews.count, views);
    [unsafe removeFromSuperview];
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

- (void)testOneRowWithPagesInsidePages {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *page;
    UIScrollView *inner = [self settingsIn:window page:&page];
    UIScrollView *outer = [[UIScrollView alloc] initWithFrame:window.bounds];
    outer.contentSize = CGSizeMake(780, 844);
    [window addSubview:outer];
    [outer addSubview:inner];
    BOOL (^yes)(void) = ^{ return YES; };
    XCTAssertNil(CinderPlaceSettingsRow(outer, ^{}, yes));
    XCTAssertEqual(CinderPlaceSettingsRow(inner, ^{}, yes).superview, inner);
}

- (void)testLooksThreeTimesThenOnlyWhenThePageChanges {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIScrollView *scroll = [[UIScrollView alloc] initWithFrame:window.bounds];
    CountedView *view = [[CountedView alloc] initWithFrame:CGRectMake(0, 0, 390, 50)];
    [scroll addSubview:view];
    scroll.contentSize = CGSizeMake(390, 2000);
    [window addSubview:scroll];
    BOOL (^yes)(void) = ^{ return YES; };
    for (int i = 0; i < 200; i++) CinderPlaceSettingsRow(scroll, ^{}, yes);
    XCTAssertEqual(view.asked, 1, @"not for every step of a scroll");
    for (int i = 0; i < 4; i++) {
        [NSThread sleepForTimeInterval:0.55];
        CinderPlaceSettingsRow(scroll, ^{}, yes);
    }
    XCTAssertEqual(view.asked, 3);
    scroll.contentSize = CGSizeMake(390, 2100);
    CinderPlaceSettingsRow(scroll, ^{}, yes);
    XCTAssertEqual(view.asked, 4);
}

- (void)testStopsWhenThePageKeepsUndoingTheInset {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *page;
    StubbornScroll *scroll = [[StubbornScroll alloc] initWithFrame:CGRectMake(0, 0, 390, 700)];
    UIScrollView *model = [self settingsIn:window page:&page];
    [scroll addSubview:page];
    scroll.contentSize = model.contentSize;
    [model removeFromSuperview];
    [window addSubview:scroll];
    for (int i = 0; i < 50; i++) {
        [scroll setNeedsLayout];
        [scroll layoutIfNeeded];
    }
    XCTAssertLessThan(scroll.changes, 15, @"changed the inset %d times", scroll.changes);
    XCTAssertEqual(scroll.contentInset.bottom, 0);
    for (UIView *view in scroll.subviews) XCTAssertNotEqualObjects(view.accessibilityIdentifier, @"cinder.settings");
    int before = scroll.changes;
    [scroll setNeedsLayout];
    [scroll layoutIfNeeded];
    XCTAssertEqual(scroll.changes, before);
}

- (void)testVoiceOverLists {
    UIWindow *window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *page;
    UIScrollView *scroll = [self settingsIn:window page:&page];
    UIControl *row = CinderPlaceSettingsRow(scroll, ^{}, ^{ return YES; });
    UIView *first = page.subviews[0].subviews[0], *last = page.subviews[1].subviews[0], *bar = [UIView new];
    [window addSubview:bar];
    XCTAssertNil(CinderWithSettingsRow(window, nil));
    XCTAssertEqualObjects(CinderWithSettingsRow(window, @[first, last, bar]), (@[first, last, row, bar]));
    UIAccessibilityElement *text = [[UIAccessibilityElement alloc] initWithAccessibilityContainer:last];
    XCTAssertEqualObjects(CinderWithSettingsRow(window, @[first, text, bar]), (@[first, text, row, bar]));
    XCTAssertEqualObjects(CinderWithSettingsRow(scroll, @[page]), (@[page, row]));
    XCTAssertEqualObjects(CinderWithSettingsRow(window, @[scroll, bar]), (@[scroll, bar]), @"found inside the scroll view");
    XCTAssertEqualObjects(CinderWithSettingsRow(window, @[last, row]), (@[last, row]));
    XCTAssertEqualObjects(CinderWithSettingsRow(window, @[bar]), @[bar], @"covered, like the settings");
    XCTAssertEqualObjects(CinderWithSettingsRow(page, @[first]), @[first], @"not in this view");
}

- (void)testRecovery {
    NSURL *file = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[NSString stringWithFormat:@"%@/note.plist", NSUUID.UUID.UUIDString]];
    CinderRecovery *(^launch)(NSString *) = ^(NSString *build) { return [[CinderRecovery alloc] initWithFile:file build:build]; };
    BOOL (^start)(CinderRecovery *) = ^BOOL(CinderRecovery *app) { return [app begin] && [app arm]; };
    CinderRecovery *app = launch(@"1");
    XCTAssertTrue(start(app));
    [app settle];
    XCTAssertTrue(start(launch(@"1")), @"a good start stays on");
    // It dies here: never settled. Each crash right after it is back doubles the launches without it.
    for (NSNumber *skipped in @[@1, @2, @4, @8, @8]) {
        for (int i = 0; i < skipped.intValue; i++) {
            app = launch(@"1");
            XCTAssertFalse([app begin], @"%@: %d", skipped, i);
            XCTAssertEqual(app.skipsLeft, skipped.intValue - 1 - i);
        }
        XCTAssertTrue(start(launch(@"1")));
    }
    XCTAssertTrue(start(launch(@"2")), @"a new build starts over");

    // Now and then a crash, with a good launch in between, costs one launch each time.
    for (int crash = 0; crash < 6; crash++) {
        XCTAssertFalse([launch(@"2") begin], @"crash %d", crash);
        app = launch(@"2");
        XCTAssertTrue(start(app), @"crash %d", crash);
        [app settle];
        XCTAssertTrue(start(launch(@"2")));
    }
    XCTAssertFalse([launch(@"2") begin]);

    // The start goes well each time, but the risky part after it doesn't.
    for (NSNumber *skipped in @[@2, @4]) {
        app = launch(@"2");
        XCTAssertTrue(start(app));
        [app settle];
        XCTAssertTrue([app arm]);
        for (int i = 0; i < skipped.intValue; i++) XCTAssertFalse([launch(@"2") begin], @"%@: %d", skipped, i);
    }
    app = launch(@"2");
    XCTAssertTrue(start(app));
    [app worked];
    XCTAssertTrue(start(launch(@"2")));
    XCTAssertFalse([launch(@"2") begin]);
    XCTAssertTrue([launch(@"2") begin], @"counts as the first crash again");

    NSURL *blocked = [NSURL fileURLWithPath:@"/dev/null/note.plist"];
    XCTAssertFalse([[[CinderRecovery alloc] initWithFile:blocked build:@"1"] begin], @"no note, no risk");
}

@end
