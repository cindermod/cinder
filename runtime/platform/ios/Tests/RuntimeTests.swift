import SwiftUI
import AVFoundation
import XCTest
@testable import CinderRuntime

final class RuntimeTests: XCTestCase {
    private func defaults() throws -> UserDefaults {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { store.removePersistentDomain(forName: suite) }
        return store
    }

    /// The settings of the versions before this one, as their Codable wrote them.
    private func old(_ store: UserDefaults, _ json: String) { store.set(Data(json.utf8), forKey: "Cinder.iOS.plugins.v1") }

    private func rule(_ find: String, _ replace: String) -> [[String: Any]] {
        [["id": "1", "name": "", "find": find, "replace": replace, "onlyIfIncludes": ""]]
    }

    /// A client of Discord's that sends messages, and the words that were counted.
    private final class Client {
        let host: CinderHost, session: Int
        private let lock = NSLock()
        private var words: [String] = []
        init(_ defaults: UserDefaults) {
            host = CinderHost(defaults: defaults)
            session = host.connect("test", features: ["message.send"]) { _, _, _ in }
            host.state(session, "message.send", "yes")
            host.onReport = { [weak self] word in self?.lock.withLock { self?.words.append(word) } }
        }
        func send(_ text: String) -> String? { host.phoenixMessage(session, text, "1") }
        var last: String? { lock.withLock { words.last } }
        /// Why a change counted for nothing comes first, and then that the message stays the same.
        var lastTwo: [String] { lock.withLock { words.suffix(2) } }
    }

    /// What runs besides the plugins that are always on (NoTrack, Settings).
    private func chosen(_ names: [String]) -> [String] {
        let always = Set(Bundled.info.plugins.filter(\.required).map(\.name))
        return names.filter { !always.contains($0) }
    }

    // MARK: plugins that protect something

    func testWhatIsProtectedComesFromTheSavedSettings() throws {
        let host = CinderHost(defaults: try defaults())
        let all: (String) -> Bool = { _ in true }
        XCTAssertFalse(host.guardsMessages(all), "nothing is on")
        XCTAssertEqual(host.protection, .no)
        XCTAssertFalse(host.asksAboutMessages(all), "so no message waits for the runtime to start")
        XCTAssertFalse(host.asksAboutMessages)
        host.store.set("TextReplace", "enabled", true)
        XCTAssertFalse(host.guardsMessages(all), "protects nothing")
        XCTAssertTrue(host.asksAboutMessages(all), "but changes messages")
        host.store.set("TextReplace", "enabled", false)
        host.store.set("PermissionsViewer", "enabled", true)
        XCTAssertFalse(host.asksAboutMessages(all), "a plugin that does nothing with messages")
        host.store.set("AnonymiseFileNames", "enabled", true)
        XCTAssertTrue(host.guardsMessages(all), "without the runtime")
        XCTAssertTrue(host.asksAboutMessages(all))
        XCTAssertTrue(host.isOn("AnonymiseFileNames"))
        XCTAssertFalse(host.guardsMessages { $0 != "http.request" }, "it can't run here, and its settings say so")
        host.store.changesMessages = false
        XCTAssertFalse(host.guardsMessages(all), "the user has switched message changes off")
        XCTAssertFalse(host.asksAboutMessages(all))
        host.store.changesMessages = true
        host.store.set("AnonymiseFileNames", "enabled", false)
        XCTAssertFalse(host.guardsMessages(all), "the plugin is off")
    }

    // MARK: settings

