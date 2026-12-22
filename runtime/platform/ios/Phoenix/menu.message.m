// menu.message: plugins' entries in the menu of a message.
#import <CinderRuntime/CinderRuntime-Swift.h>
#import "../Loader/PhoenixMenus.h"
#import "../Loader/PhoenixSeen.h"
#import "../Loader/PluginMenu.h"

@interface CinderPhoenix_menu_message : NSObject <CinderFeature>
@end
@implementation CinderPhoenix_menu_message

- (instancetype)initWithHost:(id<CinderFeatureHost>)host {
    if (!(self = [super init])) return nil;
    BOOL hooked = CinderWatchMenus(@"message", ^(CinderOpenMenu *menu) {
        // Not one Discord has received since Cinder is here: without the message there is nothing to act on.
        NSDictionary *message = [CinderSeen.shared message:menu.press.id];
        if (!message) return [host report:@"menu-unknown"];
        __weak CinderOpenMenu *weak = menu;
        CinderPluginMenu *entries = [[CinderPluginMenu alloc] initWithHost:host target:message close:^{ [weak close]; }];
        menu.keep = entries;
        [entries load:^(UIView *rows) {
            if (rows) [weak add:rows];
            [host report:rows ? @"menu-shown" : @"menu-empty"];
        }];
    });
    if (hooked) [host ready]; else [host missing];
    return self;
}

- (id)receive:(NSString *)name args:(NSArray *)args { return nil; }

@end
