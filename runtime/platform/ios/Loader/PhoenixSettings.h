#pragma once
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
/// Puts a Cinder row under the last item of Discord's settings home, or takes it away when `scroll`
/// shows something else. Call it after `scroll` laid out its content. `first` is asked once, before
/// the row is made; NO leaves it out. Returns the row that is in place, or nil. If something keeps
/// undoing the inset it needs, it gives up on that scroll view.
FOUNDATION_EXPORT UIControl *_Nullable CinderPlaceSettingsRow(UIScrollView *scroll, dispatch_block_t open, BOOL (^first)(void));

/// What VoiceOver should see in `view`: its own list of elements with the Cinder row after the last
/// setting. Unchanged when there is no list, no row in `view`, or the row can be reached anyway.
FOUNDATION_EXPORT NSArray *_Nullable CinderWithSettingsRow(UIView *view, NSArray *_Nullable elements);
NS_ASSUME_NONNULL_END
