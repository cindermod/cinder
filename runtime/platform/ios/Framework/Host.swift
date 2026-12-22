import Foundation
import JavaScriptCore
import MachO

/// What build.mjs made (runtime/host), linked into this framework by bundle.mjs and project.yml: a
/// length, JSON with where each module is, and the modules. It is read from the file when needed.
enum Bundled {
    struct Plugin: Decodable {
        struct Option: Decodable {
            struct Value: Decodable { let label: String; let value: JSON }
            let key: String, type: Int, description: String
            let `default`: JSON?, options: [Value]?, multiline: Bool?, markers: [Double]?
        }
        /// A feature it needs, or several, where one of them is enough.
        struct Need: Decodable, Equatable {
            let oneOf: [String]
            init(from decoder: Decoder) throws {
                let c = try decoder.singleValueContainer()
                if let id = try? c.decode(String.self) { oneOf = [id] } else { oneOf = try c.decode([String].self) }
            }
        }
        let folder: String, name: String, description: String, authors: [String]
        let enabledByDefault: Bool, required: Bool, hidden: Bool
        let needs: [Need], also: [String]
        func works(_ exists: (String) -> Bool) -> Bool { needs.allSatisfy { $0.oneOf.contains(where: exists) } }
        func needs(_ feature: String) -> Bool { needs.contains { $0.oneOf.contains(feature) } }
        var uses: [String] { needs.flatMap(\.oneOf) + also }
        /// Why it isn't on phones. Not there for one that is.
        let leftOut: String?
        let options: [Option]
        let hides: [String]?
        let secrets: [String]?   // the options that are
        let keeps: Bool?         // saves lists or data of its own
        /// Words of contract.json. "file names" is about a message with files, "message text" about any.
        let protects: [String]?
        var protectsText: Bool { protects?.contains("message text") == true }
        var protectsMessages: Bool { protectsText || protects?.contains("file names") == true }

        /// What waits, or isn't sent, when the plugin is on and can't do its work. Not for a client in which nothing waits.
        var protectsLine: String? {
            guard let protects, !protects.isEmpty else { return nil }
            return "Protects: " + protects.joined(separator: ", ")
        }
        /// Which of Discord's own rows it can hide in a menu. The menu itself doesn't say so.
        var hidesLine: String? {
            guard let hides, !hides.isEmpty else { return nil }
            return "This plugin hides: " + hides.map { $0.replacingOccurrences(of: "-", with: " ") }.joined(separator: ", ")
        }
    }
    struct Info: Decodable { let plugins: [Plugin]; let names: [String: String]; let features: [String] }
    private struct File: Decodable { let info: Info; let index: [String: [Int]] }

    private static let all: (file: File, header: Data, modules: Data) = {
        var size: UInt = 0
        let image = #dsohandle.assumingMemoryBound(to: mach_header_64.self)
        guard let start = getsectiondata(image, "__TEXT", "__cinder", &size) else { fatalError("Cinder was built without its plugins") }
        let data = Data(bytesNoCopy: start, count: Int(size), deallocator: .none)
        let length = data.prefix(4).enumerated().reduce(0) { $0 | Int($1.element) << (8 * $1.offset) }
        let header = data.subdata(in: 4..<4 + length)
        guard let file = try? JSONDecoder().decode(File.self, from: header) else { fatalError("Cinder's plugins can't be read") }
        return (file, header, data.dropFirst(4 + length))
    }()

    static var info: Info { all.file.info }
    static let secrets: [String: Set<String>] = Dictionary(uniqueKeysWithValues: info.plugins.map { ($0.name, Set($0.secrets ?? [])) })
    /// As text, for the runtime.
    static var header: String { String(decoding: all.header, as: UTF8.self) }
    static func source(_ name: String) -> String? {
        guard let at = all.file.index[name] else { return nil }
        let start = all.modules.startIndex + at[0]
        return String(decoding: all.modules[start..<start + at[1]], as: UTF8.self)
    }
}

/// Any JSON value, as JSONSerialization has it.
struct JSON: Decodable {
    let value: Any
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { value = NSNull() }
        else if let v = try? c.decode(Bool.self) { value = v }
        else if let v = try? c.decode(Double.self) { value = v }
        else if let v = try? c.decode(String.self) { value = v }
        else if let v = try? c.decode([JSON].self) { value = v.map(\.value) }
        else { value = try c.decode([String: JSON].self).mapValues(\.value) }
    }

    static func text(_ value: Any) -> String? {
        (try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])).map { String(decoding: $0, as: UTF8.self) }
    }
    static func value(_ text: String) -> Any? { try? JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed]) }
}

