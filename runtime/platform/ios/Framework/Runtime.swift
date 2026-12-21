import Foundation
import Combine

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
    private let context: PluginContext?
    private static let welcome = "Cinder.iOS.welcomeSeen"
    @Published public private(set) var welcomeSeen: Bool
    @Published public private(set) var active: [String] = []
    @Published public private(set) var error: String?
    @Published public internal(set) var messages = CinderMessagesState.drafts
    @Published public internal(set) var skipsLeft = 0
    @Published public internal(set) var rowLeftOut = false
    @Published public var changesMessages: Bool {
        didSet { PluginStore.setChangesMessages(changesMessages, defaults) }
    }
    @Published public var preferences: Preferences {
        didSet {
            if oldValue != preferences {
                configure()
                if error == nil, let data = try? JSONEncoder().encode(preferences) {
                    defaults.set(data, forKey: PluginStore.key)
                }
            }
        }
    }

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        welcomeSeen = defaults.bool(forKey: Self.welcome)
        preferences = PluginStore.load(defaults)
        changesMessages = PluginStore.changesMessages(defaults)
        do { context = try PluginContext() } catch PluginContext.Failure.plugins {
            context = nil
            error = "Cinder could not load its bundled plugins."
            return
        } catch {
            context = nil
            self.error = "Cinder could not start its JavaScript runtime."
            return
        }
        configure()
    }

    public func completeWelcome() {
        welcomeSeen = true
        defaults.set(true, forKey: Self.welcome)
    }

    private func configure() {
        guard let context else { return }
        do {
            active = try context.configure(preferences)
            error = nil
        } catch PluginContext.Failure.limits {
            active = []
            error = "Use up to 64 characters for the shortcut and 256 for the replacement."
        } catch {
            active = []
            self.error = "Plugin setup failed. Your saved settings are unchanged."
        }
    }

    public enum DraftError: Error { case unavailable, tooLong }

    public func transform(_ draft: String) throws -> String {
        guard draft.utf16.count <= 4000 else { throw DraftError.tooLong }
        guard error == nil, let context else { throw DraftError.unavailable }
        return try context.transform(draft)
    }
}
