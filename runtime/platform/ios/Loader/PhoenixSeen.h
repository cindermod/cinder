#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// The last messages Discord's Phoenix client received, so that a menu can say what was pressed: Phoenix
/// keeps its own in Rust, where they can't be read. Only the fields runtime/host/gateway.json names, only
/// in memory, and never logged. A deleted message leaves at once. Any thread.
@interface CinderSeen : NSObject
/// 200 messages in each of the last 5 chats, and 4 MB of JSON in all.
@property(class, readonly) CinderSeen *shared;
/// The ones seen longest ago go first, whichever limit is reached.
- (instancetype)initWithChats:(NSUInteger)chats messages:(NSUInteger)messages bytes:(NSUInteger)bytes NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// Whether a plugin that is on needs this. Asked every few seconds at most; NO empties it, and it stays
/// empty. nil: yes.
@property(atomic, copy, nullable) BOOL (^needed)(void);

/// A message or a list of them, as Discord's API answers. They replace what was there.
- (void)add:(NSData *)json;
/// A gateway event as Gateway.h gives it: {"d": {...}}. An update without a text changes only what it has.
/// READY begins with nothing: it can be another account's.
- (void)event:(NSString *)type frame:(NSString *)frame;
/// The message with Discord's names for its fields, or nil when it isn't here.
- (nullable NSDictionary *)message:(NSString *)id;
/// The user signed out.
- (void)clear;
@end
NS_ASSUME_NONNULL_END
