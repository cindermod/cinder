#pragma once
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
/// What was pressed for a while in one of Phoenix's lists: "message" and its id, "channel" (also a thread
/// or a category) or "server".
@interface CinderPress : NSObject
@property(nonatomic, readonly) NSString *kind, *id;
/// Read from the technical names in the row under the finger. nil when they don't say exactly one thing.
+ (nullable instancetype)pressIn:(UIView *)row;
@end

/// A menu of Phoenix's that opened because of a press.
@interface CinderOpenMenu : NSObject
@property(nonatomic, readonly) CinderPress *press;
/// Puts `rows` below Discord's own, for as long as the menu is open. They can be used by VoiceOver.
- (void)add:(UIView *)rows;
/// As if the user had closed it.
- (void)close;
/// Something to keep until the menu is gone.
@property(nonatomic, nullable) id keep;
@end

/// Calls `opened` with each menu of `kind` that opens right after a press on something of that kind. A menu
/// that opens in another way says nowhere what it is for, so it isn't there for us. NO: this build has
/// nothing to hook. Main thread.
FOUNDATION_EXPORT BOOL CinderWatchMenus(NSString *kind, void (^opened)(CinderOpenMenu *menu));

/// For tests: the same with the classes given.
FOUNDATION_EXPORT BOOL CinderHookMenus(Class _Nullable gestures, Class _Nullable row, Class _Nullable scroll, Class _Nullable sheet);
NS_ASSUME_NONNULL_END