/// Whether a plugin that is on protects something in messages.
@objc public enum CinderProtection: Int { case no, yes, unknown }
/// Whether nothing at all is held back: in this start, or with this version of Discord.
@objc public enum CinderUnheld: Int { case no, thisStart, thisDiscord }

/// The runtime (cinder.js and the plugins that are on) and its link to the rest of the app. It starts
/// with the first call that needs it. Any thread; runtime/host/kernel.mjs has the other half.
@objc(CinderHost)
public final class CinderHost: NSObject, @unchecked Sendable {
    /// Discord gets its original after this.
    static let patience: TimeInterval = 5

    @objc public static let shared = CinderHost(defaults: .standard, trail: Trail(file: trailFile))
    static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Cinder")
    private static let trailFile = folder.appendingPathComponent("running")
    /// Everything stored was deleted (forget). Whoever keeps something of its own starts anew. Any thread.
    @objc public static let forgot = Notification.Name("CinderForgot")
    public let store: SettingsStore
    /// What is running now, and what the last start's end means.
    let trail: Trail
    public let crashes: Crashes
    /// What plugins print. The system's log never gets it.
    let log: CinderLog
    private let folder: URL
    /// The plugins' own data (@api/DataStore), a file next to the app's other data.
    private var dataFile: URL { folder.appendingPathComponent("datastore.json") }

    /// Fixed words about what happened, never anything from Discord.
    @objc public var onReport: ((String) -> Void)?
    /// Opens a link outside the app. Not there in an app extension.
    @objc public var openLink: ((URL) -> Void)?
    /// Shows a web page in a browser view inside the app.
    @objc public var openPage: ((URL) -> Void)?
    /// Shows a screen (a UIViewController) of a system feature above what is there. false when there is nothing to show it on.
    @objc public var present: ((NSObject) -> Bool)?
    /// What the plugins can do here changed. Any thread.
    var onChange: (() -> Void)?
    /// An element tree for the settings, by its place. "" when it is gone. Any thread.
    var onTree: ((String, String) -> Void)?

    private struct Client {
        let name: String, features: [String]
        var states: [String: String] = [:]
        let receive: (String, String, String) -> Void
    }
    private let thread = EngineThread(name: "Cinder")
    private let lock = NSLock()
    private var clients: [Int: Client] = [:], lastSession = 0, live = false, phoenix = false, gone = CinderUnheld.no
    private var isLive: Bool { lock.withLock { live } }
    // Only on Cinder's thread:
    private var context: JSContext?, phone: JSValue?, kernel: JSValue?
    private var system: [String: CinderFeature] = [:]
    private var engine = 0   // grows when the runtime starts again: answers for the one before are dropped

    public convenience init(defaults: UserDefaults) { self.init(defaults: defaults, trail: Trail(file: nil)) }

    init(defaults: UserDefaults, trail: Trail, secrets: SecretStore = Keychain(), folder: URL = CinderHost.folder,
         log: CinderLog = CinderLog(names: Set(Bundled.info.plugins.map(\.name) + Bundled.info.features))) {
        // The trail's file is there from the first start on, and like the settings it can be read after the first unlock.
        let running = folder.appendingPathComponent("running").path
        let isLocked = { () -> Bool in
            let file = open(running, O_RDONLY)
            if file >= 0 { close(file); return false }
            return errno == EPERM   // what a file that is still encrypted says
        }
        // A reset that was cut off. What is left of it must not come back.
        let resets = !isLocked() && defaults.bool(forKey: SettingsStore.forgetting)
        if resets {
            SettingsStore.wipe(defaults, secrets)
            Self.empty(folder)
            defaults.removeObject(forKey: SettingsStore.forgetting)
        }
        let store = SettingsStore(defaults: defaults, secrets: secrets, isLocked: isLocked)
        store.onSecret = { log.hide($0) }
        self.store = store
        startedLocked = store.stillLocked
        Self.keepOutOfBackups(folder)
        self.log = log
        self.folder = folder
        self.trail = trail
        crashes = Crashes(defaults: defaults, last: resets ? nil : trail.last, plugins: Bundled.info.plugins.map(\.name), features: Bundled.info.features, build: Self.build, locked: startedLocked)
        super.init()
        thread.onTick { [weak self] in self?.tick() }
        store.onSaved = { [weak self] in self?.noteProtection() }
        noteProtection()
    }

    // MARK: the runtime

    /// Every feature there is, for finding the classes that implement one.
    @objc public static var featureIds: [String] { Bundled.info.features }

