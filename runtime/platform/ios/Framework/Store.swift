import Foundation

/// The saved settings, in the layout of desktop's settings.json:
/// `{"plugins": {"TextReplace": {"enabled": true, "stringRules": [...]}}}`.
/// Everything reads through to UserDefaults, so two of these with the same defaults always agree. Settings
/// with `secret: true` are in the keychain instead, never here. Any thread.
///
/// The system can start the app after a reboot, before the user has unlocked the phone once. Then the saved
/// settings look as if there were none, and whoever saves something writes over them. So until `isLocked` says
/// no, this has no settings and takes none.
public final class SettingsStore: @unchecked Sendable {
    public static let key = "Cinder.settings"
    /// Cinder's own settings, not a plugin's.
    private static let changeMessages = "Cinder.iOS.changeMessages"
    static let welcome = "Cinder.iOS.welcomeSeen"
    /// Before this one.
    private static let old = "Cinder.iOS.plugins.v1"
    /// Set with the first secret of this installation. The keychain can still have those of one that was deleted.
    private static let hasSecrets = "Cinder.iOS.secrets"
    /// The names of secrets that were changed or cleared when the keychain didn't take it. It may still have the
    /// value before that one, which is never used again and is deleted as soon as that works.
    private static let outdatedSecrets = "Cinder.iOS.secretsOutdated"
    /// There while a reset runs. If the app ends meanwhile, the next start finishes it (CinderHost).
    static let forgetting = "Cinder.iOS.forgetting"

    let defaults: UserDefaults
    private let lock = NSLock()
    private var data: Data?
    private var root: [String: Any] = [:]
    private var changes = 1
    private let secrets: SecretStore, secretKeys: [String: Set<String>]
    private var unsaved: [String: String] = [:]   // secrets that the keychain didn't take: until the app closes
    /// Gets every secret that is read or written, for the log to leave out.
    var onSecret: ((String) -> Void)?
    private var broken = false
    /// After every change made here, outside of the lock.
    var onSaved: (() -> Void)?
    private let isLocked: () -> Bool
    private var locked = false

    public convenience init(defaults: UserDefaults) { self.init(defaults: defaults, secrets: Keychain()) }

    init(defaults: UserDefaults, secrets: SecretStore, secretKeys: [String: Set<String>] = Bundled.secrets, isLocked: @escaping () -> Bool = { false }) {
        self.defaults = defaults
        self.secrets = secrets
        self.secretKeys = secretKeys
        self.isLocked = isLocked
        locked = isLocked()
        if !locked { tidy() }
    }
    /// What has to be done once, with the settings at hand.
    private func tidy() {
        if defaults.data(forKey: Self.key) == nil { moveOldSettings() }
        // Moved, now or earlier: then they must not be moved again.
        if lock.withLock({ read(); return !root.isEmpty }) { defaults.removeObject(forKey: Self.old) }
        lock.withLock { for account in outdated where secrets.set(account, nil) { outdated.remove(account) } }
    }
    private var outdated: Set<String> {
        get { Set(defaults.stringArray(forKey: Self.outdatedSecrets) ?? []) }
        set {
            if newValue.isEmpty { defaults.removeObject(forKey: Self.outdatedSecrets) } else { defaults.set(newValue.sorted(), forKey: Self.outdatedSecrets) }
        }
    }

    /// Whether Cinder may change messages at all. On until the user switches it off.
    public var changesMessages: Bool {
        get { defaults.object(forKey: Self.changeMessages) as? Bool ?? true }
        set { if !stillLocked { defaults.set(newValue, forKey: Self.changeMessages); onSaved?() } }
    }

    /// Whether the phone hasn't been unlocked since it started.
    var stillLocked: Bool {
        let was = lock.withLock { () -> Bool in
            guard locked else { return false }
            locked = isLocked()
            if !locked { defaults.synchronize(); changes += 1 }
            return true
        }
        guard was else { return false }
        if lock.withLock({ locked }) { return true }
        tidy()
        onSaved?()
        return false
    }

    /// Grows with every change, also one that somebody else saved.
    var generation: Int { _ = stillLocked; return lock.withLock { read(); return changes } }

    /// Without its secrets, so nothing that saves or shows all of a plugin's settings has them.
    func plugin(_ name: String) -> [String: Any]? {
        if stillLocked { return nil }
        return lock.withLock { read(); return ((root["plugins"] as? [String: Any])?[name] as? [String: Any])?.filter { !isSecret(name, $0.key) } }
    }
    func value(_ plugin: String, _ key: String) -> Any? {
        if stillLocked { return nil }
        guard isSecret(plugin, key) else { return self.plugin(plugin)?[key] }
        let text = lock.withLock { () -> String? in
            read()
            let account = Self.account(plugin, key)
            if let text = unsaved[account] { return text }
            return defaults.bool(forKey: Self.hasSecrets) && !outdated.contains(account) ? secrets.value(account) : nil
        }
        if let text { onSecret?(text) }
        return text
    }

