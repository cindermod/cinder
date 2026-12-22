import Foundation

/// One host function, on the side of the system or of Discord's Phoenix client (docs/host-contract.md,
/// "How to add a host function"). The class name is the registration:
/// - `System/clipboard.swift`: `@objc(CinderSystem_clipboard) final class ...`
/// - `Phoenix/menu.message.m`: `@implementation CinderPhoenix_menu_message`, dots become underscores
///
/// It is made when its side starts and kept until that side is over.
@objc public protocol CinderFeature: NSObjectProtocol {
    init(host: CinderFeatureHost)

    /// What the runtime's half sends with `host.send(name, ...args)`. Called on Cinder's thread, so hop
    /// to the main thread for UI, without waiting for it. Only a system feature's result gets back.
    func receive(_ name: String, args: [Any]) -> Any?
}

/// What a feature can do. Any thread.
@objc public protocol CinderFeatureHost: NSObjectProtocol {
    /// Phoenix features start as "starting" and must call one of these. System features always work.
    func ready()
    func missing()

    /// Calls `from.<name>` of the runtime's half and waits for its result. nil when it fails or takes
    /// too long. Not from Cinder's own thread, and not while the main thread waits for you.
    func call(_ name: String, args: [Any]) -> Any?

    /// The same without waiting. Use it for everything that needs no answer.
    func post(_ name: String, args: [Any])

    /// After an answer `{"pending": n}`: `done` gets the final answer, or nil when none came in time.
    /// It is called once.
    func later(_ pending: NSNumber, done: @escaping (Any?) -> Void)

    /// A fixed word for diagnostics. Never anything from Discord.
    func report(_ word: String)
}
