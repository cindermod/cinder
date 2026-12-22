#import "PhoenixSeen.h"
#import "GatewayFilter.h"

static const NSTimeInterval kAskAgain = 5;

@interface CinderSeenMessage : NSObject
@property(nonatomic) NSDictionary *value;
@property(nonatomic) NSUInteger size;
@end
@implementation CinderSeenMessage
@end

@implementation CinderSeen {
    NSUInteger _chats, _most, _limit, _bytes;
    NSMutableDictionary<NSString *, CinderSeenMessage *> *_messages;
    NSMutableDictionary<NSString *, NSMutableOrderedSet<NSString *> *> *_inChat;  // the last one is the newest
    NSMutableOrderedSet<NSString *> *_order;  // of chats
    NSTimeInterval _asked;
    BOOL _off;
    NSString *_user;  // whose messages these are
}

+ (CinderSeen *)shared {
    static CinderSeen *seen;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ seen = [[CinderSeen alloc] initWithChats:5 messages:200 bytes:4 << 20]; });
    return seen;
}

- (instancetype)initWithChats:(NSUInteger)chats messages:(NSUInteger)messages bytes:(NSUInteger)bytes {
    if ((self = [super init])) {
        _chats = chats;
        _most = messages;
        _limit = bytes;
        [self clear];
    }
    return self;
}

- (void)clear {
    @synchronized (self) {
        _user = nil;
        _messages = [NSMutableDictionary new];
        _inChat = [NSMutableDictionary new];
        _order = [NSMutableOrderedSet new];
        _bytes = 0;
    }
}

- (BOOL)isOff {
    BOOL (^needed)(void) = self.needed;
    if (!needed) return NO;
    @synchronized (self) {
        NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
        if (_asked && now < _asked + kAskAgain) return _off;
        _asked = now;
    }
    BOOL off = !needed();
    @synchronized (self) { _off = off; }
    if (off) [self clear];
    return off;
}

- (void)drop:(NSString *)id {
    CinderSeenMessage *message = _messages[id];
    if (!message) return;
    NSString *chat = message.value[@"channel_id"];
    _bytes -= message.size;
    [_messages removeObjectForKey:id];
    [_inChat[chat] removeObject:id];
    if (_inChat[chat].count) return;
    [_inChat removeObjectForKey:chat];
    [_order removeObject:chat];
}

- (void)keep:(NSDictionary *)value {
    if (![value isKindOfClass:NSDictionary.class]) return;
    NSString *id = value[@"id"], *chat = value[@"channel_id"];
    if (![id isKindOfClass:NSString.class] || ![chat isKindOfClass:NSString.class]) return;
    [self drop:id];
    CinderSeenMessage *message = [CinderSeenMessage new];
    message.value = value;
    message.size = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil].length;
    _bytes += message.size;
    _messages[id] = message;
    [_inChat[chat] = _inChat[chat] ?: [NSMutableOrderedSet new] addObject:id];
    [_order removeObject:chat];
    [_order addObject:chat];
    if (_inChat[chat].count > _most) [self drop:_inChat[chat].firstObject];
    while (_order.count > _chats || (_bytes > _limit && _messages.count)) [self drop:_inChat[_order.firstObject].firstObject];
}

- (void)add:(NSData *)json {
    if (self.isOff) return;
    CinderBuffer out = {0};
    BOOL good = CinderFilterMessages(json.bytes, json.length, &out) == CinderGatewayPassed;
    id value = good ? [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytesNoCopy:out.data length:out.length freeWhenDone:NO] options:0 error:nil] : nil;
    free(out.data);
    @synchronized (self) {
        // Discord answers with the newest first.
        for (NSDictionary *message in [([value isKindOfClass:NSArray.class] ? value : value ? @[value] : @[]) reverseObjectEnumerator]) [self keep:message];
    }
}

- (void)event:(NSString *)type frame:(NSString *)frame {
    BOOL ready = [type isEqual:@"READY"];
    if (self.isOff && !ready) return;
    id whole = [NSJSONSerialization JSONObjectWithData:[frame dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    NSDictionary *message = [whole isKindOfClass:NSDictionary.class] ? whole[@"d"] : nil;
    if (![message isKindOfClass:NSDictionary.class]) message = nil;
    if (ready) {
        // Phoenix loads the open chat before its READY, so only another account's empties this.
        NSDictionary *user = [message[@"user"] isKindOfClass:NSDictionary.class] ? message[@"user"] : nil;
        NSString *now = [user[@"id"] isKindOfClass:NSString.class] ? user[@"id"] : nil;
        @synchronized (self) {
            if (!now || (_user && ![_user isEqual:now])) [self clear];
            _user = now;
        }
        return;
    }
    if (!message) return;
    NSString *id = message[@"id"];
    @synchronized (self) {
        if ([type isEqual:@"MESSAGE_DELETE_BULK"] && [message[@"ids"] isKindOfClass:NSArray.class]) for (NSString *one in message[@"ids"]) [self drop:one];
        if (![id isKindOfClass:NSString.class]) return;
        if ([type isEqual:@"MESSAGE_CREATE"]) [self keep:message];
        if ([type isEqual:@"MESSAGE_DELETE"]) [self drop:id];
        CinderSeenMessage *known = _messages[id];
        if (![type isEqual:@"MESSAGE_UPDATE"] || !known) return;
        NSMutableDictionary *changed = [known.value mutableCopy];
        [changed addEntriesFromDictionary:message];
        changed[@"channel_id"] = known.value[@"channel_id"];
        NSUInteger size = [NSJSONSerialization dataWithJSONObject:changed options:0 error:nil].length;
        _bytes += size - known.size;
        known.size = size;
        known.value = changed;  // where it was: an edit doesn't make it newer
    }
}

- (NSDictionary *)message:(NSString *)id {
    @synchronized (self) { return _messages[id].value; }
}

@end
