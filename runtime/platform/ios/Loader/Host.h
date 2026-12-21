#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
typedef NSString *_Nullable (^CinderTransform)(NSString *text, NSString *channel);

/// Adds Cinder to Discord's React Native client. All blocks but `openSettings` run on the JavaScript thread.
/// - transform: nil when the user has switched message changes off; then only the settings are added
/// - starts: asked before a new engine gets the hook; NO leaves that engine alone
/// - status: "started", then "running" once Discord's code runs, and "setting", "section", "messages"
///   and "composer" (the message box uses the hooked module) as each part is in place, or "failed: ..."
/// - count: "send", "edit" or "inner" for each call of Discord's functions, "bridge" for a failure here
/// Returns NO if this build doesn't have the class we need.
FOUNDATION_EXPORT BOOL CinderHookReactNative(CinderTransform _Nullable transform, dispatch_block_t openSettings, BOOL (^starts)(void),
                                             void (^status)(NSString *part), void (^count)(NSString *what));
NS_ASSUME_NONNULL_END