    /// The user's switch. A loader reads it at launch and leaves the hook out when it is off.
    @objc public var changesMessages: Bool { store.changesMessages }

    /// Why a feature that this client has doesn't work yet, in a sentence for the settings. nil: nothing to say.
    @objc(explain:why:) public func explain(_ feature: String, _ why: String?) {
        lock.withLock { reasons[feature] = why }
        onChange?()
    }
    private var reasons: [String: String] = [:]
    func reason(_ feature: String) -> String? { lock.withLock { reasons[feature] } }

    /// The plugins that are on in the saved settings and find everything they need. Doesn't start the runtime.
    func on(_ exists: (String) -> Bool = CinderHost.existsInPhoenix) -> [Bundled.Plugin] {
        Bundled.info.plugins.filter { isOn($0) && $0.leftOut == nil && $0.works(exists) }
    }
    static func existsInPhoenix(_ id: String) -> Bool {
        let name = id.replacingOccurrences(of: ".", with: "_")
        return ["core", "message.send"].contains(id) || NSClassFromString("CinderSystem_" + name) != nil || NSClassFromString("CinderPhoenix_" + name) != nil
    }

    /// Whether a plugin that is on needs this feature in Discord's Phoenix client.
    @objc public func needs(_ feature: String) -> Bool { on().contains { $0.needs(feature) } }

    /// Whether a plugin that is on protects something in messages there (plugins.json). From the saved
    /// settings, so it is right before the runtime has started, when it fails, and as soon as the user
    /// switches something off.
    /// Read at once: worked out at the start and with every change, so it never waits for the settings, the runtime
    /// or the keychain. For a message that Cinder failed with.
    @objc public var protection: CinderProtection { protectionLock.withLock { protectionNow } }
    private let protectionLock = NSLock()
    private var protectionNow = CinderProtection.unknown
    /// There while a protecting plugin is on, for a start that can't read the settings.
    static let protects = "Cinder.iOS.protects"
    private func noteProtection() {
        let defaults = store.defaults, now: CinderProtection
        if store.isBroken {
            now = defaults.bool(forKey: Self.protects) ? .yes : .unknown
        } else {
            now = guardsMessages(CinderHost.existsInPhoenix) ? .yes : .no
            if now == .yes { defaults.set(true, forKey: Self.protects) } else { defaults.removeObject(forKey: Self.protects) }
        }
        let lost = notRunning(CinderHost.existsInPhoenix)
        protectionLock.withLock { (protectionNow, lostNow) = (now, lost) }
    }

    /// Set when messages go out without the plugins in this start, because the app died with that part.
    @objc public var messagesLeftOut = false { didSet { noteProtection() } }
    /// A plugin that says on, protects something in messages and doesn't run.
    struct Lost: Equatable { let why: String, onlyFiles: Bool; var crashed: String? }
    private var lostNow: [Lost] = []
    func notRunning(_ exists: (String) -> Bool) -> [Lost] {
        guard store.changesMessages else { return [] }
        return Bundled.info.plugins.compactMap { plugin -> Lost? in
            guard let protects = plugin.protects, plugin.protectsMessages, isOn(plugin), plugin.leftOut == nil else { return nil }
            if !messagesLeftOut, plugin.works(exists), !isOff(plugin.name) { return nil }
            let crashed = isOff(plugin.name)
            return Lost(why: "\(plugin.name) is on and protects \(protects.joined(separator: ", ")), but \(crashed ? "it is off since Discord closed unexpectedly" : "it isn’t running"), so this message would go out without it.",
                        onlyFiles: !plugin.protectsText, crashed: crashed ? plugin.name : nil)
        }
    }
    /// Why a message can't go out just like that, for the user. nil: nothing is wrong. Read at once, like `protection`.
    @objc(unprotected:) public func unprotected(_ files: Bool) -> String? {
        protectionLock.withLock { lostNow.first { files || !$0.onlyFiles }?.why }
    }
    /// The plugin that sentence is about, if a crash has switched it off. Then the user can also decide about it.
    @objc(crashedProtector:) public func crashedProtector(_ files: Bool) -> String? {
        protectionLock.withLock { lostNow.first { files || !$0.onlyFiles }?.crashed }
    }
    func guardsMessages(_ exists: (String) -> Bool) -> Bool { store.changesMessages && on(exists).contains(where: \.protectsMessages) }

    /// Whether a message in Phoenix has to wait for the plugins. Once the runtime is up it answers at once,
    /// so yes. Before that only if a plugin that is on would do something with it.
    @objc public var asksAboutMessages: Bool { isLive || asksAboutMessages(CinderHost.existsInPhoenix) }
    func asksAboutMessages(_ exists: (String) -> Bool) -> Bool {
        store.changesMessages && on(exists).contains { $0.uses.contains("message.send") || $0.protectsMessages }
    }

