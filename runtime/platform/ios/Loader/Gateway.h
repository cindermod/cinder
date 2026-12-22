#pragma once
#import <Foundation/Foundation.h>
#import "Recovery.h"

NS_ASSUME_NONNULL_BEGIN
/// Reads along with what Discord's gateway sends, and never sends anything itself. Discord always gets
/// its own message, untouched and first. It copies the fields runtime/host/gateway.json names and
/// nothing else. After anything it can't read it stops until the next start of the app. Any thread.
@interface CinderGatewayReader : NSObject
/// `notes`: about crashes, or nil. They are written when a connection begins and cleared once the app has
/// got through its READY, so a crash there leaves the reader out next time.
- (instancetype)initWithNotes:(nullable CinderRecovery *)notes NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/// Who gets the events. `event`: the type, and {"d": {...}} as JSON. Discord's order, on a queue of the
/// reader's. What came before this call is kept and comes first, up to a limit.
/// `state` is called with the state now and each time it changes:
/// - "waiting": in place, but Discord hasn't opened a connection since.
/// - "resumed": it continued an earlier connection. Events come, but not the READY with the servers and
///   chats they belong to. The next connection from scratch has one.
/// - "reading": a connection began with a READY that could be read.
/// - "stopped-format", "stopped-broken", "stopped-behind", "stopped-no-notes": see above. That is final.
- (void)start:(void (^)(NSString *type, NSString *frame))event state:(void (^)(NSString *state))state;
/// Sizes, once each, as fixed words: "window-<n>" (the stream asks for 2^n bytes) and "ready-<n>mb".
@property(atomic, copy, nullable) void (^onSize)(NSString *word);
/// READY and what happens to messages (create, update, delete), whatever is wanted. On the reader's queue, before `event`.
@property(atomic, copy, nullable) void (^onMessage)(NSString *type, NSString *frame);
/// Which types to pass on. Until the first call, every one in gateway.json is.
- (void)want:(NSArray<NSString *> *)types;

/// A new connection, for messages in the order they arrive, or nil if it can't be read.
- (nullable id)connect:(NSURL *)url;
- (void)message:(NSURLSessionWebSocketMessage *)message on:(id)connection;
- (void)closed:(id)connection;
@end

/// wss://gateway.discord.gg and its regional names. Not the gateway for signing in with a QR code.
FOUNDATION_EXPORT BOOL CinderIsGateway(NSURL *_Nullable url);

/// Lets `reader` see the connections that code for which `ours` says YES opens to a URL for which
/// `gateway` says YES. NO if there is nothing to hook. Call it once.
FOUNDATION_EXPORT BOOL CinderHookGateway(BOOL (^ours)(const void *caller), BOOL (^gateway)(NSURL *url), CinderGatewayReader *reader);

/// The reader of this app's Phoenix client. The first call puts it in place, and only connections
/// opened after that can be read. nil: there is nothing to hook, or, when `skipped`, the app died with
/// it and this start goes without.
FOUNDATION_EXPORT CinderGatewayReader *_Nullable CinderReadGateway(BOOL *_Nullable skipped);

NS_ASSUME_NONNULL_END
