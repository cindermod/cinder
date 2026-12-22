import Foundation

/// The saved settings, in the layout of desktop's settings.json:
/// `{"plugins": {"TextReplace": {"enabled": true, "stringRules": [...]}}}`.
/// Everything reads through to UserDefaults, so two of these with the same defaults always agree.
/// Any thread.
public final class SettingsStore: @unchecked Sendable {
    public static let key = "Cinder.settings"
    /// Cinder's own settings, not a plugin's.
    private static let changeMessages = "Cinder.iOS.changeMessages"

    let defaults: UserDefaults
    private let lock = NSLock()
    private var data: Data?
    private var root: [String: Any] = [:]
    private var changes = 1
    private var broken = false
    /// After every change made here, outside of the lock.
    var onSaved: (() -> Void)?

    public init(defaults: UserDefaults) {
        self.defaults = defaults
        if defaults.data(forKey: Self.key) == nil { moveOldSettings() }
    }

    /// Whether Cinder may change messages at all. On until the user switches it off.
    public var changesMessages: Bool {
        get { defaults.object(forKey: Self.changeMessages) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Self.changeMessages); onSaved?() }
    }
    /// Whether there are settings that can't be read. Then nothing is known about any plugin.
    var isBroken: Bool { lock.withLock { read(); return broken } }

    /// Grows with every change, also one that somebody else saved.
    var generation: Int { lock.withLock { read(); return changes } }

    func plugin(_ name: String) -> [String: Any]? {
        lock.withLock { read(); return (root["plugins"] as? [String: Any])?[name] as? [String: Any] }
    }
    func value(_ plugin: String, _ key: String) -> Any? { self.plugin(plugin)?[key] }

    func set(_ plugin: String, _ key: String, _ value: Any) {
        lock.withLock {
            read()
            var plugins = root["plugins"] as? [String: Any] ?? [:]
            var settings = plugins[plugin] as? [String: Any] ?? [:]
            settings[key] = value
            plugins[plugin] = settings
            root["plugins"] = plugins
            save()
        }
        onSaved?()
    }

    func isOn(_ plugin: String, byDefault: Bool) -> Bool { value(plugin, "enabled") as? Bool ?? byDefault }

    /// There are settings, but nobody can read them. Then a plugin that protects something counts as on.
    var isBroken: Bool { lock.withLock { read(); return broken } }

    private func read() {
        let now = defaults.data(forKey: Self.key)
        guard now != data else { return }
        data = now
        let saved = now.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        broken = now != nil && saved == nil
        root = saved ?? [:]
        changes += 1
    }

    private func save() {
        guard let new = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return }
        data = new
        broken = false
        changes += 1
        defaults.set(new, forKey: Self.key)
    }

    /// Before Cinder ran the normal plugin files, iOS had two plugins with settings of their own. They
    /// stay where they were, so an older version still finds them.
    private struct Old: Codable { var textReplace = false, timestamps = false, find = "", replace = "" }
    private func moveOldSettings() {
        guard let saved = defaults.data(forKey: "Cinder.iOS.plugins.v1"),
              let old = try? JSONDecoder().decode(Old.self, from: saved) else { return }
        set("TextReplace", "enabled", old.textReplace)
        set("SendTimestamps", "enabled", old.timestamps)
        if !old.find.isEmpty { shortcut = (old.find, old.replace) }
    }

    /// The first rule of TextReplace, for the keyboard and the drafts. The replacement was always plain
    /// text there, and "$" has a meaning in a rule.
    public var shortcut: (find: String, replace: String)? {
        get {
            guard let rule = (value("TextReplace", "stringRules") as? [[String: Any]])?.first(where: { $0["find"] as? String != "" }),
                  let find = rule["find"] as? String, let replace = rule["replace"] as? String else { return nil }
            return (find, replace.replacingOccurrences(of: "$$", with: "$"))
        }
        set {
            guard let newValue else { return }
            var rules = value("TextReplace", "stringRules") as? [[String: Any]] ?? []
            let index = rules.firstIndex { $0["find"] as? String != "" }
            var rule = index.map { rules[$0] } ?? ["id": "shortcut", "name": "Shortcut", "onlyIfIncludes": ""]
            rule["find"] = newValue.find
            rule["replace"] = newValue.replace.replacingOccurrences(of: "$", with: "$$")
            if let index { rules[index] = rule } else { rules.insert(rule, at: 0) }
            set("TextReplace", "stringRules", rules)
        }
    }
}
