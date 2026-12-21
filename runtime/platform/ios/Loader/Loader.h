#pragma once
#import <Foundation/Foundation.h>

@interface CinderLoader : NSObject
/// Call on the main thread once a client's outgoing messages really go through CinderMessages.
/// Until then Cinder's settings say that the plugins don't act on messages.
+ (void)messagesHooked;
@end
