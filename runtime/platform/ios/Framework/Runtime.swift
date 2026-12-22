import Foundation
import Combine

/// What Cinder's screens show and change. All of it is in the settings store, so every screen, the
/// runtime and the hooks agree.
@MainActor public final class CinderRuntime: ObservableObject {
    /// The two plugins the keyboard and the drafts offer, in short.
    public struct Preferences: Equatable {
        public var textReplace = false
        public var timestamps = false
        public var find = "/brb"
        public var replace = "be right back"
        public init() {}
    }

    let host: CinderHost
    nonisolated static let welcome = SettingsStore.welcome
    @Published public private(set) var welcomeSeen: Bool
    @Published var status: [String: CinderHost.Status] = [:]
    @Published var trees: [String: TreeNode] = [:]
    @Published public internal(set) var messages = CinderMessagesState.drafts
    @Published public internal(set) var skipsLeft = 0
    @Published public internal(set) var rowLeftOut = false
    private var drafts = 0

    public init(host: CinderHost) {
        self.host = host
        welcomeSeen = host.store.defaults.bool(forKey: Self.welcome)
        host.onChange = { [weak self] in Task { @MainActor in self?.refresh() } }
        host.onTree = { [weak self] slot, tree in
            let node = tree.isEmpty ? nil : try? JSONDecoder().decode(TreeNode.self, from: Data(tree.utf8))
            Task { @MainActor in self?.trees[slot] = node }
        }
    }
    public convenience init(defaults: UserDefaults = .standard) { self.init(host: CinderHost(defaults: defaults)) }

    private var store: SettingsStore { host.store }

    public func completeWelcome() {
        welcomeSeen = true
        store.defaults.set(true, forKey: Self.welcome)
    }

    public var changesMessages: Bool {
        get { store.changesMessages }
        set { objectWillChange.send(); store.changesMessages = newValue }
    }

    /// Deletes everything Cinder has stored. nil: not asked yet or still at it. False: something is still there.
    @Published var forgot: Bool?
    func forget() {
        forgot = nil
        host.forget { gone in
            Task { @MainActor [weak self] in
                Pictures.forget()
                self?.trees = [:]
                self?.welcomeSeen = false
                self?.forgot = gone
                self?.refresh()
            }
        }
    }

    // MARK: plugins

