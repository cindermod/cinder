// Phoenix's Swift host opens the gateway with URLSession and unpacks it itself. The hooks are on
// URLSession: one sees the connection being made, one gives us a copy of each message Discord receives.
// Nothing Discord sends is looked at.
#import "Gateway.h"
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import "GatewayFilter.h"
#import "GatewayStream.h"
#import "PhoenixMessages.h"

// READY of an account in 100 servers is about 12 MB unpacked.
static const size_t kLargestPacked = 32 << 20, kLargestMessage = 64 << 20;
static const size_t kMostWaiting = 64 << 20;  // received, not read yet
static const size_t kMostHeld = 48 << 20;     // read, before anyone listens
static const size_t kKeptBuffer = 1 << 20;
static const int64_t kSafeSeconds = 10;

@interface CinderGatewayConnection : NSObject {
@public
    CinderGatewayStream *stream;  // NULL: not packed
    BOOL over;
}
@end
@implementation CinderGatewayConnection
- (void)dealloc { CinderGatewayStreamFree(stream); }
@end

@implementation CinderGatewayReader {
    dispatch_queue_t _queue;  // everything below is used there, except _waiting, _stopped and _armed
    CinderRecovery *_notes;
    BOOL _armed, _proven;
    NSString *_state;
    void (^_event)(NSString *, NSString *);
    void (^_onState)(NSString *);
    NSSet<NSString *> *_wanted;  // nil: all
    NSMutableArray<NSArray<NSString *> *> *_held;
    size_t _heldBytes, _waiting;
    BOOL _stopped;
    NSData *_mine;
    NSMutableDictionary<NSData *, NSData *> *_others;  // a session -> "other-device-<n>"
    CinderBuffer _unpacked, _filtered;
}

static BOOL isMessage(NSString *type) {
    return [@[@"READY", @"MESSAGE_CREATE", @"MESSAGE_UPDATE", @"MESSAGE_DELETE", @"MESSAGE_DELETE_BULK"] containsObject:type];
}

static bool isWanted(void *context, int event) {
    CinderGatewayReader *reader = (__bridge CinderGatewayReader *)context;
    return !reader->_wanted || (reader.onMessage && isMessage(@(CinderGatewayEventName(event)))) || [reader->_wanted containsObject:@(CinderGatewayEventName(event))];
}

static void isReady(void *context, const char *id, size_t length) {
    ((__bridge CinderGatewayReader *)context)->_mine = id ? [NSData dataWithBytes:id length:length] : nil;
}

// The same names as gateway.mjs gives. Never made from the id.
static const char *sessionName(void *context, const char *id, size_t length) {
    CinderGatewayReader *reader = (__bridge CinderGatewayReader *)context;
    if (length == 3 && !memcmp(id, "all", 3)) return "all";
    NSData *session = [NSData dataWithBytes:id length:length];
    if ([session isEqual:reader->_mine]) return "this-device";
    NSData *name = reader->_others[session];
    if (!name) {
        const char *text = [NSString stringWithFormat:@"other-device-%lu", (unsigned long)reader->_others.count + 1].UTF8String;
        name = [NSData dataWithBytes:text length:strlen(text) + 1];
        reader->_others[session] = name;
    }
    return name.bytes;
}

