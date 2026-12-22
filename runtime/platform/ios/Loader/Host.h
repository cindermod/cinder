#pragma once
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
typedef NS_ENUM(NSInteger, CinderOutcome) {
    CinderOutcomeSame,     ///< send it as it is
    CinderOutcomeChanged,  ///< send the text instead
    CinderOutcomeStopped,  ///< it must not be sent. Final
    CinderOutcomeNone,     ///< no answer, because of a fault of Cinder's. After CinderInTime: held, and the user decides
};
/// What the user says to a message that is held.
typedef NS_ENUM(NSInteger, CinderChoice) {
    CinderChoiceNot,     ///< not now
    CinderChoiceAgain,   ///< ask the plugins again
    CinderChoiceAnyway,  ///< send it as Discord wrote it, once, without any plugin
};
/// What becomes of a message that Cinder can't vouch for. The blocks can come on any thread.
@interface CinderHold : NSObject
/// Something of ours failed with a message, or it can't be read. YES holds it (CinderInTime).
@property(nonatomic, copy) BOOL (^fault)(void);
/// Asked for every message, before the plugins: a sentence for the user when a plugin says on, protects something in
/// messages and doesn't run. `files`: the message has files, or this is their upload.
@property(nonatomic, copy) NSString *_Nullable (^unprotected)(BOOL files);
/// Asks the user. why: that sentence, nil after a fault. `still` says NO when the question isn't needed any more, for
/// example because the user has just let the files of the same message through; the answer is CinderChoiceAgain then.
/// `answer` is called once.
/// `files` as for `unprotected`.
@property(nonatomic, copy) void (^ask)(NSString *_Nullable why, BOOL files, BOOL (^still)(void), void (^answer)(CinderChoice choice));
/// The user has said "Send anyway" when Discord had already given up on the message.
@property(nonatomic, copy, nullable) void (^late)(void);
@end
/// Runs the plugins on a message the user sends, or edits when `edited` is that message's id. `done` is
/// called once, on any thread, at once or later, but never later than about five seconds.
typedef void (^CinderTransform)(NSString *text, NSString *channel, NSString *_Nullable edited, void (^done)(CinderOutcome outcome, NSString *_Nullable text));

/// `transform` with an end: one answer within `seconds`, whatever happens in it. Without one the message goes
/// out as Discord wrote it, because a broken Cinder must not keep anyone from using Discord. Only when a
/// plugin that is on protects something in messages, or when nobody can tell, it is CinderOutcomeNone: `fault` says
/// so, asked at that moment. A changed text that is none, or that can't be sent, is no answer either. Any thread.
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
///   as each is found, or "failed: <part>". JavaScript thread
/// - count: other fixed words. JavaScript thread
/// Returns NO if this build doesn't have the class we need.
FOUNDATION_EXPORT BOOL CinderHookReactNative(NSArray<NSString *> *without, dispatch_block_t openSettings, BOOL (^starts)(void),
                                             void (^status)(NSString *part), void (^count)(NSString *what));
NS_ASSUME_NONNULL_END
