#pragma once
#import <Foundation/Foundation.h>
#import "Recovery.h"

NS_ASSUME_NONNULL_BEGIN
/// Decides when the React Native hook counts as having gone well (Recovery.h does the rest). It is
/// risky from a new JavaScript engine until Discord's code runs in it. A crash in between leaves the
/// note, and so does a start that hangs: the engine never gets going and the user closes the app.
/// Closing it within the first seconds says nothing, so that does not count. Any thread.
@interface CinderHookWatch : NSObject
/// `clock` gives seconds from any start.
- (instancetype)initWithRecovery:(CinderRecovery *)notes clock:(NSTimeInterval (^)(void))clock;
- (instancetype)init NS_UNAVAILABLE;

/// How many launches after this one go without the hook.
@property(nonatomic, readonly) NSInteger skipsLeft;

/// Once per launch. NO: go without the hook this time.
- (BOOL)begin;
/// A new engine is about to get the hook; Discord also makes one when it reloads itself. The note is
/// on disk when this returns. NO if it could not be written: then leave the engine alone.
- (BOOL)engineStarts;
/// Discord's code runs in the engine.
- (void)engineRuns;
/// A moment after engineRuns. `confirmed`: the message box uses what was hooked.
- (void)settle:(BOOL)confirmed;
/// The app goes to the background or ends.
- (void)leaving;
@end

/// A start that takes longer than this without engineRuns counts as hanging.
FOUNDATION_EXPORT const NSTimeInterval CinderHangSeconds;
NS_ASSUME_NONNULL_END