- (instancetype)initWithNotes:(CinderRecovery *)notes {
    if ((self = [super init])) {
        _queue = dispatch_queue_create("dev.inimi.cinder.gateway", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
        _notes = notes;
        _state = @"waiting";
        _held = [NSMutableArray new];
        _others = [NSMutableDictionary new];
    }
    return self;
}

- (void)dealloc {
    free(_unpacked.data);
    free(_filtered.data);
}

- (void)start:(void (^)(NSString *, NSString *))event state:(void (^)(NSString *))state {
    dispatch_async(_queue, ^{
        self->_event = event;
        self->_onState = state;
        state(self->_state);
        for (NSArray *held in self->_held) [self pass:held[0] frame:held[1]];
        [self->_held removeAllObjects];
        self->_heldBytes = 0;
    });
}

- (void)want:(NSArray<NSString *> *)types {
    NSSet *wanted = [NSSet setWithArray:types];
    dispatch_async(_queue, ^{ self->_wanted = wanted; });
}

- (void)pass:(NSString *)type frame:(NSString *)frame {
    if (!_wanted || [_wanted containsObject:type]) _event(type, frame);
}

- (void)setState:(NSString *)state {
    if ([_state isEqual:state]) return;
    _state = state;
    if (_onState) _onState(state);
}

// On the queue. Discord goes on as if we had never been there.
- (void)stop:(NSString *)why {
    @synchronized (self) {
        if (_stopped) return;
        _stopped = YES;
    }
    [_held removeAllObjects];
    [_others removeAllObjects];
    _mine = nil;
    _heldBytes = 0;
    free(_unpacked.data);
    free(_filtered.data);
    _unpacked = _filtered = (CinderBuffer){0};
    [self settle];
    [self setState:[@"stopped-" stringByAppendingString:why]];
}

- (BOOL)isStopped {
    @synchronized (self) { return _stopped; }
}

// Also when the user leaves the app, or it ends by itself: not a crash of ours.
- (void)settle {
    @synchronized (self) {
        if (_armed) [_notes settle];
        _armed = NO;
    }
}

// If the note can't be written, a crash couldn't be noticed either.
- (BOOL)arm {
    @synchronized (self) { return _armed || !_notes || (_armed = [_notes arm]); }
}

- (id)connect:(NSURL *)url {
    if (self.isStopped) return nil;
    NSString *encoding, *compress;
    for (NSURLQueryItem *item in [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].queryItems) {
        if ([item.name isEqual:@"encoding"]) encoding = item.value;
        if ([item.name isEqual:@"compress"]) compress = item.value;
    }
    CinderGatewayConnection *connection = [CinderGatewayConnection new];
    if ([compress isEqual:@"zstd-stream"]) connection->stream = CinderGatewayStreamNew(kLargestMessage);
    if ((encoding && ![encoding isEqual:@"json"]) || (compress && !connection->stream)) {
        dispatch_async(_queue, ^{ [self stop:@"format"]; });
        return nil;
    }
    return connection;
}

- (void)message:(NSURLSessionWebSocketMessage *)message on:(CinderGatewayConnection *)connection {
    NSData *data = message.type == NSURLSessionWebSocketMessageTypeData ? message.data : [message.string dataUsingEncoding:NSUTF8StringEncoding];
    BOOL packed = message.type == NSURLSessionWebSocketMessageTypeData;
    if (!data) return;
    @synchronized (self) {
        if (_stopped) return;
        _waiting += data.length;
        if (data.length > kLargestPacked || _waiting > kMostWaiting) {
            _waiting -= data.length;
            dispatch_async(_queue, ^{ [self stop:@"behind"]; });
            return;
        }
    }
    dispatch_async(_queue, ^{
        @autoreleasepool {
            if (!connection->over && !self.isStopped) [self read:data packed:packed on:connection];
        }
        @synchronized (self) { self->_waiting -= data.length; }
    });
}

- (void)closed:(CinderGatewayConnection *)connection {
    dispatch_async(_queue, ^{
        connection->over = YES;
        [self settle];
    });
}

- (void)read:(NSData *)data packed:(BOOL)packed on:(CinderGatewayConnection *)connection {
    if (!_proven && ![self arm]) return [self stop:@"no-notes"];
    const char *text = data.bytes;
    size_t length = data.length;
    if (packed && connection->stream) {
        BOOL first = !CinderGatewayStreamWindow(connection->stream);
        BOOL good = CinderGatewayStreamRead(connection->stream, data.bytes, data.length, &_unpacked);
        if (first && self.onSize) self.onSize([NSString stringWithFormat:@"window-%d", CinderGatewayStreamWindow(connection->stream)]);
        if (!good) return [self stop:@"broken"];
        text = _unpacked.data;
        length = _unpacked.length;
    }
    CinderGatewayAsk ask = {(__bridge void *)self, isWanted, isReady, sessionName};
    int event;
    CinderGatewayResult result = CinderFilterGateway(text, length, &ask, &_filtered, &event);
    if (result == CinderGatewayBroken) return [self stop:@"broken"];
    NSString *type = event < 0 ? nil : @(CinderGatewayEventName(event));
    if (result == CinderGatewayPassed) {
        NSMutableData *frame = [NSMutableData dataWithCapacity:_filtered.length + 6];
        [frame appendBytes:"{\"d\":" length:5];
        [frame appendBytes:_filtered.data length:_filtered.length];
        [frame appendBytes:"}" length:1];
        NSString *string = [[NSString alloc] initWithData:frame encoding:NSUTF8StringEncoding];
        if (!string) return [self stop:@"broken"];
        if (isMessage(type) && self.onMessage) self.onMessage(type, string);
        if (_event) [self pass:type frame:string];
        else if ((_heldBytes += frame.length) > kMostHeld) return [self stop:@"behind"];
        else [_held addObject:@[type, string]];
    }
    // One READY must not keep its size for the rest of the day.
    for (CinderBuffer *b = &_unpacked; b; b = b == &_unpacked ? &_filtered : NULL)
        if (b->capacity > kKeptBuffer) { free(b->data); *b = (CinderBuffer){0}; }
    if ([type isEqual:@"READY"]) [self ready:length];
    else if (event == CinderGatewayResumed && !_proven) {
        [self settle];
        [self setState:@"resumed"];
    }
}

- (void)ready:(size_t)size {
    [self setState:@"reading"];
    if (_proven) return;
    _proven = YES;
    if (self.onSize) self.onSize([NSString stringWithFormat:@"ready-%zumb", (size + (1 << 20) - 1) >> 20]);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kSafeSeconds * NSEC_PER_SEC), _queue, ^{
        @synchronized (self) {
            if (self->_armed) [self->_notes worked];
            self->_armed = NO;
        }
    });
}

