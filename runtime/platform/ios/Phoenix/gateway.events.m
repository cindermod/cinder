// gateway.events: copies of what Discord's gateway sends its Phoenix client, with only the fields
// runtime/host/gateway.json names. Loader/Gateway.m does the reading.
#import <CinderRuntime/CinderRuntime-Swift.h>
#import "../Loader/Gateway.h"

static NSString *const kFeature = @"gateway.events";

// For the settings of a plugin that needs events. nil: everything is as it should be.
static NSString *reason(NSString *state) {
    return @{
        @"not-needed": @"Close Discord and open it again to finish switching this on.",
        @"skipped": @"Left out this time, because Discord closed unexpectedly while Cinder was reading its events.",
        @"waiting": @"Waiting for Discord to connect.",
        @"resumed": @"Waiting for Discord. It continued an earlier connection, so Cinder doesn't know your servers and chats yet. That usually changes when you close Discord and open it again.",
        @"stopped-format": @"This version of Discord sends its events in a way Cinder can't read.",
        @"stopped-broken": @"Cinder couldn't read something Discord sent, so it stopped until Discord starts again.",
        @"stopped-behind": @"Discord sent more than Cinder could read, so it stopped until Discord starts again.",
        @"stopped-no-notes": @"Cinder couldn't save its safety note, so it doesn't read Discord's events this time.",
    }[state];
}

@interface CinderPhoenix_gateway_events : NSObject <CinderFeature>
@end
@implementation CinderPhoenix_gateway_events {
    id<CinderFeatureHost> _host;
    CinderGatewayReader *_reader;
}

- (instancetype)initWithHost:(id<CinderFeatureHost>)host {
    if (!(self = [super init])) return nil;
    // The menus need messages, and then the reader is there anyway.
    BOOL needed = [CinderHost.shared needs:kFeature] || [CinderHost.shared needs:@"menu.message"], skipped = NO;
    _reader = needed ? CinderReadGateway(&skipped) : nil;
    void (^tell)(NSString *) = ^(NSString *state) {
        [host report:[@"gateway-" stringByAppendingString:state]];
        [CinderHost.shared explain:kFeature why:reason(state)];
        if ([state isEqual:@"reading"]) [host ready];
        else if ([state hasPrefix:@"stopped"] || [@[@"skipped", @"missing"] containsObject:state]) [host missing];
    };
    // A plugin that is switched on later gets its events after the next start: until then "starting".
    if (!_reader) {
        tell(!needed ? @"not-needed" : skipped ? @"skipped" : @"missing");
        return self;
    }
    _host = host;
    _reader.onSize = ^(NSString *word) { [host report:[@"gateway-" stringByAppendingString:word]]; };
    [_reader start:^(NSString *type, NSString *frame) { [host post:@"event" args:@[type, frame]]; } state:tell];
    return self;
}

- (id)receive:(NSString *)name args:(NSArray *)args {
    if ([name isEqualToString:@"wanted"] && [args.firstObject isKindOfClass:NSArray.class]) [_reader want:args[0]];
    // A server whose channels, names and roles Discord has in its own cache. Phoenix's can't be read, so
    // there is never a whole one, and the runtime takes it as not known.
    if ([name isEqualToString:@"complete"] && args.count) [_host post:@"server" args:@[args[0], NSNull.null]];
    return nil;
}

@end