    /// Whether the user has this plugin on, in the saved settings; "Cinder": whether plugins may change messages.
    /// Doesn't start the runtime, so it is right before that runs and when it fails. For Discord's React Native
    /// client, which decides by it about a message that got no answer (kernel.js, isOn).
    @objc(isOn:) public func isOn(_ name: String) -> Bool {
        if name == "Cinder" { return store.changesMessages }
        return Bundled.info.plugins.first { $0.name == name }.map(isOn) ?? false
    }
    func isOn(_ plugin: Bundled.Plugin) -> Bool {
        plugin.required || store.isOn(plugin.name, byDefault: plugin.enabledByDefault) || store.isBroken && plugin.protects != nil
    }

    /// The plugins that the user has on and that protect something, for a start in which nothing of Cinder runs.
    @objc public var protectors: [String] { Bundled.info.plugins.filter { $0.protects != nil && isOn($0.name) }.map(\.name) }

    /// Whether Discord's Phoenix client runs; the loader sees that before a client connects. It has fewer of Cinder's
    /// parts, and holds back only messages and their files. Typing and tracking don't come by Cinder there at all.
    @objc public var isPhoenix: Bool {
        get { lock.withLock { phoenix || clients.max { $0.key < $1.key }?.value.name == "phoenix" } }
        set { lock.withLock { phoenix = newValue } }
    }
    /// Whether Discord's requests don't come by Cinder at all, so that nothing is held back: because Cinder was left out
    /// of this start, or because this version of Discord has other functions. The loader says so, for either client.
    @objc public var unheld: CinderUnheld {
        get { lock.withLock { gone } }
        set { lock.withLock { gone = newValue } }
    }
    /// Not by the client alone: Phoenix holds messages and their files, and nothing else.
    private func isntThereYet(_ plugin: Bundled.Plugin) -> Bool { plugin.protects != nil && (unheld == .thisDiscord || isPhoenix && !plugin.protectsMessages) }
    /// Whether this plugin says that it protects something and can't, whatever its switch says.
    func protectsNothing(_ plugin: Bundled.Plugin) -> Bool { plugin.protects != nil && (unheld != .no || isntThereYet(plugin)) }
    /// That, in the words after its name.
    func nothing(_ plugin: Bundled.Plugin) -> String { "oesn’t protect anything in this " + (isntThereYet(plugin) ? "version of Discord yet." : "start of Discord.") }
    /// Whether what a plugin protects waits when it can't work here.
    func holds(_ plugin: Bundled.Plugin) -> Bool { plugin.protects != nil && isOn(plugin.name) && !protectsNothing(plugin) }

    /// The plugins that protect nothing, that the user has switched on, and has not been told that about. Not one that is
    /// always on: nobody chose it, and its page says it.
    @objc public var untold: [String] {
        let told = store.defaults.stringArray(forKey: Self.toldKey) ?? []
        return Bundled.info.plugins.filter { isntThereYet($0) && !$0.required && isOn($0.name) && !told.contains($0.name) }.map(\.name)
    }
    @objc public func told(_ names: [String]) {
        store.defaults.set(Set(names + (store.defaults.stringArray(forKey: Self.toldKey) ?? [])).sorted(), forKey: Self.toldKey)
    }
    private static let toldKey = "Cinder.iOS.unprotectedTold"

    /// Whether a crash has switched this plugin off, although the user has it on (isOn). While that is so,
    /// what it protects isn't sent (docs/host-contract.md).
    @objc(isOff:) public func isOff(_ name: String) -> Bool { crashes.isOff(plugin: name) }

    /// What the user says to that: run the plugin again, or switch it off.
    @objc(decide:again:) public func decide(_ name: String, again: Bool) {
        // Running it again is an answer to a crash. Switching it off is always possible.
        guard isOff(name) || !again, Bundled.info.plugins.contains(where: { $0.name == name }) else { return }
        crashes.switched(name, on: again)
        store.set(name, "enabled", again)
        changed(name, "enabled")
    }

    /// Starts the runtime, so the first message doesn't wait for it.
    @objc public func prepare() {
        thread.async { [weak self] in _ = self?.start() }
    }

