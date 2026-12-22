#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
/// Runs the plugins on a message the user sends, or edits when `edited` is that message's id. nil: leave
/// it as it is. CinderDontSend, that same object: a plugin doesn't want it sent, and that is final.
typedef NSString *_Nullable (^CinderTransform)(NSString *text, NSString *channel, NSString *_Nullable edited);
FOUNDATION_EXPORT NSString *const CinderDontSend;

/// Adds Cinder to Discord's React Native client: runtime/host/react-native runs in its engine and talks
/// to CinderHost.
/// - without: features to leave out, because the user has switched them off
/// - openSettings: the user tapped Cinder's row. Main thread
/// - starts: asked before a new engine gets the hook; NO leaves that engine alone
/// - status: "started", then "running" once Discord's code runs, and "<feature>=yes" or "<feature>=missing"
///   as each is found, or "failed: ...". JavaScript thread
/// - count: other fixed words. JavaScript thread
/// Returns NO if this build doesn't have the class we need.
FOUNDATION_EXPORT BOOL CinderHookReactNative(NSArray<NSString *> *without, dispatch_block_t openSettings, BOOL (^starts)(void),
                                             void (^status)(NSString *part), void (^count)(NSString *what));
NS_ASSUME_NONNULL_END