    func testOldSettingsMoveOver() throws {
        let store = try defaults()
        old(store, #"{"textReplace":true,"timestamps":false,"find":"/hi","replace":"$& $' $1 hello"}"#)
        let client = Client(store)
        XCTAssertEqual(client.send("/hi jjj"), "$& $' $1 hello jjj", "a replacement is plain text, as before")
        XCTAssertNil(client.send("`18:00`"), "timestamps were off")
        XCTAssertNil(store.data(forKey: "Cinder.iOS.plugins.v1"), "gone, so they can't be moved again")
        // Only once: what the user changes afterwards stays.
        client.host.store.set("TextReplace", "enabled", false)
        XCTAssertFalse(SettingsStore(defaults: store).isOn("TextReplace", byDefault: false))
        // The version before this one left them there.
        old(store, #"{"textReplace":true,"timestamps":true,"find":"/hi","replace":"old"}"#)
        XCTAssertFalse(SettingsStore(defaults: store).isOn("TextReplace", byDefault: false))
        XCTAssertNil(store.data(forKey: "Cinder.iOS.plugins.v1"))
    }

    func testOldSettingsThatDontExistOrAreBroken() throws {
        let fresh = try defaults(), broken = try defaults()
        old(broken, "not json")
        for store in [fresh, broken] {
            XCTAssertNil(SettingsStore(defaults: store).plugin("TextReplace"))
            XCTAssertNil(store.data(forKey: SettingsStore.key), "nothing is saved without a change")
            XCTAssertNil(Client(store).send("/brb"))
        }
    }

    func testStoreIsDesktopsLayout() throws {
        let store = try defaults(), a = SettingsStore(defaults: store), b = SettingsStore(defaults: store)
        let before = b.generation
        a.set("SendTimestamps", "enabled", true)
        XCTAssertTrue(b.isOn("SendTimestamps", byDefault: false), "two stores agree")
        XCTAssertGreaterThan(b.generation, before)
        let saved = try JSONSerialization.jsonObject(with: XCTUnwrap(store.data(forKey: SettingsStore.key))) as? NSDictionary
        XCTAssertEqual(saved, ["plugins": ["SendTimestamps": ["enabled": true]]])
    }

    /// A protection that says on must be on. If it can't run, the user hears of it before something goes out.
    func testAProtectionThatIsntRunning() throws {
        let store = try defaults(), host = CinderHost(defaults: store), all = { (_: String) in true }, name = "AnonymiseFileNames"
        XCTAssertEqual(host.notRunning(all), [], "nothing is on")
        XCTAssertNil(host.unprotected(true))
        host.store.set(name, "enabled", true)
        XCTAssertEqual(host.notRunning(all), [], "it runs")
        let lost = host.notRunning { $0 != "http.request" }
        XCTAssertEqual(lost.map(\.onlyFiles), [true])
        XCTAssertEqual(lost.first?.why, "AnonymiseFileNames is on and protects file names, but it isn’t running, so this message would go out without it.")
        host.messagesLeftOut = true
        XCTAssertEqual(host.notRunning(all), lost, "the whole part is left out")
        XCTAssertEqual(host.unprotected(true), lost.first?.why)
        XCTAssertNil(host.unprotected(false), "a text has no file names")
        host.store.changesMessages = false
        XCTAssertNil(host.unprotected(true), "the user has switched it all off")
        host.store.changesMessages = true
        host.store.set(name, "enabled", false)
        XCTAssertNil(host.unprotected(true))
        store.set(Data("not json".utf8), forKey: SettingsStore.key)
        XCTAssertNotNil(CinderHost(defaults: store).unprotected(true), "nobody can tell, so it counts as on")
        XCTAssertNil(CinderHost(defaults: store).unprotected(false))
    }

    /// When the settings can't be read: what the marker says, or that nobody can tell.
    func testProtectionWithoutSettings() throws {
        let store = try defaults()
        store.set(Data("not json".utf8), forKey: SettingsStore.key)
        XCTAssertEqual(CinderHost(defaults: store).protection, .unknown)
        store.set(true, forKey: CinderHost.protects)
        XCTAssertEqual(CinderHost(defaults: store).protection, .yes)
        let host = CinderHost(defaults: store)
        host.store.set("TextReplace", "enabled", true)
        XCTAssertEqual(host.protection, .no, "readable again, and nothing in Phoenix protects messages")
        XCTAssertNil(store.object(forKey: CinderHost.protects))
    }

    // MARK: messages, from the plugins' normal files

    func testMessagesFollowSettings() async throws {
        let store = try defaults(), client = Client(store)
        func send(_ text: String) async -> String? { await Task.detached { client.send(text) }.value }
        var out = await send("/hi")
        XCTAssertNil(out)
        XCTAssertEqual(client.last, "same")
        client.host.store.set("TextReplace", "enabled", true)
        client.host.store.set("TextReplace", "stringRules", rule("/hi", "hello"))
        client.host.changed("TextReplace", "stringRules")
        out = await send("/hi jjj")
        XCTAssertEqual(out, "hello jjj")
        client.host.store.set("SendTimestamps", "enabled", true)
        client.host.changed("SendTimestamps", "enabled")
        out = await send("/hi `18:00`")
        XCTAssertNotNil(out?.range(of: #"^hello <t:\d+:t>$"#, options: .regularExpression), out ?? "nil")
        XCTAssertEqual(chosen(client.host.running), ["SendTimestamps", "TextReplace"])
        client.host.store.set("Unindent", "enabled", true)
        client.host.changed("Unindent", "enabled")
        out = await send("```\n    a\n      b\n```")
        XCTAssertEqual(out, "```\na\n  b\n```")
        for name in ["TextReplace", "SendTimestamps", "Unindent"] {
            client.host.store.set(name, "enabled", false)
            client.host.changed(name, "enabled")
        }
        out = await send("/hi `18:00`")
        XCTAssertNil(out)
        XCTAssertEqual(chosen(client.host.running), [])
    }

    /// The words the loader counts say what happened and carry nothing from the message.
    func testOutcomes() throws {
        let store = try defaults(), client = Client(store)
        client.host.store.set("TextReplace", "enabled", true)
        func replace(_ with: String) { client.host.store.set("TextReplace", "stringRules", rule("/brb", with)) }
        replace("be right back")
        XCTAssertEqual(client.send("/brb"), "be right back"); XCTAssertEqual(client.last, "changed")
        XCTAssertNil(client.send("hello")); XCTAssertEqual(client.last, "same")
        replace("12345678")  // four more than the shortcut
        let fill = { String(repeating: "a", count: $0) }
        XCTAssertEqual(client.send("/brb" + fill(1992))?.utf16.count, 2000)
        XCTAssertNil(client.send("/brb" + fill(1993))); XCTAssertEqual(client.lastTwo, ["too-long", "same"])
        XCTAssertEqual(client.send("/brb" + fill(1997))?.utf16.count, 2005, "a longer original: the account may send 4000")
        XCTAssertNil(client.send("/brb" + fill(3993)))
        replace("")
        XCTAssertNil(client.send("/brb")); XCTAssertEqual(client.lastTwo, ["empty", "same"])
        replace("be right back")
        client.host.store.changesMessages = false
        XCTAssertNil(client.send("/brb"), "at once"); XCTAssertEqual(client.lastTwo, ["off", "same"])
        XCTAssertTrue(client.host.store.isOn("TextReplace", byDefault: false), "the plugins' own settings stay")
        client.host.store.changesMessages = true
        XCTAssertEqual(client.send("/brb"), "be right back")
    }

    /// React Native sends from its JavaScript thread, a plain NSThread with the default 512 KB stack.
    func testMessagesOnSmallStacks() throws {
        let store = try defaults()
        old(store, #"{"textReplace":true,"timestamps":true,"find":"/hi","replace":"hello"}"#)
        for stack in [512, 256] {
            let done = expectation(description: "\(stack) KB")
            let thread = Thread {
                XCTAssertEqual(Client(store).send("/hi jjj"), "hello jjj", "\(stack) KB")
                done.fulfill()
            }
            thread.stackSize = stack * 1024
            thread.start()
            wait(for: [done], timeout: 30)
        }
    }

    func testCancelledMessage() throws {
        let client = Client(try defaults())
        client.host.store.set("TextReplace", "enabled", true)
        _ = client.host.evaluate("__cinder.http = () => 'CANCEL'")
        let out = try XCTUnwrap(client.host.message(client.session, text: "no", channel: "1"))
        XCTAssertTrue(out.cancelled)
        XCTAssertNil(out.text)
        XCTAssertEqual(client.last, "cancelled")
    }

    // MARK: the engine

    func testAStuckThreadLetsEverybodyGoOn() {
        let thread = EngineThread(name: "test"), free = DispatchSemaphore(value: 0)
        thread.async { free.wait() }
        Thread.sleep(forTimeInterval: 0.05)   // so that it has begun, also on a busy Mac
        var start = Date()
        XCTAssertNil(thread.sync(timeout: 0.3) { 1 }, "too long")
        XCTAssertGreaterThan(Date().timeIntervalSince(start), 0.29)
        start = Date()
        XCTAssertNil(thread.sync(timeout: 0.3) { 1 })
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.2, "not everybody waits again")
        var ran = false
        thread.async { ran = true }
        free.signal()
        XCTAssertEqual(thread.sync(timeout: 5) { ran }, true, "and it goes on afterwards")
    }

    func testTimers() {
        let thread = EngineThread(name: "test"), ticked = expectation(description: "tick")
        thread.onTick { ticked.fulfill() }
        thread.tick(in: 0.05)
        wait(for: [ticked], timeout: 5)
    }

    /// Every plugin file that is shipped runs in Apple's engine.
    func testEveryPluginLoads() throws {
        let host = CinderHost(defaults: try defaults()), start = Date()
        XCTAssertEqual(host.evaluate("typeof __phone"), "object")
        print("MEASURE start of the runtime: \(Int(Date().timeIntervalSince(start) * 1000)) ms")
        let shipped = Bundled.info.plugins.filter { $0.leftOut == nil }
        XCTAssertGreaterThan(shipped.count, 90)
        for plugin in shipped {
            XCTAssertEqual(host.evaluate("__phone.load('plugin:\(plugin.folder)'); String(__cinder.plugins.some(p => p.name === '\(plugin.name)'))"), "true", plugin.name)
        }
        XCTAssertTrue(Bundled.info.plugins.allSatisfy { $0.leftOut == nil || Bundled.source("plugin:" + $0.folder) == nil }, "what is left out isn't in the app")
    }

    /// What the runtime sends reaches the client, and one that is over gets nothing more.
    func testFeaturesOfAClient() throws {
        let host = CinderHost(defaults: try defaults())
        let first = expectation(description: "first"), second = expectation(description: "second")
        let one = host.connect("discord", features: ["toast"]) { feature, name, args in
            XCTAssertEqual([feature, name, args], ["toast", "show", #"["one",0]"#])
            first.fulfill()
        }
        XCTAssertEqual(host.evaluate("String(__native.toast('early'))"), "false")
        host.state(one, "toast", "yes")
        XCTAssertEqual(host.evaluate("String(__native.toast('one'))"), "true")
        let two = host.connect("discord", features: ["toast"]) { _, _, args in XCTAssertEqual(args, #"["two",0]"#); second.fulfill() }
        host.state(two, "toast", "yes")
        host.state(one, "toast", "missing")
        XCTAssertEqual(host.evaluate("String(__native.toast('two'))"), "true")
        wait(for: [first, second], timeout: 5)
        XCTAssertEqual(host.evaluate("JSON.parse(__native.hostInfo()).platform + JSON.parse(__native.hostInfo()).features.clipboard"), "iosyes")
    }

    func testLinks() {
        for good in ["https://example.com/a?b=c", "spotify:track:1", "steam://run/1", "https://cdn.discordapp.com/attachments/1/2/a.png"] { XCTAssertNotNil(LinksFeature.allows(good), good) }
        for bad in ["https://discord.com/users/1", "https://ptb.discord.com/channels/@me/1", "https://discord.gg/x", "file:///etc/passwd", "tel:1", "javascript:alert(1)", "discord://x", ""] {
            XCTAssertNil(LinksFeature.allows(bad), bad)
        }
        for page in ["https://discord.com/login", "https://discord.gg/x"] { XCTAssertNotNil(LinksFeature.allowsInside(page), page) }
        for other in ["https://example.com", "discord://x", "javascript:alert(1)", "https:", ""] { XCTAssertNil(LinksFeature.allowsInside(other), other) }
    }

    // MARK: the settings

    @MainActor private func until(_ what: String, _ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 where !condition() { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertTrue(condition(), what)
    }

    func testSpeech() {
        XCTAssertFalse(SpeechFeature.voices().isEmpty)
        XCTAssertTrue(SpeechFeature.voices().allSatisfy { $0["name"] is String && $0["voiceURI"] is String && $0["lang"] is String && $0["default"] is Bool })
        XCTAssertEqual(SpeechFeature.rate(1), AVSpeechUtteranceDefaultSpeechRate)
        XCTAssertLessThan(SpeechFeature.rate(0.5), SpeechFeature.rate(1))
        XCTAssertGreaterThan(SpeechFeature.rate(2), SpeechFeature.rate(1))
        XCTAssertEqual(SpeechFeature.rate(10), AVSpeechUtteranceMaximumSpeechRate)
    }

    func testPictures() throws {
        // Two pixels next to each other: red, and green at half strength.
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 1), format: format).pngData {
            UIColor(red: 1, green: 0, blue: 0, alpha: 1).setFill(); $0.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
            UIColor(red: 0, green: 1, blue: 0, alpha: 0.5).setFill(); $0.fill(CGRect(x: 1, y: 0, width: 1, height: 1), blendMode: .copy)
        }
        let image = try XCTUnwrap(ImageDecodeFeature.decode(picture)), pixels = [UInt8](image.pixels)
        XCTAssertEqual([image.width, image.height, pixels.count], [2, 1, 8])
        XCTAssertEqual(Array(pixels[0..<4]), [255, 0, 0, 255])
        XCTAssertEqual([pixels[4], pixels[6]], [0, 0])
        XCTAssertGreaterThan(pixels[5], 250)   // not multiplied with the alpha
        XCTAssertEqual(Int(pixels[7]), 128, accuracy: 1)
        XCTAssertNil(ImageDecodeFeature.decode(Data("no picture".utf8)))
        XCTAssertNil(ImageDecodeFeature.decode(picture.prefix(20)))
    }

    func testChosenFiles() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("chosen.bin")
        defer { try? FileManager.default.removeItem(at: file) }
        try Data([1, 2, 3]).write(to: file)
        XCTAssertEqual(try FilesPickFeature.read(file).get(), Data([1, 2, 3]))
        XCTAssertTrue(FileManager.default.createFile(atPath: file.path, contents: nil))
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: UInt64(FilesPickFeature.largest) + 1)
        try handle.close()
        XCTAssertThrowsError(try FilesPickFeature.read(file).get()) { XCTAssertEqual($0 as? FilesPickFeature.Failure, .tooLarge) }
        XCTAssertThrowsError(try FilesPickFeature.read(file.appendingPathExtension("gone")).get())
    }

    @MainActor func testPluginList() async throws {
        let runtime = CinderRuntime(defaults: try defaults())
        XCTAssertGreaterThan(runtime.plugins.count, 100)
        let find = { name in runtime.plugins.first { $0.name == name }! }
        XCTAssertFalse(runtime.isAvailable(find("FakeNitro")), "known before the runtime runs")
        runtime.refresh()
        try await until("status") { !runtime.status.isEmpty }
        XCTAssertEqual(runtime.notes(find("FakeNitro")), ["Not available on this platform. Stands in for paid features."])
        XCTAssertEqual(find("MessageLogger").hidesLine, "This plugin hides: edit, reply, forward, thread, pin, delete, mark unread, apps, bookmark, reminder")
        XCTAssertNil(find("TextReplace").hidesLine)
        XCTAssertEqual(chosen(runtime.active), ["MessageLogger"], "only what is on by default")
        XCTAssertFalse(runtime.isAvailable(find("SpotifyControls")))
        XCTAssertEqual(runtime.notes(find("SpotifyControls")).first, "Not available on this platform: sign-in data")
        XCTAssertFalse(runtime.isAvailable(find("AlwaysTrust")))
        XCTAssertEqual(runtime.notes(find("AlwaysTrust")).first, "Not available on this platform: a change inside Discord")   // and what it can do on phones
        XCTAssertEqual(find("SendTimestamps").options.first?.key, "replaceMessageContents")
    }

    /// In Discord's Phoenix client nothing says on while it does nothing.
    @MainActor func testWhatPhoenixCantDo() async throws {
        let store = try defaults(), runtime = CinderRuntime(defaults: store), names = ["SilentTyping", "NoTrack", "IgnoreActivities", "AnonymiseFileNames", "QuickMention"]
        for name in names { runtime.host.store.set(name, "enabled", true) }
        let session = runtime.host.connect("phoenix", features: ["message.send", "menu.message"]) { _, _, _ in }
        for feature in ["message.send", "menu.message"] { runtime.host.state(session, feature, "yes") }
        runtime.refresh()
        try await until("status") { runtime.status["SilentTyping"]?.state == "no" }
        let find = { name in runtime.plugins.first { $0.name == name }! }
        for name in names { XCTAssertFalse(runtime.isAvailable(find(name)), name) }
        XCTAssertEqual(runtime.notes(find("SilentTyping")), ["Not on Cinder yet in the new Discord: typing can’t be hidden here"])
        XCTAssertEqual(runtime.notes(find("NoTrack")), ["Not on Cinder yet in the new Discord: Discord’s tracking can’t be stopped here"])
        XCTAssertEqual(runtime.notes(find("IgnoreActivities")).first, "Not on Cinder yet in the new Discord: activities can’t be hidden here")
        XCTAssertTrue(runtime.notes(find("QuickMention")).contains { $0.hasPrefix("Not on Cinder yet in the new Discord: ") })
        XCTAssertEqual(names.map { runtime.host.holds(find($0)) }, [false, false, false, true, false], "only messages with files wait there")
    }

    /// Text Replace's own editor: made from its file, drawn here, and typing into it is saved.
    @MainActor func testPluginsOwnSettings() async throws {
        let store = try defaults()
        old(store, #"{"textReplace":true,"timestamps":false,"find":"/hi","replace":"hello"}"#)
        let runtime = CinderRuntime(defaults: store)
        _ = runtime.host.connect("test", features: ["message.send"]) { _, _, _ in }
        runtime.open("TextReplace", true)
        let slot = "setting:TextReplace:replace"
        try await until("its elements") { runtime.trees[slot] != nil }
        func all(_ node: TreeNode) -> [TreeNode] { [node] + (node.c ?? []).flatMap(all) }
        func nodes() -> [TreeNode] { runtime.trees[slot].map(all) ?? [] }
        func text(_ node: TreeNode) -> String { all(node).compactMap(\.s).joined() }
        XCTAssertTrue(nodes().contains { $0.s == "Add Rule" })
        if !nodes().contains(where: { $0.v == "/hi" }) {  // its rules are folded
            let row = try XCTUnwrap(nodes().last { ($0.click ?? 0) != 0 && text($0).contains("Shortcut") })
            runtime.tap(row.click!)
            try await until("unfolded") { nodes().contains { $0.v == "/hi" } }
        }
        // VoiceOver has a name for every field and button.
        var names: [String: String] = [:]
        func visit(_ node: TreeNode, _ outer: String?) {
            for (i, child) in (node.c ?? []).enumerated() {
                let name = node.name(ofChild: i, outer: outer)
                if child.t == "input" { names[child.v ?? child.id ?? ""] = name ?? child.ph }
                if (child.click ?? 0) != 0 { XCTAssertFalse((child.words.isEmpty ? name ?? "" : child.words).isEmpty, "a button without a name") }
                visit(child, name)
            }
        }
        visit(try XCTUnwrap(runtime.trees[slot]), nil)
        XCTAssertTrue(names["/hi"]?.contains("Find") == true, "\(names)")
        XCTAssertTrue(names["hello"]?.contains("Replace") == true, "\(names)")
        XCTAssertFalse(names.values.contains(""), "\(names)")
        let field = try XCTUnwrap(nodes().first { $0.v == "/hi" }?.id)
        runtime.type(field, "/hey")
        try await until("saved") { runtime.preferences.find == "/hey" }
        XCTAssertEqual(try runtime.transform("/hey you"), "hello you")
        runtime.open("TextReplace", false)
        try await until("gone") { runtime.trees[slot] == nil }
    }

    /// The screens, as pictures in the test report (and in $CINDER_SHOTS).
    @MainActor func testScreens() async throws {
        let store = try defaults()
        old(store, #"{"textReplace":true,"timestamps":true,"find":"/hi","replace":"hello"}"#)
        let runtime = CinderRuntime(defaults: store)
        let session = runtime.host.connect("test", features: ["message.send"]) { _, _, _ in }
        runtime.host.state(session, "message.send", "yes")
        runtime.messages = .active
        runtime.refresh()
        try await until("status") { chosen(runtime.active).count == 2 }
        let page = { name in PluginPage(runtime: runtime, plugin: runtime.plugins.first { $0.name == name }!) }
        for (name, view) in [("list", AnyView(CinderSettings(runtime: runtime))), ("text-replace", AnyView(page("TextReplace"))),
                             ("timestamps", AnyView(page("SendTimestamps"))), ("not-available", AnyView(page("GameActivityToggle"))),
                             ("without", AnyView(page("Translate")))] {
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            window.overrideUserInterfaceStyle = .dark
            window.rootViewController = UIHostingController(rootView: NavigationStack { view }.tint(.orange))
            window.isHidden = false
            try await Task.sleep(nanoseconds: 1_200_000_000)
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            window.isHidden = true
            let attachment = XCTAttachment(image: image)
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
            if let folder = ProcessInfo.processInfo.environment["CINDER_SHOTS"] {
                try image.jpegData(compressionQuality: 0.7)?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".jpg"))
            }
        }
    }

    /// What the settings say after a crash. The rules themselves: CrashHost, which crashes for real.
    @MainActor func testAfterACrash() async throws {
        let store = try defaults()
        old(store, #"{"textReplace":true,"timestamps":true,"find":"/hi","replace":"hello"}"#)
        func start(plugin: String = "", feature: String = "") -> CinderRuntime {
            let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
            if !plugin.isEmpty || !feature.isEmpty {
                let before = Trail(file: file)
                before.phase(.open)
                before.set(.reactNative, plugin: Trail.id(plugin), feature: Trail.id(feature), step: .effect)
            }
            let runtime = CinderRuntime(host: CinderHost(defaults: store, trail: Trail(file: file)))
            let session = runtime.host.connect("test", features: ["message.send"]) { _, _, _ in }
            runtime.host.state(session, "message.send", "yes")
            return runtime
        }
        var runtime = start(plugin: "TextReplace")
        let plugin = { runtime.plugins.first { $0.name == "TextReplace" }! }
        XCTAssertEqual(runtime.crashLines, [.init(name: "TextReplace", isPlugin: true, text: "Discord closed while this plugin was running. It is off until the next start.")])
        XCTAssertFalse(runtime.isOn(plugin()))
        XCTAssertTrue(runtime.host.store.isOn("TextReplace", byDefault: false), "the user's own choice stays")
        XCTAssertNil(runtime.host.phoenixMessage(1, "/hi", "1"))
        XCTAssertTrue(runtime.host.phoenixMessage(1, "`18:00`", "1")?.hasPrefix("<t:") == true, "the others go on")
        runtime.tryAgain()
        XCTAssertEqual(runtime.crashLines, [])
        XCTAssertEqual(runtime.host.phoenixMessage(1, "/hi", "1"), "hello", "at once")

        runtime = start(plugin: "TextReplace")
        runtime = start()
        XCTAssertTrue(runtime.isOn(plugin()), "tried again")
        runtime = start(plugin: "TextReplace")
        XCTAssertEqual(runtime.crashLine("TextReplace"), "Discord closed twice while this plugin was running. It stays off until you switch it on again.")
        runtime.setOn("TextReplace", true)
        XCTAssertNil(runtime.crashLine("TextReplace"))
        XCTAssertEqual(runtime.host.phoenixMessage(1, "/hi", "1"), "hello")

        runtime = start(feature: "clipboard")
        XCTAssertEqual(runtime.host.featuresOff, ["clipboard"])
        XCTAssertEqual(runtime.host.evaluate("JSON.parse(__native.hostInfo()).features.clipboard"), "no")
        XCTAssertTrue(runtime.crashLines[0].text.hasPrefix("Discord closed while this part of Cinder was running."))
        XCTAssertTrue(runtime.host.crashExplained)
        XCTAssertFalse(start().host.crashExplained)
    }

    /// A protecting plugin that a crash switched off: on for the user, and theirs to decide.
    func testProtectionAfterACrash() throws {
        let store = try defaults()
        SettingsStore(defaults: store).set("AnonymiseFileNames", "enabled", true)
        func start(crashedIn plugin: String?) -> CinderHost {
            let file = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)
            if let plugin {
                let before = Trail(file: file)
                before.phase(.open)
                before.set(.reactNative, plugin: Trail.id(plugin), feature: 0, step: .effect)
            }
            return CinderHost(defaults: store, trail: Trail(file: file))
        }
        var host = start(crashedIn: "AnonymiseFileNames")
        XCTAssertEqual([host.isOn("AnonymiseFileNames"), host.isOff("AnonymiseFileNames")], [true, true])
        XCTAssertFalse(host.running.contains("AnonymiseFileNames"))
        host.decide("AnonymiseFileNames", again: true)
        XCTAssertEqual([host.isOn("AnonymiseFileNames"), host.isOff("AnonymiseFileNames")], [true, false])
        host = start(crashedIn: "AnonymiseFileNames")
        host.decide("AnonymiseFileNames", again: false)
        XCTAssertEqual([host.isOn("AnonymiseFileNames"), host.isOff("AnonymiseFileNames")], [false, false])
        // Only for a plugin that is off after a crash.
        host.decide("TextReplace", again: true)
        XCTAssertFalse(host.isOn("TextReplace"))
        // One that is always on is left out too.
        host = start(crashedIn: "NoTrack")
        _ = host.evaluate("1")
        XCTAssertEqual([host.isOn("NoTrack"), host.isOff("NoTrack")], [true, true])
        XCTAssertFalse(host.running.contains("NoTrack"))
    }

    /// A plugin that protects something counts as on when nobody can say, and can always be switched off.
    func testProtectorsWithoutTheRuntime() throws {
        let store = try defaults(), host = CinderHost(defaults: store, trail: Trail(file: URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(UUID().uuidString)))
        XCTAssertEqual(host.protectors, ["NoTrack"], "the one that is always on")
        SettingsStore(defaults: store).set("AnonymiseFileNames", "enabled", true)
        XCTAssertEqual(Set(host.protectors), ["NoTrack", "AnonymiseFileNames"])
        host.decide("AnonymiseFileNames", again: false)
        XCTAssertFalse(host.isOn("AnonymiseFileNames"), "switched off, although no crash is the reason")
        store.set(Data("{broken".utf8), forKey: SettingsStore.key)
        XCTAssertEqual(Set(host.protectors), ["NoTrack", "AnonymiseFileNames", "SilentTyping", "IgnoreActivities", "GameActivityToggle"])
        XCTAssertFalse(host.isOn("TextReplace"), "one that protects nothing stays off")
        host.decide("SilentTyping", again: false)
        XCTAssertFalse(host.isOn("SilentTyping"), "there are settings again")
        XCTAssertEqual(Bundled.info.plugins.first { $0.name == "AnonymiseFileNames" }?.protectsLine, "Protects: file names")
    }

    /// In Discord's Phoenix client only messages and their files are held back, so nothing else may say that it is.
    @MainActor func testWhatPhoenixDoesntProtect() async throws {
        let store = try defaults(), runtime = CinderRuntime(defaults: store), host = runtime.host
        func find(_ name: String) throws -> Bundled.Plugin { try XCTUnwrap(Bundled.info.plugins.first { $0.name == name }) }
        let nothing = "Doesn’t protect anything in this version of Discord yet."
        let names = try find("AnonymiseFileNames"), typing = try find("SilentTyping"), always = try find("NoTrack"), other = try find("TextReplace")
        let session = host.connect("phoenix", features: ["message.send"]) { _, _, _ in }
        host.state(session, "message.send", "yes")
        runtime.refresh()
        try await until("status") { runtime.status["AnonymiseFileNames"]?.state == "no" }
        XCTAssertFalse(runtime.isAvailable(names))
        XCTAssertNil(runtime.protectionLine(names), "off")
        XCTAssertFalse(runtime.isTheUsers(names))
        runtime.setOn("AnonymiseFileNames", true)
        XCTAssertEqual(runtime.protectionLine(names)?.hasSuffix("isn’t sent without asking you."), true, "React Native asks")
        XCTAssertEqual(host.untold, [], "it is held there")

        host.isPhoenix = true
        XCTAssertEqual(runtime.protectionLine(names)?.hasSuffix("isn’t sent without asking you."), true, "Phoenix asks too")
        XCTAssertEqual(host.untold, [])
        for plugin in Bundled.info.plugins where plugin.protects != nil && !plugin.protectsMessages {
            XCTAssertEqual(runtime.protectionLine(plugin), nothing, plugin.name)
        }
        host.store.changesMessages = false
        XCTAssertEqual(runtime.protectionLine(names), "“Change my messages” is off, so it doesn’t protect anything.")
        host.store.changesMessages = true
        // Discord's requests don't come by Cinder: then that is so for all of them, in either client.
        host.unheld = .thisStart
        XCTAssertEqual(runtime.protectionLine(names), "Doesn’t protect anything in this start of Discord.")
        XCTAssertEqual(runtime.protectionLine(typing), nothing, "the next start changes nothing about that one")
        XCTAssertEqual(host.untold, [])
        host.unheld = .thisDiscord
        for plugin in Bundled.info.plugins where plugin.protects != nil {
            XCTAssertEqual(runtime.protectionLine(plugin), nothing, plugin.name)
            XCTAssertTrue(runtime.isTheUsers(plugin), plugin.name)
        }
        XCTAssertNil(runtime.protectionLine(other))
        XCTAssertFalse(host.protectsNothing(other))
        // The one that is always on isn't the user's choice. Each other one is told about once.
        XCTAssertTrue(host.isOn(always.name))
        XCTAssertEqual(host.untold, ["AnonymiseFileNames"])
        host.told(host.untold)
        XCTAssertEqual(host.untold, [])
        runtime.setOn(typing.name, true)
        XCTAssertEqual(host.untold, ["SilentTyping"])
        XCTAssertEqual(CinderHost(defaults: store).untold, [], "not before the client is known")
        host.told(["SilentTyping"])
        XCTAssertEqual(host.untold, [])
    }

    @MainActor func testDrafts() async throws {
        let store = try defaults(), runtime = CinderRuntime(defaults: store)
        XCTAssertFalse(runtime.welcomeSeen)
        XCTAssertEqual(try runtime.transform("test /brb"), "test /brb")
        runtime.completeWelcome()
        runtime.preferences.textReplace = true
        XCTAssertEqual(try runtime.transform("test /brb"), "test be right back")
        runtime.preferences.replace = "back soon"
        XCTAssertEqual(try runtime.transform("/brb"), "back soon")
        let restored = CinderRuntime(defaults: store)
        XCTAssertTrue(restored.welcomeSeen)
        XCTAssertEqual(try restored.transform("/brb"), "back soon")
        XCTAssertThrowsError(try restored.transform(String(repeating: "a", count: 4001)))
    }

    /// The settings claim that messages are changed only when they are, and give the real reason if not.
    @MainActor func testNotices() {
        let client = CinderClient()
        XCTAssertEqual(client.messages, .drafts)
        client.messages = .looking
        XCTAssertEqual(client.messages, .looking)
        for state in CinderMessagesState.allCases {
            XCTAssertEqual(state.notice(on: true) == nil, state == .active || state == .drafts, "\(state)")
            XCTAssertEqual(state.notice(on: false) == nil, state == .drafts, "\(state)")
            for text in [state.notice(on: true), state.notice(on: false)].compactMap({ $0.map { $0.title + $0.detail } }) {
                XCTAssertFalse(text.localizedCaseInsensitiveContains("preview"))
                XCTAssertFalse(text.contains("Phoenix"))
            }
        }
        XCTAssertFalse(CinderMessagesState.ready.notice(on: true)!.detail.contains("chat"), "opening a chat proves nothing")
        let details = [CinderMessagesState.looking, .ready, .leftOut, .skipped, .unsupported].map { $0.notice(on: true)!.detail }
        let skipped = [0, 1, 7].map { CinderMessagesState.skipped.notice(on: true, skipsLeft: $0)!.detail }
        XCTAssertTrue(skipped[0].hasSuffix("the next time you open Discord."))
        XCTAssertTrue(skipped[1].hasSuffix("after one more start."))
        XCTAssertTrue(skipped[2].hasSuffix("after 7 more starts."))
        XCTAssertEqual(Set(details).count, 5, "each reason has its own text")
    }
}