    @discardableResult private func start() -> Bool {
        if context != nil { return phone != nil }
        let context = JSContext()!
        self.context = context
        context.exceptionHandler = { [weak self] context, error in
            context?.exception = error
            guard let self else { return }
            let plugin = Bundled.info.plugins.first { Trail.id($0.name) == self.trail.plugin }?.name ?? ""
            self.log.add(.exception, plugin, error?.toString() ?? "")
            self.onReport?("exception")
        }
        let link = JSValue(newObjectIn: context)!
        link.setValue(engine, forProperty: "engine")
        link.setValue(["platform": "ios", "arch": "arm64"], forProperty: "info")
        if !Self.trial.isEmpty { link.setValue(Self.trial, forProperty: "trial") }
        let off = Set(crashes.offFeatures)
        for id in Bundled.info.features where !off.contains(id) {
            guard let type = NSClassFromString("CinderSystem_" + id.replacingOccurrences(of: ".", with: "_")) as? CinderFeature.Type else { continue }
            system[id] = trail.note(.system, plugin: 0, feature: Trail.id(id), step: .hook) { type.init(host: SystemLink(host: self, feature: id, engine: engine)) }
        }
        link.setValue(Array(system.keys).sorted(), forProperty: "system")
        link.setValue(native(context), forProperty: "native")
        let source: @convention(block) (String) -> String? = { Bundled.source($0) }
        let send: @convention(block) (Int, String, String, String) -> Any? = { [weak self] session, feature, name, args in
            self?.send(session, feature, name, args)
        }
        let log = logBlock
        let report: @convention(block) (String) -> Void = { [weak self] in self?.onReport?($0) }
        let changed: @convention(block) () -> Void = { [weak self] in self?.onChange?() }
        for (name, block) in ["source": source, "send": send, "log": log, "report": report, "changed": changed] as [String: Any] {
            link.setObject(block, forKeyedSubscript: name as NSString)
        }
        // The runtime's own lane, as an array of numbers: writing to it is a write to memory.
        var error: JSValueRef?
        if let array = JSObjectMakeTypedArrayWithBytesNoCopy(context.jsGlobalContextRef, kJSTypedArrayTypeUint32Array, trail.words, Trail.count * 4, { _, _ in }, nil, &error), error == nil {
            link.setValue(JSValue(jsValueRef: array, in: context), forProperty: "trail")
        }
        context.setObject(link, forKeyedSubscript: "__link" as NSString)
        context.evaluateScript(Bundled.source("start"))
        let info = context.evaluateScript("JSON").invokeMethod("parse", withArguments: [Bundled.header])?.forProperty("info")
        let phone = context.objectForKeyedSubscript("__start")?.call(withArguments: [info as Any])
        guard let phone, phone.isObject else { onReport?("engine"); return false }
        self.phone = phone
        kernel = phone.forProperty("host")
        lock.withLock { live = true }
        for (session, client) in lock.withLock({ clients }).sorted(by: { $0.key < $1.key }) { connect(session, client) }
        tick()
        onChange?()
        return true
    }