@end

BOOL CinderIsGateway(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"wss"] && [host hasPrefix:@"gateway"] && [host hasSuffix:@".discord.gg"];
}

static BOOL has(Class cls, SEL selector) {
    unsigned count = 0;
    Method *methods = class_copyMethodList(cls, &count);
    BOOL found = NO;
    for (unsigned i = 0; i < count; i++) found |= method_getName(methods[i]) == selector;
    free(methods);
    return found;
}

BOOL CinderHookGateway(BOOL (^ours)(const void *), BOOL (^gateway)(NSURL *), CinderGatewayReader *reader) {
    static char key;
    SEL open = @selector(webSocketTaskWithRequest:), receive = @selector(receiveMessageWithCompletionHandler:);
    NSURLSession *session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    NSURLSessionWebSocketTask *task = [session webSocketTaskWithURL:[NSURL URLWithString:@"wss://localhost"]];
    Class tasks = object_getClass(task);
    [task cancel];
    // URLSession and its tasks are class clusters. Hook the classes that have their own version.
    while (tasks && !has(tasks, receive)) tasks = class_getSuperclass(tasks);
    NSMutableOrderedSet<Class> *sessions = [NSMutableOrderedSet new];
    for (NSURLSession *one in @[session, NSURLSession.sharedSession])
        for (Class cls = object_getClass(one); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) if (has(cls, open)) [sessions addObject:cls];
    [session invalidateAndCancel];
    if (!tasks || !sessions.count) return NO;

    CinderReplaceMethod(tasks, receive, ^id(IMP original) {
        return ^(NSURLSessionWebSocketTask *task, void (^done)(NSURLSessionWebSocketMessage *, NSError *)) {
            id connection = done ? objc_getAssociatedObject(task, &key) : nil;
            if (!connection) return ((void (*)(id, SEL, id))original)(task, receive, done);
            ((void (*)(id, SEL, id))original)(task, receive, ^(NSURLSessionWebSocketMessage *message, NSError *error) {
                // Ours is queued first, only to keep the order: Discord may ask for the next one in `done`.
                @try {
                    if (message) [reader message:message on:connection];
                    else [reader closed:connection];
                } @catch (NSException *) {}
                done(message, error);
            });
        };
    });
    for (Class cls in sessions)
        CinderReplaceMethod(cls, open, ^id(IMP original) {
            return ^id(id session, NSURLRequest *request) {
                const void *caller = __builtin_return_address(0);
                id task = ((id (*)(id, SEL, id))original)(session, open, request);
                @try {
                    if (task && !objc_getAssociatedObject(task, &key) && gateway(request.URL) && ours(caller))
                        objc_setAssociatedObject(task, &key, [reader connect:request.URL], OBJC_ASSOCIATION_RETAIN);
                } @catch (NSException *) {}
                return task;
            };
        });
    return YES;
}

CinderGatewayReader *CinderReadGateway(BOOL *skipped) {
    static CinderGatewayReader *reader;
    static BOOL left;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        CinderRecovery *notes = [CinderRecovery notesFor:@"phoenix-gateway"];
        left = ![notes begin] || ![notes arm];
        if (left) return;
        CinderGatewayReader *made = [[CinderGatewayReader alloc] initWithNotes:notes];
        if (CinderHookGateway(^BOOL(const void *caller) { return CinderIsPhoenix(caller); }, ^BOOL(NSURL *url) { return CinderIsGateway(url); }, made)) reader = made;
        [notes settle];
        if (!reader) return;
        atexit_b(^{ [made settle]; });
        for (NSNotificationName name in @[UIApplicationDidEnterBackgroundNotification, UIApplicationWillTerminateNotification])
            [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) { [made settle]; }];
    });
    if (skipped) *skipped = left;
    return reader;
}
