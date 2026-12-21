import Foundation
import JavaScriptCore

/// The saved plugin settings. Every Cinder screen and hook in an app uses this one value.
enum PluginStore {
    static let key = "Cinder.iOS.plugins.v1"
    private static let messages = "Cinder.iOS.changeMessages"
    /// Discord's limit for an account, or for one with Nitro.
    static let messageLimit = 2000, nitroMessageLimit = 4000

    /// Whether Cinder may change messages at all. On until the user switches it off.
    static func changesMessages(_ defaults: UserDefaults) -> Bool { defaults.object(forKey: messages) as? Bool ?? true }
    static func setChangesMessages(_ on: Bool, _ defaults: UserDefaults) { defaults.set(on, forKey: messages) }

    static func load(_ defaults: UserDefaults) -> CinderRuntime.Preferences {
        defaults.data(forKey: key).flatMap {
            try? JSONDecoder().decode(CinderRuntime.Preferences.self, from: $0)
        } ?? CinderRuntime.Preferences()
    }
}

/// One JavaScript context with the shared plugin runtime. Not thread safe by itself.
final class PluginContext {
    enum Failure: Error { case plugins, runtime, limits, setup }
    private let context: JSContext
    private let api: JSValue

    init() throws {
        guard let context = JSContext(), let data = Data(base64Encoded: PluginSource.base64),
              let script = String(data: data, encoding: .utf8) else { throw Failure.plugins }
        context.evaluateScript(script)
        guard context.exception == nil, let api = context.objectForKeyedSubscript("CinderMobile"),
              api.isObject else { throw Failure.runtime }
        self.context = context
        self.api = api
    }

    /// Returns the names of the plugins that are running.
    func configure(_ preferences: CinderRuntime.Preferences) throws -> [String] {
        guard preferences.find.utf16.count <= 64, preferences.replace.utf16.count <= 256 else { throw Failure.limits }
        context.exception = nil
        let options: [String: Any] = [
            "textReplace": preferences.textReplace, "timestamps": preferences.timestamps,
            "find": preferences.find, "replace": preferences.replace
        ]
        guard let result = api.invokeMethod("configure", withArguments: [options]),
              context.exception == nil, let names = result.toArray() as? [String] else { throw Failure.setup }
        return names
    }

    func transform(_ text: String, channel: String = "") throws -> String {
        guard text.utf16.count <= 4000 else { throw CinderRuntime.DraftError.tooLong }
        context.exception = nil
        guard let value = api.invokeMethod("transform", withArguments: [text, channel]),
              context.exception == nil, value.isString, let output = value.toString() else {
            throw CinderRuntime.DraftError.unavailable
        }
        guard output.utf16.count <= 4000 else { throw CinderRuntime.DraftError.tooLong }
        return output
    }
}

/// Applies the plugins to messages, from any thread. It reads the settings each time, so a change
/// in Cinder's settings counts from the next message.
@objc(CinderMessages)
public final class CinderMessages: NSObject {
    private let defaults: UserDefaults
    private let lock = NSLock()
    private var context: PluginContext?
    private var applied: CinderRuntime.Preferences?
    private var running: [String] = []

    @objc public override convenience init() { self.init(defaults: .standard) }
    public init(defaults: UserDefaults) { self.defaults = defaults }

    /// The user's switch. A loader reads it at launch and leaves the hook out when it is off.
    @objc public static var isOn: Bool { PluginStore.changesMessages(.standard) }

    /// The plugins that are on, by name.
    @objc public var plugins: [String] { lock.withLock { running } }

    /// Starts the engine with the saved settings, so the first message doesn't wait for it.
    @objc public func prepare() -> String { run(nil, channel: "").outcome }

    /// The text to send, or nil to send the original.
    @objc public func transform(_ text: String, channel: String) -> String? { run(text, channel: channel).text }

    /// As `transform`, and reports one fixed word: off, ready, same, changed, why the result can't be
    /// sent (empty, too-long), or what failed (engine, limits, setup, plugin). It never contains
    /// anything from the message.
    @objc public func transform(_ text: String, channel: String, outcome: (String) -> Void) -> String? {
        let result = run(text, channel: channel)
        outcome(result.outcome)
        return result.text
    }

    private func run(_ text: String?, channel: String) -> (text: String?, outcome: String) {
        lock.lock()
        defer { lock.unlock() }
        let preferences = PluginStore.load(defaults)
        guard PluginStore.changesMessages(defaults), preferences.textReplace || preferences.timestamps else { running = []; return (nil, "off") }
        do {
            let context = try self.context ?? PluginContext()
            self.context = context
            if applied != preferences {
                applied = nil
                running = []
                running = try context.configure(preferences)
                applied = preferences
            }
            guard let text else { return (nil, "ready") }
            let output = try context.transform(text, channel: channel)
            if output == text { return (nil, "same") }
            // Discord has checked what the user typed, not this. It refuses an empty message and one over
            // the account's limit; a longer original shows that the account has the higher one.
            if output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return (nil, "empty") }
            let limit = text.utf16.count > PluginStore.messageLimit ? PluginStore.nitroMessageLimit : PluginStore.messageLimit
            return output.utf16.count > limit ? (nil, "too-long") : (output, "changed")
        } catch PluginContext.Failure.limits { return (nil, "limits")
        } catch PluginContext.Failure.setup { return (nil, "setup")
        } catch is PluginContext.Failure { return (nil, "engine")
        } catch CinderRuntime.DraftError.tooLong { return (nil, "too-long")
        } catch { return (nil, "plugin") }
    }
}