    private func native(_ context: JSContext) -> JSValue {
        let native = JSValue(newObjectIn: context)!
        let store = self.store
        func add(_ name: String, _ block: Any) { native.setObject(block, forKeyedSubscript: name as NSString) }
        let now: @convention(block) () -> Double = { Date().timeIntervalSince1970 * 1000 }
        let log = logBlock
        let wake: @convention(block) () -> Void = { [weak self] in self?.thread.tick(in: 0) }
        let get: @convention(block) (String, String) -> String? = {
            if $0 == "Cinder", $1 == "changeMessages" { return String(store.changesMessages) }
            #if DEBUG || CINDER_TEST
            // To look at the welcome again, for one start and without changing what is saved: launch with -Cinder.test.welcome YES
            if $0 == "Cinder", $1 == "welcomeSeen", store.defaults.bool(forKey: "Cinder.test.welcome") { return nil }
            #endif
            // Whoever saw the welcome of an earlier version has seen it.
            if $0 == "Cinder", $1 == "welcomeSeen", store.defaults.bool(forKey: SettingsStore.welcome) { return "true" }
            return store.value($0, $1).flatMap(JSON.text)
        }
        let all: @convention(block) (String) -> String? = { store.plugin($0).flatMap(JSON.text) }
        let set: @convention(block) (String, String, String) -> Bool = {
            guard let value = JSON.value($2) else { return false }
            store.set($0, $1, value)
            return true
        }
        let crashes = self.crashes
        let enabled: @convention(block) (String, Bool) -> Bool = { store.isOn($0, byDefault: $1) && !crashes.isOff(plugin: $0) }
        let generation: @convention(block) () -> Int = { store.generation }
        let optionState: @convention(block) (String, String) -> Void = { [weak self] plugin, state in
            self?.lock.withLock { self?.options[plugin] = JSON.value(state) as? [String: [String]] }
            self?.onChange?()
        }
        let file = dataFile, folder = self.folder
        let load: @convention(block) () -> Any? = { (try? String(contentsOf: file, encoding: .utf8)) ?? NSNull() }
        let save: @convention(block) (String) -> Bool = {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            Self.keepOutOfBackups(folder)
            return (try? Data($0.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil
        }
        for (name, block) in ["now": now, "log": log, "wake": wake, "settingGet": get, "pluginSettings": all, "settingSet": set,
                              "pluginEnabled": enabled, "settingsGen": generation, "optionState": optionState,
                              "dataLoad": load, "dataSave": save] as [String: Any] { add(name, block) }
        return native
    }
    /// level, text, and the plugin or the feature it is about.
    private var logBlock: @convention(block) (String, String, String) -> Void {
        return { [log] level, text, who in log.add(level: level, who, text) }
    }

    // MARK: reset

    /// What is in Cinder's folder, but for "running". None when there is no folder; an error when it can't be read.
    private static func files(_ folder: URL) throws -> [String] {
        do { return try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0 != "running" } }
        catch let error as CocoaError where [.fileReadNoSuchFile, .fileNoSuchFile].contains(error.code) { return [] }
    }
    /// The plugins' data holds ids of servers and people, and all of it makes itself again. So it stays on this device,
    /// like the crash notes. What is in the settings (rules, lists) does go into a backup, but for the secrets.
    private static func keepOutOfBackups(_ folder: URL) {
        var folder = folder, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }
    private static func empty(_ folder: URL) {
        for file in (try? files(folder)) ?? [] { try? FileManager.default.removeItem(at: folder.appendingPathComponent(file)) }
    }
    /// The names of everything Cinder has stored on this device. What can't be looked at counts as there.
    var stored: [String] {
        store.stored + ((try? Self.files(folder).sorted().map { "file: " + $0 }) ?? ["files"]) + (trail.remembers ? ["running"] : [])
    }

    /// Deletes everything Cinder has stored: the settings of this and of earlier versions, the secrets, the plugins'
    /// data, the crash notes and the log. Then the runtime starts as after an installation. Any thread; done gets
    /// false when something couldn't be deleted.
    func forget(_ done: @escaping (Bool) -> Void = { _ in }) {
        thread.async { [weak self] in
            guard let self else { return }
            self.store.defaults.set(true, forKey: SettingsStore.forgetting)
            // The plugins undo what they did in Discord. What they still have in memory goes with their engine, so
            // nobody can save it again.
            let ran = self.context != nil
            self.phone?.invokeMethod("stop", withArguments: [])
            self.engine += 1
            (self.phone, self.kernel, self.context) = (nil, nil, nil)
            self.system = [:]
            self.lock.withLock { self.live = false; self.options = [:] }

            self.store.forget()
            self.crashes.forget()
            self.trail.forget()
            // "running" is what Cinder is doing now. It holds nothing of an earlier start.
            Self.empty(self.folder)
            self.log.clear()
            let gone = self.stored.isEmpty   // looked up, not taken from what the calls above said
            // Also when something is left: another try must not delete what is new by then.
            self.store.defaults.removeObject(forKey: SettingsStore.forgetting)
            NotificationCenter.default.post(name: Self.forgot, object: self)
            if ran { self.start() }
            self.onChange?()
            done(gone)
        }
    }

    private func tick() {
        guard let next = phone?.forProperty("C")?.invokeMethod("tick", withArguments: [])?.toDouble(), next >= 0 else { return }
        thread.tick(in: next / 1000)
    }

    private func send(_ session: Int, _ feature: String, _ name: String, _ args: String) -> Any? {
        if session == 0 {
            guard let list = JSON.value(args) as? [Any], let target = system[feature] else { return nil }
            let plugin = trail.plugin
            trail.did(plugin: plugin, feature: Trail.id(feature))
            return trail.note(.system, plugin: plugin, feature: Trail.id(feature), step: .effect) { target.receive(name, args: list) }.flatMap(JSON.text)
        }
        trail.did(plugin: trail.plugin, feature: Trail.id(feature))
        lock.withLock { clients[session] }?.receive(feature, name, args)
        return nil
    }

    #if DEBUG
    /// For tests: a script in the runtime's world, and its result as text.
    func evaluate(_ script: String) -> String? {
        thread.sync(timeout: 30) { [weak self] in
            guard let self, self.start(), let context = self.context else { return "not started" }
            context.exception = nil
            let out = context.evaluateScript(script)
            return context.exception.map { "threw " + ($0.toString() ?? "") } ?? out?.toString()
        }
    }
    /// A function of the test's in the runtime's world.
    func evaluateWith(_ name: String, _ function: @escaping () -> Void) {
        let block: @convention(block) () -> Void = function
        _ = thread.sync(timeout: 30) { [weak self] () -> Bool? in self?.context?.setObject(block, forKeyedSubscript: name as NSString); return true }
    }
    #endif

    // MARK: crash notes

    private static let build: String = {
        let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        let file = Bundle(for: CinderHost.self).executableURL
        let date = (try? file?.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? nil
        return "\(app) \(Int(date?.timeIntervalSince1970 ?? 0))"
    }()

    /// Whether something is named for the last crash. Then the older protection must not count it too. A
    /// Discord that hung until the user closed it isn't a crash here, and stays that one's to notice.
    @objc public var crashExplained: Bool { if case .suspect = crashes.verdict { return true } else { return false } }
    /// Only in a test build of our own (tools/ios_package.py --try): features that aren't ready, and the plugins
    /// they are tried with. It is in the Info.plist of the packaged app, so no other app has it.
    private static let trial = Bundle.main.object(forInfoDictionaryKey: "CinderTry") as? [String: [String]] ?? [:]
    @objc public var triedFeatures: [String] { Self.trial.keys.sorted() }

    /// A part of Cinder in one of Discord's clients failed. The text can hold anything, so it goes to our own log only.
    @objc(failed:text:) public func failed(_ part: String, _ text: String) { log.add(.error, part, text) }
    /// Features that are off after a crash.
    @objc public var featuresOff: [String] { crashes.offFeatures }

    /// The app is in front of the user, or not any more.
    @objc public func appIsOpen(_ open: Bool) {
        trail.phase(open ? .open : .away)
        // Unlocked for the first time since the phone started: now the settings are there.
        if open, startedLocked, !store.stillLocked {
            startedLocked = false
            changed("", "enabled")
        }
    }
    private var startedLocked: Bool
    @objc public func memoryIsShort() { trail.memoryIsShort() }

    /// The number of the plugin whose code is running, for `note`. Only inside a `receive` of a client.
    @objc public var pluginNow: UInt32 { trail.plugin }
    /// What a client of Discord's is doing for Cinder, on its own thread: a feature that is hooked, or what
    /// a plugin asked for. "" when it is done.
    @objc(note:feature:phoenix:)
    public func note(_ plugin: UInt32, _ feature: String, phoenix: Bool) {
        trail.set(phoenix ? .phoenix : .reactNative, plugin: feature.isEmpty ? 0 : plugin, feature: Trail.id(feature),
                  step: feature.isEmpty ? .none : plugin == 0 ? .hook : .effect)
    }

    // MARK: clients of Discord's

    /// A client started, with these features. `receive(feature, name, args)` is called on Cinder's
    /// thread with what the runtime sends. Doesn't wait. The number is for the other calls.
    @objc(connect:features:receive:)
    public func connect(_ name: String, features: [String], receive: @escaping (String, String, String) -> Void) -> Int {
        let client = Client(name: name, features: features, receive: receive)
        let session = lock.withLock { () -> Int in
            clients = clients.filter { $0.value.name != name }
            lastSession += 1
            clients[lastSession] = client
            return lastSession
        }
        thread.async { [weak self] in if self?.phone != nil { self?.connect(session, client) } }
        return session
    }

    private func connect(_ session: Int, _ client: Client) {
        kernel?.invokeMethod("connect", withArguments: [client.name, client.features, session])
        for (feature, state) in client.states { kernel?.invokeMethod("state", withArguments: [session, feature, state]) }
    }

    @objc(state:feature:is:)
    public func state(_ session: Int, _ feature: String, _ state: String) {
        lock.withLock { clients[session]?.states[feature] = state }
        thread.async { [weak self] in self?.kernel?.invokeMethod("state", withArguments: [session, feature, state]) }
    }

    /// Asks the runtime's half of a feature. nil when it has nothing to say, fails or takes too long.
    @objc(ask:feature:name:args:)
    public func ask(_ session: Int, _ feature: String, _ name: String, _ args: String) -> String? {
        return thread.sync(timeout: Self.patience) { [weak self] in
            guard let self, self.start() else { return nil }
            return self.from(session, feature, name, args)
        }
    }

    /// For the system features, whose answers can come after the runtime they were for is gone.
    fileprivate func ask(engine: Int, _ feature: String, _ name: String, _ args: String) -> String? {
        thread.sync(timeout: Self.patience) { [weak self] in
            guard let self, engine == self.engine, self.phone != nil else { return nil }
            return self.from(0, feature, name, args)
        }
    }
    fileprivate func tell(engine: Int, _ feature: String, _ name: String, _ args: String) {
        thread.async { [weak self] in if let self, engine == self.engine, self.phone != nil { _ = self.from(0, feature, name, args) } }
    }

    /// The same without waiting.
    @objc(tell:feature:name:args:)
    public func tell(_ session: Int, _ feature: String, _ name: String, _ args: String) {
        thread.async { [weak self] in if self?.phone != nil { _ = self?.from(session, feature, name, args) } }
    }

    private func from(_ session: Int, _ feature: String, _ name: String, _ args: String) -> String? {
        context?.exception = nil
        let out = kernel?.invokeMethod("from", withArguments: [session, feature, name, args])
        guard context?.exception == nil, let out, out.isString else { return nil }
        return out.toString()
    }

    // MARK: the settings

    struct Status: Decodable { let state: String, missing: [String], without: [String], started: Bool, notes: [String]? }
    private var options: [String: [String: [String]]] = [:]
    /// The options of a plugin that its own code hides or disables now.
    func optionState(_ plugin: String) -> (hidden: [String], disabled: [String]) {
        lock.withLock { (options[plugin]?["hidden"] ?? [], options[plugin]?["disabled"] ?? []) }
    }

    /// What every plugin can do here now. Starts the runtime.
    func status(_ done: @escaping ([String: Status]) -> Void) {
        thread.async { [weak self] in
            guard let self, self.start() else { return done([:]) }
            done(self.statusNow())
        }
    }
    private func statusNow() -> [String: Status] {
        guard let text = phone?.invokeMethod("status", withArguments: [])?.toString() else { return [:] }
        return (try? JSONDecoder().decode([String: Status].self, from: Data(text.utf8))) ?? [:]
    }

    /// Call it after changing a setting in the store.
    func changed(_ plugin: String, _ key: String) {
        noteProtection()   // a plugin can be back after a crash without a change in the settings
        thread.async { [weak self] in
            guard let self, self.start() else { return }
            if key != "enabled" { _ = self.from(0, "settings.component", "changed", JSON.text([plugin, key]) ?? "[]") }
            self.phone?.invokeMethod("sync", withArguments: [])
            self.onChange?()
        }
    }

    /// The names of the plugins that run.
    @objc public var running: [String] {
        guard isLive else { return [] }
        return thread.sync(timeout: Self.patience) { [weak self] in self?.statusNow().filter(\.value.started).keys.sorted() } ?? []
    }
}

/// What a system feature gets (Feature.swift).
final class SystemLink: NSObject, CinderFeatureHost {
    private weak var host: CinderHost?
    private let feature: String, engine: Int
    init(host: CinderHost, feature: String, engine: Int) { self.host = host; self.feature = feature; self.engine = engine }
    func ready() {}
    func missing() {}
    func call(_ name: String, args: [Any]) -> Any? {
        JSON.text(args).flatMap { host?.ask(engine: engine, feature, name, $0) }.flatMap(JSON.value)
    }
    func post(_ name: String, args: [Any]) { if let text = JSON.text(args) { host?.tell(engine: engine, feature, name, text) } }
    func later(_ pending: NSNumber, done: @escaping (Any?) -> Void) { done(nil) }
    func report(_ word: String) { host?.onReport?(word) }
    func tree(_ slot: String, _ tree: String) { host?.onTree?(slot, tree) }
    var openLink: ((URL) -> Void)? { host?.openLink }
    var openPage: ((URL) -> Void)? { host?.openPage }
    var present: ((NSObject) -> Bool)? { host?.present }
}

/// The settings screen itself (Settings.swift).
@objc(CinderSystem_settings_pages)
final class SettingsPagesFeature: NSObject, CinderFeature {
    init(host: CinderFeatureHost) {}
    func receive(_ name: String, args: [Any]) -> Any? { nil }
}

/// A plugin's own elements on its page: the trees go to the settings screen.
@objc(CinderSystem_settings_component)
final class SettingsComponentFeature: NSObject, CinderFeature {
    private let host: CinderFeatureHost
    init(host: CinderFeatureHost) { self.host = host }
    func receive(_ name: String, args: [Any]) -> Any? {
        if name == "set", args.count == 2, let slot = args[0] as? String, let tree = args[1] as? String { (host as? SystemLink)?.tree(slot, tree) }
        return nil
    }
}
