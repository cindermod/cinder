#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// Keeps one part of Cinder from locking the user out of the app. A note on disk says that the part
/// is doing something that could crash the app. If the note is still there at the next launch, that
/// launch goes without the part. Another crash right after it is back doubles the launches without
/// it, up to eight. Each launch in which the part got through takes one crash off the count, and a
/// new build of the app or Cinder starts over. Any thread.
@interface CinderRecovery : NSObject
/// The note of one part in this installed app, by name.
+ (instancetype)notesFor:(NSString *)part;
- (instancetype)initWithFile:(NSURL *)file build:(NSString *)build;
- (instancetype)init NS_UNAVAILABLE;

/// Set before any `begin` when it is known what closed the app the last time (docs/crash-notes.md): the
/// parts that left a note didn't do it.
@property(class, nonatomic) BOOL explained;

/// How many launches after this one go without the part.
@property(nonatomic, readonly) NSInteger skipsLeft;

/// Call once per launch, before the part starts. NO: leave it out this time.
- (BOOL)begin;
/// Something risky starts now. NO if the note could not be written, so don't do it.
- (BOOL)arm;
/// The app got through it.
- (void)settle;
/// The part did its whole job. As settle, and earlier crashes don't count any more.
- (void)worked;
@end
NS_ASSUME_NONNULL_END
