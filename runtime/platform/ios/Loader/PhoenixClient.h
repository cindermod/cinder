#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// Discord's Phoenix client, as the runtime sees it: one client with every feature that has a class
/// named CinderPhoenix_<id> (Phoenix/<id>.m, see Framework/Feature.swift), and message.send, which
/// Phoenix.m hooks itself.
@interface CinderPhoenixClient : NSObject
@property(class, readonly) CinderPhoenixClient *shared;

/// Once Phoenix's framework is loaded, before its hooks. Main thread. `features` NO leaves out all but
/// message.send, because the app died with them.
- (void)startWithFeatures:(BOOL)features;

/// message.send is hooked, or this build has no place for it.
- (void)messagesHooked:(BOOL)hooked;

/// The text to send instead, nil to send the original, or CinderDontSend. `edited`: the message's id,
/// when the user edits it.
- (nullable NSString *)message:(NSString *)text channel:(NSString *)channel edited:(nullable NSString *)edited;

/// The features that were found, with their states: "toast=yes". For diagnostics. Main thread.
@property(nonatomic, copy, nullable) void (^onState)(NSString *featureAndState);
@end
NS_ASSUME_NONNULL_END
