#pragma once
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
/// A short message above whatever Discord shows. It never takes a touch, and VoiceOver reads it. A new one
/// takes the place of the one on screen. `kind` is Vencord's: 0 message, 1 success, 2 failure. NO: there is
/// no window. Main thread.
FOUNDATION_EXPORT BOOL CinderShowToast(NSString *text, NSInteger kind);
NS_ASSUME_NONNULL_END
