// gateway.events: copies of what Discord's gateway sends its Phoenix client, with only the fields
// runtime/host/gateway.json names. Loader/Gateway.m does the reading.
#import <CinderRuntime/CinderRuntime-Swift.h>
#import "../Loader/Gateway.h"

@interface CinderPhoenix_gateway_events : NSObject <CinderFeature>
@end
@implementation CinderPhoenix_gateway_events {
    CinderGatewayReader *_reader;
}

- (instancetype)initWithHost:(id<CinderFeatureHost>)host {
    if (!(self = [super init])) return nil;
    BOOL needed = [CinderHost.shared needs:@"gateway.events"], skipped = NO;
    _reader = needed ? CinderReadGateway(&skipped) : nil;
    if (!_reader) {
        [host report:!needed ? @"gateway-not-needed" : skipped ? @"gateway-skipped" : @"gateway-missing"];
        // A plugin that is switched on later gets its events after the next start: until then "starting".
        if (needed) [host missing];
        return self;
    }
    [_reader start:^(NSString *type, NSString *frame) { [host post:@"event" args:@[type, frame]]; }
             state:^(NSString *state) {
        [host report:[@"gateway-" stringByAppendingString:state]];
        if ([state isEqual:@"reading"]) [host ready];
        else if ([state hasPrefix:@"stopped"]) [host missing];
    }];
    return self;
}

- (id)receive:(NSString *)name args:(NSArray *)args {
    if ([name isEqualToString:@"wanted"] && [args.firstObject isKindOfClass:NSArray.class]) [_reader want:args[0]];
    return nil;
}

@end
