#import "PhoenixClient.h"
#import <CinderRuntime/CinderRuntime-Swift.h>

static NSString *const kMessages = @"message.send";
static const int64_t kPatience = 5;

@interface CinderPhoenixClient ()
@property(atomic) NSInteger session;
@property(nonatomic, strong) NSDictionary<NSString *, id<CinderFeature>> *features;  // set once, before it connects
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, void (^)(id)> *waiting;
- (void)state:(NSString *)feature is:(NSString *)state;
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
- (void)later:(NSNumber *)pending done:(void (^)(id))done {
    NSMutableDictionary *waiting = self.client.waiting;
    @synchronized (waiting) { waiting[pending] = done; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kPatience * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        void (^late)(id);
        @synchronized (waiting) {
            late = waiting[pending];
            if (late != done) return;  // answered, or the number is somebody else's by now
            [waiting removeObjectForKey:pending];
        }
        [self post:@"gaveUp" args:@[pending]];
        late(nil);
    });
}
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
    [CinderHost.shared prepare];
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

- (NSString *)message:(NSString *)message channel:(NSString *)channel {
    return self.session ? [CinderHost.shared messageIn:self.session text:message channel:channel] : nil;
}

@end
