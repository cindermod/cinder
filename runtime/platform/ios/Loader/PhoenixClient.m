#import "PhoenixClient.h"
#import <CinderRuntime/CinderRuntime-Swift.h>

static NSString *const kMessages = @"message.send";
static const int64_t kPatience = 5;

@interface CinderPhoenixClient ()
@property(atomic) NSInteger session;
@property(nonatomic, strong) NSDictionary<NSString *, id<CinderFeature>> *features;  // set once, before it connects
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, void (^)(id)> *waiting;
- (void)state:(NSString *)feature is:(NSString *)state;
- (void)later:(NSNumber *)pending feature:(NSString *)feature done:(void (^)(id))done;
@end

/// What one feature gets (CinderFeatureHost).
@interface CinderPhoenixLink : NSObject <CinderFeatureHost>
@property(nonatomic, copy) NSString *feature;
@property(nonatomic, weak) CinderPhoenixClient *client;
@end

static NSString *text(id value) {
    NSData *data = [NSJSONSerialization isValidJSONObject:value] ? [NSJSONSerialization dataWithJSONObject:value options:0 error:nil] : nil;
    return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
}
static id value(NSString *text) {
    return text ? [NSJSONSerialization JSONObjectWithData:[text dataUsingEncoding:NSUTF8StringEncoding] options:NSJSONReadingFragmentsAllowed error:nil] : nil;
}

@implementation CinderPhoenixLink
- (void)ready { [self.client state:self.feature is:@"yes"]; }
- (void)missing { [self.client state:self.feature is:@"missing"]; }
- (id)call:(NSString *)name args:(NSArray *)args {
    NSString *list = text(args);
    return list ? value([CinderHost.shared ask:self.client.session feature:self.feature name:name args:list]) : nil;
}
- (void)post:(NSString *)name args:(NSArray *)args {
    NSString *list = text(args);
    if (list) [CinderHost.shared tell:self.client.session feature:self.feature name:name args:list];
}
- (void)later:(NSNumber *)pending done:(void (^)(id))done { [self.client later:pending feature:self.feature done:done]; }
- (void)report:(NSString *)word { if (CinderHost.shared.onReport) CinderHost.shared.onReport(word); }
@end

@implementation CinderPhoenixClient

+ (CinderPhoenixClient *)shared {
    static CinderPhoenixClient *client;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        client = [CinderPhoenixClient new];
        client.waiting = [NSMutableDictionary new];
    });
    return client;
}

- (void)startWithFeatures:(BOOL)wanted {
    if (self.session) return;
    NSMutableDictionary *features = [NSMutableDictionary new];
    NSArray *off = CinderHost.shared.featuresOff;
    if (wanted) for (NSString *feature in CinderHost.featureIds) {
        if ([off containsObject:feature]) continue;
        Class cls = NSClassFromString([@"CinderPhoenix_" stringByAppendingString:[feature stringByReplacingOccurrencesOfString:@"." withString:@"_"]]);
        if (![cls conformsToProtocol:@protocol(CinderFeature)]) continue;
        CinderPhoenixLink *link = [CinderPhoenixLink new];
        link.feature = feature;
        link.client = self;
        features[feature] = link;
    }
    NSArray *names = [features.allKeys arrayByAddingObject:kMessages];
    __weak CinderPhoenixClient *weak = self;
    self.session = [CinderHost.shared connect:@"phoenix" features:names receive:^(NSString *feature, NSString *name, NSString *args) {
        [weak receive:feature name:name args:value(args)];
    }];
    // Made only now: one may call ready right away, and that needs the session.
    NSMutableDictionary *made = [NSMutableDictionary new];
    for (NSString *feature in features) {
        Class cls = NSClassFromString([@"CinderPhoenix_" stringByAppendingString:[feature stringByReplacingOccurrencesOfString:@"." withString:@"_"]]);
        [CinderHost.shared note:0 feature:feature phoenix:YES];
        @try {
            made[feature] = [(id<CinderFeature>)[cls alloc] initWithHost:features[feature]];
        } @catch (NSException *) { [self state:feature is:@"missing"]; }
        [CinderHost.shared note:0 feature:@"" phoenix:YES];
    }
    @synchronized (self) { self.features = made; }
    // There is no class for this one: READY has no roles in Phoenix, and its cache can't be read. A plugin
    // that needs them stays off, and the user's choice is kept for the other client.
    [CinderHost.shared explain:@"gateway.servers" why:@"In servers this needs your roles and permissions, which Discord's new app (Phoenix) doesn't give Cinder yet."];
    [CinderHost.shared prepare];
}