    /// Everything but what is only there for desktop to update itself.
    var plugins: [Bundled.Plugin] { Self.shown }
    private static let shown = Bundled.info.plugins.filter { !$0.hidden }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }

    /// Asks the runtime what the plugins can do here now. It starts with the first question.
    public func refresh() {
        host.status { status in Task { @MainActor [weak self] in self?.status = status } }
    }

    func isOn(_ plugin: Bundled.Plugin) -> Bool { !host.crashes.isOff(plugin: plugin.name) && host.isOn(plugin) }
    func setOn(_ plugin: String, _ on: Bool) {
        host.crashes.switched(plugin, on: on)
        set(plugin, "enabled", on)
    }

    /// What is off because Discord closed, and why.
    var crashLines: [Crashes.Line] { host.crashes.lines }
    func crashLine(_ plugin: String) -> String? { crashLines.first { $0.isPlugin && $0.name == plugin }?.text }
    /// Features come back with the next start of Discord, plugins at once.
    func tryAgain() {
        objectWillChange.send()
        host.crashes.tryAgain()
        host.changed("", "enabled")
        refresh()
    }
    func title(ofFeature id: String) -> String { (Bundled.info.names[id] ?? "A change inside Discord").capitalizedFirst }

    func value(_ plugin: String, _ option: Bundled.Plugin.Option) -> Any? { store.value(plugin, option.key) ?? option.default?.value }
    func isSecret(_ plugin: String, _ key: String) -> Bool { store.isSecret(plugin, key) }
    func secretState(_ plugin: String, _ key: String) -> SettingsStore.SecretState { store.secretState(plugin, key) }
    func set(_ plugin: String, _ key: String, _ value: Any) {
        objectWillChange.send()
        store.set(plugin, key, value)
        host.changed(plugin, key)
    }

    /// What a page says about the parts this phone doesn't have, and about what another plugin decides.
    func notes(_ plugin: Bundled.Plugin) -> [String] {
        guard let status = status[plugin.name] else { return [] }
        if status.state == "never" { return ["Not available on this platform. " + (plugin.leftOut ?? "")] }
        let crashed = Set(host.crashes.offFeatures), gone = status.missing + status.without
        let phoenix = host.isPhoenix, notYet = "Not on Cinder yet in the new Discord: "
        // One that protects something says what it can't do here, not which part is missing.
        if phoenix, status.state == "no", !plugin.protectsMessages, let what = plugin.protects?.first.flatMap({ Self.cant[$0] }) { return [notYet + what] + (status.notes ?? []) }
        return gone.map { id in
            if phoenix, !crashed.contains(id), host.reason(id) == nil { return notYet + (Bundled.info.names[id] ?? "a change inside Discord") }
            if crashed.contains(id) { return "Off after a crash: " + (Bundled.info.names[id] ?? "a change inside Discord") }
            return host.reason(id) ?? "Not available on this platform: " + (Bundled.info.names[id] ?? "a change inside Discord")
        } + plugin.uses.filter { !gone.contains($0) }.compactMap(host.reason) + (status.notes ?? [])
    }
    private static let cant = ["typing": "typing can’t be hidden here", "tracking": "Discord’s tracking can’t be stopped here", "activities": "activities can’t be hidden here"]
    /// What the page of a plugin that protects something says when it can't do that. nil: it can, or it is off.
    func protectionLine(_ plugin: Bundled.Plugin) -> String? {
        if host.protectsNothing(plugin) { return "D" + host.nothing(plugin) }
        if plugin.protectsMessages, !host.changesMessages, host.isOn(plugin.name) { return "“Change my messages” is off, so it doesn’t protect anything." }
        return !isAvailable(plugin) && host.holds(plugin) ? "It is on, but it can’t work right now. What it protects isn’t sent without asking you." : nil
    }
    /// Such a switch shows what is saved, and works: the user decides about it although the plugin does nothing here.
    func isTheUsers(_ plugin: Bundled.Plugin) -> Bool { host.protectsNothing(plugin) || !isAvailable(plugin) && host.holds(plugin) }
    func isAvailable(_ plugin: Bundled.Plugin) -> Bool { status[plugin.name].map { $0.state == "yes" } ?? (plugin.leftOut == nil) }

    /// How many plugins run.
    public var active: [String] { status.filter(\.value.started).keys.sorted() }

    /// A plugin's own elements are made only while its page is open.
    func open(_ plugin: String, _ open: Bool) { tell("expanded", [plugin, open]) }
    func tap(_ id: Int) { tell("click", [id]) }
    func type(_ id: String, _ text: String) { tell("input", [id, text]) }
    private func tell(_ name: String, _ args: [Any]) {
        host.status { _ in }   // the page also works with every plugin off
        host.tell(0, "settings.component", name, JSON.text(args) ?? "[]")
    }

    // MARK: drafts

    public var preferences: Preferences {
        get {
            var p = Preferences()
            p.textReplace = store.isOn("TextReplace", byDefault: false)
            p.timestamps = store.isOn("SendTimestamps", byDefault: false)
            if let shortcut = store.shortcut { (p.find, p.replace) = shortcut }
            return p
        }
        set {
            let old = preferences
            if store.shortcut == nil || (old.find, old.replace) != (newValue.find, newValue.replace) {
                objectWillChange.send()
                store.shortcut = (newValue.find, newValue.replace)
                host.changed("TextReplace", "stringRules")
            }
            if old.textReplace != newValue.textReplace { setOn("TextReplace", newValue.textReplace) }
            if old.timestamps != newValue.timestamps { setOn("SendTimestamps", newValue.timestamps) }
        }
    }

    public enum DraftError: Error { case tooLong }

    /// The draft as the plugins that are on would send it. Only outside Discord.
    public func transform(_ draft: String) throws -> String {
        guard draft.utf16.count <= 4000 else { throw DraftError.tooLong }
        if drafts == 0 {
            drafts = host.connect("drafts", features: ["message.send"]) { _, _, _ in }
            host.state(drafts, "message.send", "yes")
        }
        return host.message(drafts, text: draft, channel: "0")?.text ?? draft
    }
}

extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

extension CinderHost {
    /// A message with only a text, for a client that has no more: what to send instead, or that a plugin
    /// has cancelled it. nil: leave it as it is.
    func message(_ session: Int, text: String, channel: String, edited: String? = nil) -> (text: String?, cancelled: Bool)? {
        let new: [String: Any] = ["kind": "send", "channelId": channel, "body": ["content": text, "tts": false]]
        let edit: [String: Any] = ["kind": "edit", "channelId": channel, "messageId": edited ?? "", "body": ["content": text]]
        guard !text.isEmpty, let args = JSON.text([edited == nil ? new : edit]),
              let out = ask(session, "message.send", "message", args).flatMap(JSON.value) as? [String: Any] else { return nil }
        if out["cancel"] as? Bool == true { return (nil, true) }
        return ((out["body"] as? [String: Any])?["content"] as? String).map { ($0, false) }
    }

    /// For tests: what a client without the rest of a message sends instead, or nil for the original.
    func phoenixMessage(_ session: Int, _ text: String, _ channel: String) -> String? { message(session, text: text, channel: channel)?.text }
}
