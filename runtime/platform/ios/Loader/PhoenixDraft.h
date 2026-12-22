#pragma once
#import <UIKit/UIKit.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
typedef NS_ENUM(NSInteger, CinderDraft) {
    CinderDraftUnchanged,
    CinderDraftChanged,
    CinderDraftCancelled,  ///< a plugin doesn't want it sent: don't pass the send on
};

/// Runs the plugins on the text in `box` (one of Phoenix's input boxes), as if the user had typed the
/// result. Call it right before the message is sent, in the same turn. A cancelled text stays there.
/// It leaves the text alone, for CinderRewriteMessage to handle, whenever the result could be wrong
/// here: while a Japanese keyboard still has marked text, inside a mention, and in a command.
FOUNDATION_EXPORT CinderDraft CinderChangeDraft(UIView *box, CinderTransform transform);

/// Calls CinderChangeDraft when the user sends: the button named `send`, or Return where that sends. Not
/// for an edit that was started from a message's menu; CinderRewriteMessage does those.
/// `isBox` picks the message box, and `changed` is called after each change. NO if this build doesn't
/// have the button or box we need; then nothing is hooked. Call it once, on the main thread.
FOUNDATION_EXPORT BOOL CinderHookDrafts(NSString *send, BOOL (^isBox)(UIView *box), CinderTransform transform, dispatch_block_t changed);

/// Phoenix's message box, among its other input boxes.
FOUNDATION_EXPORT BOOL CinderIsMessageBox(UIView *box);
NS_ASSUME_NONNULL_END
