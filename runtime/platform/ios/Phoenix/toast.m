// toast: a short message on Discord's Phoenix screen.
#import <CinderRuntime/CinderRuntime-Swift.h>
#import "../Loader/Toast.h"

@interface CinderPhoenix_toast : NSObject <CinderFeature>
@end
@implementation CinderPhoenix_toast {
    id<CinderFeatureHost> _host;
}

- (instancetype)initWithHost:(id<CinderFeatureHost>)host {
    if ((self = [super init])) {
        _host = host;
        [host ready];
    }
    return self;
}

- (id)receive:(NSString *)name args:(NSArray *)args {
    if (![name isEqualToString:@"show"] || ![args.firstObject isKindOfClass:NSString.class]) return nil;
    NSString *text = args[0];
    NSInteger kind = args.count > 1 && [args[1] isKindOfClass:NSNumber.class] ? [args[1] integerValue] : 0;
    if (![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) return nil;
    dispatch_async(dispatch_get_main_queue(), ^{ if (!CinderShowToast(text, kind)) [self->_host report:@"toast-no-window"]; });
    return nil;
}

@end
