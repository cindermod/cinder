#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
typedef NSString *_Nullable (^CinderTransform)(NSString *text, NSString *channel);

/// Adds Cinder to Discord's React Native client. `status` gets "started" once its engine is up,
/// then "setting", "section" and "messages" as each part is in place, or "failed: ...". It is called
/// on the JavaScript thread. `count` gets "send", "edit" or "inner" for each call of Discord's
/// functions. Returns NO if this build doesn't have the class we need.
FOUNDATION_EXPORT BOOL CinderHookReactNative(CinderTransform transform, dispatch_block_t openSettings, void (^status)(NSString *part),
                                             void (^count)(NSString *what));
NS_ASSUME_NONNULL_END
