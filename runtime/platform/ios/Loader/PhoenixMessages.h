#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
/// `body` with its message text run through the plugins, or nil to send it as it is. Only a message
/// the user sends (POST .../channels/<id>/messages, or .../messages/announcement, which Phoenix's outbox
/// uses for the same message) or edits (PATCH .../messages/<id>) is touched. A message that is only a GIF,
/// invite or gift link stays as it is.
FOUNDATION_EXPORT NSData *_Nullable CinderRewriteMessage(NSURLRequest *request, NSData *_Nullable body, CinderTransform transform);

/// A message whose text was changed before it became a request.
@interface CinderChange : NSObject
@property(atomic) BOOL sent;     // its request has been seen
@property(atomic) BOOL waiting;  // it is still in the message box
@end

/// Call when plugins have changed `typed` to `changed` somewhere else: in the message box, or in React
/// Native. CinderRewriteMessage then leaves that message alone, so none is changed twice. `added` are
/// the new parts, if known: Phoenix can send a text in another form than its box shows (mentions).
/// Keeps fingerprints and `added` of the last 200, no messages. Any thread.
FOUNDATION_EXPORT CinderChange *CinderMarkChanged(NSString *typed, NSString *changed, NSArray<NSString *> *_Nullable added);
/// Whether `text` is only a GIF, invite or gift link. Those stay as they are.
FOUNDATION_EXPORT BOOL CinderIsPickedLink(NSString *text);
/// Whether `text` is a changed text that is still in the message box.
FOUNDATION_EXPORT BOOL CinderIsWaiting(NSString *text);

/// Runs the plugins on messages in the requests that code for which `ours` says YES gives to
/// URLSession. `seen` is called for each request to Discord's API from there. NO if there is
/// nothing to hook. Call it once.
FOUNDATION_EXPORT BOOL CinderHookRequests(BOOL (^ours)(const void *caller), CinderTransform transform, dispatch_block_t seen);

/// Replaces an instance method of `cls`, also one it inherits, leaving other classes alone. `make`
/// gets the original and returns the block to run instead: (id self, arguments...).
FOUNDATION_EXPORT BOOL CinderReplaceMethod(Class cls, SEL selector, id (^make)(IMP original));

/// Whether this address is in Discord's PhoenixFatClient framework.
FOUNDATION_EXPORT BOOL CinderIsPhoenix(const void *_Nullable code);
NS_ASSUME_NONNULL_END