    func isSecret(_ plugin: String, _ key: String) -> Bool { secretKeys[plugin]?.contains(key) == true }
    private static func account(_ plugin: String, _ key: String) -> String { plugin + "." + key }
    enum SecretState {
        case kept         // the keychain has it, or there is none
        case notSaved     // it is only in memory
        case notDeleted   // it was cleared, but the keychain may still have it
    }
    func secretState(_ plugin: String, _ key: String) -> SecretState {
        lock.withLock {
            let account = Self.account(plugin, key)
            return unsaved[account]?.isEmpty == false ? .notSaved : outdated.contains(account) ? .notDeleted : .kept
        }
    }

    /// Inside the lock. Only a text can be one; anything else deletes it.
    private func keep(_ plugin: String, _ key: String, _ value: Any) -> Bool {
        let account = Self.account(plugin, key), text = (value as? String).flatMap { $0.isEmpty ? nil : $0 }
        if !defaults.bool(forKey: Self.hasSecrets) {
            if text == nil { unsaved[account] = nil; return true }
            guard secrets.removeAll() else { return false }
            defaults.set(true, forKey: Self.hasSecrets)
        }
        guard secrets.set(account, text), secrets.value(account) == text else {
            outdated.insert(account)
            return false
        }
        unsaved[account] = nil
        outdated.remove(account)
        return true
    }

    /// Secrets that are in the plain settings, from before they were secret. Each one is deleted there once
    /// the keychain has it.
    private func moveSecrets() {
        guard var plugins = root["plugins"] as? [String: Any] else { return }
        var moved = false
        for (plugin, keys) in secretKeys {
            guard var settings = plugins[plugin] as? [String: Any] else { continue }
            for key in keys {
                guard let value = settings[key] else { continue }
                if let text = value as? String { onSecret?(text) }
                guard keep(plugin, key, value) else { unsaved[Self.account(plugin, key)] = value as? String; continue }
                settings[key] = nil
                moved = true
            }
            plugins[plugin] = settings
        }
        if moved { root["plugins"] = plugins; save() }
    }

    /// The names of everything Cinder has in the defaults and in the keychain. What can't be looked at counts as there.
    var stored: [String] {
        // "Cinder.test." is given at launch, not stored.
        defaults.dictionaryRepresentation().keys.filter { $0.hasPrefix("Cinder.") && !$0.hasPrefix("Cinder.test.") && $0 != Self.forgetting }.sorted()
            + (secrets.accounts?.map { "keychain: " + $0 }.sorted() ?? ["keychain"])
    }
    /// Deletes all of that. `stored` says whether it worked.
    static func wipe(_ defaults: UserDefaults, _ secrets: SecretStore) {
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix("Cinder.") && key != forgetting { defaults.removeObject(forKey: key) }
        _ = secrets.removeAll()
    }
    func forget() {
        lock.withLock {
            Self.wipe(defaults, secrets)
            root = [:]
            data = nil
            unsaved = [:]
            broken = false
            changes += 1
        }
        onSaved?()
    }

    func set(_ plugin: String, _ key: String, _ value: Any) {
        if stillLocked { return }
        if isSecret(plugin, key), let text = value as? String { onSecret?(text) }
        lock.withLock {
            read()
            if isSecret(plugin, key) {
                if !keep(plugin, key, value) { unsaved[Self.account(plugin, key)] = value as? String ?? "" }
                changes += 1
                guard ((root["plugins"] as? [String: Any])?[plugin] as? [String: Any])?[key] != nil else { return }
            }
            var plugins = root["plugins"] as? [String: Any] ?? [:]
            var settings = plugins[plugin] as? [String: Any] ?? [:]
            settings[key] = isSecret(plugin, key) ? nil : value
            plugins[plugin] = settings
            root["plugins"] = plugins
            save()
        }
        onSaved?()
    }

    func isOn(_ plugin: String, byDefault: Bool) -> Bool { value(plugin, "enabled") as? Bool ?? byDefault }

    /// There are settings, but nobody can read them. Then a plugin that protects something counts as on.
    var isBroken: Bool { stillLocked || lock.withLock { read(); return broken } }

    private func read() {
        let now = defaults.data(forKey: Self.key)
        guard now != data else { return }
        data = now
        let saved = now.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        broken = now != nil && saved == nil
        root = saved ?? [:]
        changes += 1
        moveSecrets()
    }

    private func save() {
        guard let new = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return }
        data = new
        broken = false
        changes += 1
        defaults.set(new, forKey: Self.key)
    }

    /// Before Cinder ran the normal plugin files, iOS had two plugins with settings of their own.
    private struct Old: Codable { var textReplace = false, timestamps = false, find = "", replace = "" }
    private func moveOldSettings() {
        guard let saved = defaults.data(forKey: Self.old),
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
