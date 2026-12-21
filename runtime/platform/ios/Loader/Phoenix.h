#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
/// Called on the main thread:
/// - "messages-ready", then "messages" once Phoenix's API requests really come past the plugins.
/// - "settings-ready", then "settings" once the row is on screen.
/// - "messages-skipped", "settings-skipped": left out, because the app died with it. `skipsLeft` more
///   launches go without it.
/// - "messages-missing", "settings-missing": this build of Discord doesn't have what we need.
/// - "messages-off": there is no transform.
/// - "draft-ready": a message is changed in the message box, right before it is sent. "draft-missing":
///   this build has no such box, so it is changed in the request, and shows as typed for a moment.
typedef void (^CinderPhoenixStatus)(NSString *part, NSInteger skipsLeft);

/// Adds Cinder to Discord's Phoenix client once its framework is loaded. Only the first call that
/// finds it does anything. Call it on the main thread. `transform` is nil when the user has switched
/// message changes off; then only the settings are added. `draft` is called for each message changed in
/// the message box.
FOUNDATION_EXPORT void CinderHookPhoenix(CinderTransform _Nullable transform, dispatch_block_t openSettings, CinderPhoenixStatus status, dispatch_block_t draft);
NS_ASSUME_NONNULL_END
