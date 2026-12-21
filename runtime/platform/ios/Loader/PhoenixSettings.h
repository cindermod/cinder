#pragma once
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
/// Puts a Cinder row under the last item of Discord's settings home, or takes it away when `scroll`
/// shows something else. Call it after `scroll` laid out its content. `first` is asked once, before
/// the row is made; NO leaves it out. Returns the row that is in place, or nil.
FOUNDATION_EXPORT UIControl *_Nullable CinderPlaceSettingsRow(UIScrollView *scroll, dispatch_block_t open, BOOL (^first)(void));
NS_ASSUME_NONNULL_END
