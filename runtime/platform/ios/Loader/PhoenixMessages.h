#pragma once
#import <Foundation/Foundation.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
/// `body` with its message text run through the plugins, or nil to send it as it is. Only a message
/// the user sends (POST .../channels/<id>/messages) or edits (PATCH .../messages/<id>) is touched.
FOUNDATION_EXPORT NSData *_Nullable CinderRewriteMessage(NSURLRequest *request, NSData *_Nullable body, CinderTransform transform);

/// Runs the plugins on messages in the requests that code for which `ours` says YES gives to
/// URLSession. `seen` is called for each request to Discord's API from there. NO if there is
/// nothing to hook. Call it once.
FOUNDATION_EXPORT BOOL CinderHookRequests(BOOL (^ours)(const void *caller), CinderTransform transform, dispatch_block_t seen);

/// Replaces an instance method of `cls`, also one it inherits, leaving other classes alone. `make`
/// gets the original and returns the block to run instead: (id self, arguments...).
FOUNDATION_EXPORT BOOL CinderReplaceMethod(Class cls, SEL selector, id (^make)(IMP original));
NS_ASSUME_NONNULL_END
