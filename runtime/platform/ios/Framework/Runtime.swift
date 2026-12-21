import Foundation
import Combine
import JavaScriptCore

/// Only explicitly submitted drafts enter the JS context. No account data or message history.
@MainActor public final class CinderRuntime: ObservableObject {
    public struct Preferences: Codable, Equatable {
        public var textReplace = false
        public var timestamps = false
        public var find = "/brb"
        public var replace = "be right back"
        public init() {}
    }

    private let defaults: UserDefaults
    private let context = JSContext()
    private static let key = "Cinder.iOS.plugins.v1"
    private static let welcome = "Cinder.iOS.welcomeSeen"
    @Published public private(set) var welcomeSeen: Bool
    @Published public private(set) var active: [String] = []
    @Published public private(set) var error: String?
    @Published public var preferences: Preferences {
        didSet {
            if oldValue != preferences {
                configure()
                if error == nil, let data = try? JSONEncoder().encode(preferences) {
                    defaults.set(data, forKey: Self.key)
                }
            }
        }
    }

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        welcomeSeen = defaults.bool(forKey: Self.welcome)
        preferences = defaults.data(forKey: Self.key).flatMap {
            try? JSONDecoder().decode(Preferences.self, from: $0)
        } ?? Preferences()
        guard let context, let data = Data(base64Encoded: PluginSource.base64),
              let script = String(data: data, encoding: .utf8) else {
            error = "Cinder could not load its bundled plugins."
            return
        }
        context.evaluateScript(script)
        guard context.exception == nil else {
            error = "Cinder could not start its JavaScript runtime."
            return
        }
        configure()
    }

    public func completeWelcome() {
        welcomeSeen = true
        defaults.set(true, forKey: Self.welcome)
    }

    private func configure() {
        guard preferences.find.utf16.count <= 64, preferences.replace.utf16.count <= 256 else {
            active = []
            error = "Use up to 64 characters for the shortcut and 256 for the replacement."
            return
        }
        let options: [String: Any] = [
            "textReplace": preferences.textReplace, "timestamps": preferences.timestamps,
            "find": preferences.find, "replace": preferences.replace
        ]
        guard let context, let api = context.objectForKeyedSubscript("CinderMobile"),
              let result = api.invokeMethod("configure", withArguments: [options]),
              context.exception == nil, let names = result.toArray() as? [String] else {
            active = []
            error = "Plugin setup failed. Your saved settings are unchanged."
            return
        }
        active = names
        error = nil
    }

    public enum DraftError: Error { case unavailable, tooLong }

    public func transform(_ draft: String) throws -> String {
        guard draft.utf16.count <= 4000 else { throw DraftError.tooLong }
        guard error == nil, let context, let api = context.objectForKeyedSubscript("CinderMobile"),
              let value = api.invokeMethod("transform", withArguments: [draft]),
              context.exception == nil, value.isString, let output = value.toString() else {
            throw DraftError.unavailable
        }
        guard output.utf16.count <= 4000 else { throw DraftError.tooLong }
        return output
    }
}
