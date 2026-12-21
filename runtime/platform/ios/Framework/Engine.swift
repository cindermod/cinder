import Foundation
import JavaScriptCore

/// The saved plugin settings. Every Cinder screen and hook in an app uses this one value.
enum PluginStore {
    static let key = "Cinder.iOS.plugins.v1"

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
    private var active = false

    @objc public override convenience init() { self.init(defaults: .standard) }
    public init(defaults: UserDefaults) { self.defaults = defaults }

    /// The text to send, or nil to send the original.
    @objc public func transform(_ text: String, channel: String) -> String? {
        lock.lock()
        defer { lock.unlock() }
        let preferences = PluginStore.load(defaults)
        guard preferences.textReplace || preferences.timestamps else { return nil }
        do {
            let context = try self.context ?? PluginContext()
            self.context = context
            if applied != preferences {
                active = false
                applied = preferences
                active = try !context.configure(preferences).isEmpty
            }
            return active ? try context.transform(text, channel: channel) : nil
        } catch { return nil }
    }
}
