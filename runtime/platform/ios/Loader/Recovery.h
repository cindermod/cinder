#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// Keeps one part of Cinder from locking the user out of the app. A note on disk says that the part
/// is doing something that could crash the app. If the note is still there at the next launch, that
/// launch goes without the part. Another crash right after it is back doubles the launches without
/// it, up to eight. Each launch with the part that ends well takes one crash off the count, and a
/// new build of the app or Cinder starts over. Any thread.
@interface CinderRecovery : NSObject
- (instancetype)initWithFile:(NSURL *)file build:(NSString *)build;
- (instancetype)init NS_UNAVAILABLE;

/// How many launches after this one go without the part.
@property(nonatomic, readonly) NSInteger skipsLeft;

/// Call once per launch, before the part starts. NO: leave it out this time. YES arms it.
- (BOOL)begin;
/// Something risky starts now. NO if the note could not be written, so don't do it.
- (BOOL)arm;
/// The app got through it.
- (void)settle;
@end
NS_ASSUME_NONNULL_END
