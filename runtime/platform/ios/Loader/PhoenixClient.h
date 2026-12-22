#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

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

/// Whether a plugin that is on protects something in messages. Also right before that plugin has started:
/// then it counts as one that gives no answer.
@property(nonatomic, readonly) BOOL isGuarded;

/// A CinderTransform (Host.h). When a plugin that is on protects something in messages and there is no
/// answer in time, the message is stopped and the user gets a short note.
- (void)message:(NSString *)text channel:(NSString *)channel edited:(nullable NSString *)edited
           done:(void (^)(CinderOutcome outcome, NSString *_Nullable text))done;

/// The features that were found, with their states: "toast=yes". For diagnostics. Main thread.
@property(nonatomic, copy, nullable) void (^onState)(NSString *featureAndState);
@end
NS_ASSUME_NONNULL_END