- (void)later:(NSNumber *)pending feature:(NSString *)feature done:(void (^)(id))done {
    NSMutableDictionary *waiting = self.waiting;
    @synchronized (waiting) { waiting[pending] = done; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kPatience * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        void (^late)(id);
        @synchronized (waiting) {
            late = waiting[pending];
            if (late != done) return;  // answered, or the number is somebody else's by now
            [waiting removeObjectForKey:pending];
        }
        [CinderHost.shared tell:self.session feature:feature name:@"gaveUp" args:text(@[pending])];
        late(nil);
    });
}

// On Cinder's thread.
- (void)receive:(NSString *)feature name:(NSString *)name args:(NSArray *)args {
    if (![args isKindOfClass:NSArray.class]) return;
    if ([name isEqualToString:@"answer"] && args.count == 2) {
        void (^done)(id);
        @synchronized (self.waiting) {
            done = self.waiting[args[0]];
            [self.waiting removeObjectForKey:args[0]];
        }
        if (done) done(args[1]);
        return;
    }
    id<CinderFeature> target;
    @synchronized (self) { target = self.features[feature]; }
    [CinderHost.shared note:CinderHost.shared.pluginNow feature:feature phoenix:YES];
    @try { [target receive:name args:args]; } @catch (NSException *) { if (CinderHost.shared.onReport) CinderHost.shared.onReport(@"receive-failed"); }
    [CinderHost.shared note:0 feature:@"" phoenix:YES];
}

- (void)state:(NSString *)feature is:(NSString *)state {
    [CinderHost.shared state:self.session feature:feature is:state];
    NSString *word = [NSString stringWithFormat:@"%@=%@", feature, state];
    dispatch_async(dispatch_get_main_queue(), ^{ if (self.onState) self.onState(word); });
}

- (void)messagesHooked:(BOOL)hooked { [self state:kMessages is:hooked ? @"yes" : @"missing"]; }

// The runtime also says guarded(...) (message.send.js). It isn't used here: when the runtime is what fails, only
// the saved settings are right (CinderHost.guardsMessages), also after the user has switched the plugin off.
- (void)message:(NSString *)message channel:(NSString *)channel edited:(NSString *)edited done:(void (^)(CinderOutcome, NSString *))done {
    // At the start of the app the runtime can take a while. Nobody waits for it when no plugin would answer.
    if (!CinderHost.shared.asksAboutMessages) return done(CinderOutcomeSame, nil);
    if (!self.session) return done(CinderOutcomeNone, nil);
    NSDictionary *body = @{@"content": message, @"tts": @NO};
    NSDictionary *what = edited ? @{@"kind": @"edit", @"channelId": channel, @"messageId": edited, @"body": body} : @{@"kind": @"send", @"channelId": channel, @"body": body};
    void (^use)(id) = ^(id answer) {
        NSDictionary *out = [answer isKindOfClass:NSDictionary.class] ? answer : nil;
        if (!out) return done(CinderOutcomeNone, nil);
        if ([out[@"cancel"] isEqual:@YES]) return done(CinderOutcomeStopped, nil);
        NSString *text = [out[@"body"] isKindOfClass:NSDictionary.class] ? out[@"body"][@"content"] : nil;
        if ([text isKindOfClass:NSString.class]) done(CinderOutcomeChanged, text);
        else done(CinderOutcomeSame, nil);
    };
    // One after the other, so messages keep their order. Cinder's own thread can be busy.
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("dev.inimi.cinder.messages", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0)); });
    dispatch_async(queue, ^{
        id answer = value([CinderHost.shared ask:self.session feature:kMessages name:@"message" args:text(@[what])]);
        NSNumber *pending = [answer isKindOfClass:NSDictionary.class] ? answer[@"pending"] : nil;
        if ([pending isKindOfClass:NSNumber.class]) [self later:pending feature:kMessages done:use];
        else use(answer);
    });
}

@end
