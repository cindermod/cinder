#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
typedef NS_ENUM(NSInteger, CinderOutcome) {
    CinderOutcomeSame,     ///< send it as it is
    CinderOutcomeChanged,  ///< send the text instead
    CinderOutcomeStopped,  ///< it must not be sent. Final
    CinderOutcomeNone,     ///< no answer, because of a fault of Cinder's. CinderInTime decides what that means
};
/// Runs the plugins on a message the user sends, or edits when `edited` is that message's id. `done` is
/// called once, on any thread, at once or later, but never later than about five seconds.
typedef void (^CinderTransform)(NSString *text, NSString *channel, NSString *_Nullable edited, void (^done)(CinderOutcome outcome, NSString *_Nullable text));

/// `transform` with an end: one answer within `seconds`, whatever happens in it. Without one the message goes
/// out as Discord wrote it, because a broken Cinder must not keep anyone from using Discord. Only when a
/// plugin that is on protects something in messages it is stopped: `fault` says so, asked at that moment. So a
/// stopped message can be sent once that plugin is off. A changed text that is none, or that can't be sent, is
/// no answer either. Any thread.
FOUNDATION_EXPORT CinderTransform CinderInTime(CinderTransform transform, NSTimeInterval seconds, BOOL (^fault)(void));

/// What the runtime says to a message (host/features/message.send.js): {}, { cancel: true } or { body: { content } }.
/// Anything else is no answer, because nobody knows then what a plugin protected.
FOUNDATION_EXPORT CinderOutcome CinderReadAnswer(id _Nullable answer, NSString *_Nullable *_Nonnull text);

/// Adds Cinder to Discord's React Native client: runtime/host/react-native runs in its engine and talks
/// to CinderHost.
/// - without: features to leave out, because the user has switched them off or because they aren't ready
/// - openSettings: the user tapped Cinder's row. Main thread
/// - starts: asked before a new engine gets the hook; NO leaves that engine alone
/// - status: "started", then "running" once Discord's code runs, and "<feature>=yes" or "<feature>=missing"
///   as each is found, or "failed: ...". JavaScript thread
/// - count: other fixed words. JavaScript thread
/// Returns NO if this build doesn't have the class we need.
FOUNDATION_EXPORT BOOL CinderHookReactNative(NSArray<NSString *> *without, dispatch_block_t openSettings, BOOL (^starts)(void),
                                             void (^status)(NSString *part), void (^count)(NSString *what));
NS_ASSUME_NONNULL_END
