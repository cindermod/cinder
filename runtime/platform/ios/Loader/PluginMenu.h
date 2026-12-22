#pragma once
#import <UIKit/UIKit.h>
#import <CinderRuntime/CinderRuntime-Swift.h>

NS_ASSUME_NONNULL_BEGIN
/// The entries of plugins for one of Discord's menus, as rows. Asks the runtime's half of the feature
/// (runtime/host/features/lib/menu.js). `target` is what was pressed and never changes: an entry acts on
/// that, whatever happens on screen meanwhile. Keep it as long as its rows are shown. Main thread.
@interface CinderPluginMenu : NSObject
/// `close` closes Discord's menu.
- (instancetype)initWithHost:(id<CinderFeatureHost>)host target:(NSDictionary *)target close:(dispatch_block_t)close NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;
/// Asks for the entries without holding up Discord. `done` gets the rows, or nil when no plugin has any.
- (void)load:(void (^)(UIView *_Nullable rows))done;
@end
NS_ASSUME_NONNULL_END
