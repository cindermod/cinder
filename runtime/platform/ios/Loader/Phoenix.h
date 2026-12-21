#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
/// Adds Cinder to Discord's Phoenix client once its framework is loaded. Only the first call does
/// anything. Call it on the main thread. `status` is called there too:
/// - "messages-ready", then "messages" once Phoenix's API requests really come past the plugins.
/// - "settings-ready", then "settings" once the row is on screen.
/// - "messages-skipped", "settings-skipped": left out, because the app died with it last time.
/// - "messages-missing", "settings-missing": this build of Discord doesn't have what we need.
FOUNDATION_EXPORT void CinderHookPhoenix(CinderTransform transform, dispatch_block_t openSettings, void (^status)(NSString *part));
NS_ASSUME_NONNULL_END
