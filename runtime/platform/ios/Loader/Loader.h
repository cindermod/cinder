#pragma once
#import <Foundation/Foundation.h>

@interface CinderLoader : NSObject
/// Call on the main thread once a client's outgoing messages really go through CinderMessages.
/// Until then Cinder's settings say that messages stay as they are, and why. A client that is hooked
/// at launch should leave its message hook out when CinderMessages.isOn says NO.
+ (void)messagesHooked;
@end
