#pragma once
#import <UIKit/UIKit.h>
#import "Host.h"

NS_ASSUME_NONNULL_BEGIN
typedef NS_ENUM(NSInteger, CinderDraft) {
    CinderDraftGo,       ///< pass the send on, changed or not
    CinderDraftStopped,  ///< it must not be sent. The text stays in the box
    CinderDraftLater,    ///< a plugin is still working. Don't pass the send on; `then` comes
};

/// Runs the plugins on the text in `box` (one of Phoenix's input boxes), as if the user had typed the
/// result. Call it right before the message is sent, in the same turn, on the main thread. Discord waits
/// for a quarter of a second at most. After CinderDraftLater, `then` is called when the message is ready
/// to be sent, unless it must not be, or the user has changed the text meanwhile. `changed`: after a change.
/// It leaves the text alone, for CinderRewriteMessage to handle, whenever the result could be wrong
/// here, and when there is no answer (CinderOutcomeNone), because the request can be held until the user has
/// decided: while a Japanese keyboard still has marked text, inside a mention, and in a command.
FOUNDATION_EXPORT CinderDraft CinderChangeDraft(UIView *box, CinderTransform transform, dispatch_block_t _Nullable changed, dispatch_block_t then);

/// Calls CinderChangeDraft when the user sends: the button named `send`, or Return where that sends. Not
/// for an edit that was started from a message's menu; CinderRewriteMessage does those.
/// `isBox` picks the message box, and `changed` is called after each change. NO if this build doesn't
/// have the button or box we need; then nothing is hooked. Call it once, on the main thread.
FOUNDATION_EXPORT BOOL CinderHookDrafts(NSString *send, BOOL (^isBox)(UIView *box), CinderTransform transform, dispatch_block_t changed);

/// Phoenix's message box, among its other input boxes.
FOUNDATION_EXPORT BOOL CinderIsMessageBox(UIView *box);
NS_ASSUME_NONNULL_END
