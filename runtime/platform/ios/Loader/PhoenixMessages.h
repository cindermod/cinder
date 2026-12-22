#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
/// `body` with its message text run through the plugins, or nil to send it as it is. Only a message
/// the user sends (POST .../channels/<id>/messages, or .../messages/announcement, which Phoenix's outbox
/// uses for the same message), edits (PATCH .../messages/<id>) or starts a forum post with (POST
/// .../channels/<id>/threads; its title stays) is touched. A message that is only a GIF, invite or gift
/// link stays as it is. Raises an exception when it can't read the message or can't tell what to send. `cancelled` is set when it must not be sent. Waits for the plugins.
FOUNDATION_EXPORT NSData *_Nullable CinderRewriteMessage(NSURLRequest *request, NSData *_Nullable body, CinderTransform transform, BOOL *_Nullable cancelled);

/// A message whose text was changed before it became a request.
@interface CinderChange : NSObject
@property(atomic) BOOL sent;     // its request has been seen
@property(atomic) BOOL waiting;  // it is still in the message box
/// What stood where the `added` parts are now. The box can't always tell an edit from a new message;
/// when the request turns out to be an edit, these are put back and the plugins asked again.
@property(atomic, copy, nullable) NSArray<NSString *> *removed;
@end

/// Call when plugins have changed `typed` to `changed` somewhere else: in the message box, or in React
/// Native. CinderRewriteMessage then leaves that message alone, so none is changed twice. `added` are
/// the new parts, if known: Phoenix can send a text in another form than its box shows (mentions).
/// Keeps fingerprints and the changed parts of the last 200, no messages. Any thread.
FOUNDATION_EXPORT CinderChange *CinderMarkChanged(NSString *typed, NSString *changed, NSArray<NSString *> *_Nullable added);
/// The box had no answer for the message that is sent now, so its request is held without asking the plugins
/// for that long again.
FOUNDATION_EXPORT void CinderHoldNext(void);
/// Whether `text` is only a GIF, invite or gift link. Those stay as they are.
FOUNDATION_EXPORT BOOL CinderIsPickedLink(NSString *text);
/// Whether `text` is a changed text that is still in the message box.
FOUNDATION_EXPORT BOOL CinderIsWaiting(NSString *text);

/// Runs the plugins on messages in the requests that code for which `ours` says YES gives to
/// URLSession. A cancelled message fails like one without a connection, and nothing reaches Discord.
/// `rules` says which messages are held until the user has decided. Discord's code waits for that as for a slow
/// connection. Besides messages only the upload of their files is held, never another request.
/// `seen` is called for each request to Discord's API from there. NO if there is nothing to hook. Call
/// it once.
FOUNDATION_EXPORT BOOL CinderHookRequests(BOOL (^ours)(const void *caller), CinderTransform transform, CinderHold *rules, dispatch_block_t seen);

/// For so many seconds Discord waits for a request, with some to spare. Only tests change it.
FOUNDATION_EXPORT NSTimeInterval CinderListens;

/// Calls `history` with Discord's answer when that code asks for the messages of a chat, and `signOut`
/// when it signs out. Discord gets its answer as always. NO if there is nothing to hook. Call it once.
FOUNDATION_EXPORT BOOL CinderHookHistory(BOOL (^ours)(const void *caller), void (^history)(NSData *messages), dispatch_block_t signOut);

/// Replaces an instance method of `cls`, also one it inherits, leaving other classes alone. `make`
/// gets the original and returns the block to run instead: (id self, arguments...).
FOUNDATION_EXPORT BOOL CinderReplaceMethod(Class cls, SEL selector, id (^make)(IMP original));

/// Whether this address is in Discord's PhoenixFatClient framework.
FOUNDATION_EXPORT BOOL CinderIsPhoenix(const void *_Nullable code);
/// Where it is loaded. NULL while Discord runs its React Native client.
FOUNDATION_EXPORT const void *_Nullable CinderPhoenixImage(void);
NS_ASSUME_NONNULL_END
