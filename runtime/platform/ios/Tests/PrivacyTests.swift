import SwiftUI
import XCTest
@testable import CinderRuntime

/// What must never leave Cinder: messages, ids and keys. All of them here are made up.
final class PrivacyTests: XCTestCase {
    private let message = "meet me at the old harbour", id = "183749027364918273", key = "9f1c-made-up-key:fx"

    /// A keychain in memory. broken: takes nothing, as one without the right to use it.
    private final class Secrets: SecretStore, @unchecked Sendable {
        var all: [String: String] = [:], broken = false
        func value(_ account: String) -> String? { all[account] }
        func set(_ account: String, _ value: String?) -> Bool { if broken { return false }; all[account] = value; return true }
        func removeAll() -> Bool { if broken { return false }; all = [:]; return true }
    }
    private final class Lines: @unchecked Sendable {
        private let lock = NSLock()
        private var kept: [String] = []
        func add(_ line: String) { lock.withLock { kept.append(line) } }
        var all: [String] { lock.withLock { kept } }
    }

    private func newDefaults() throws -> UserDefaults {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { store.removePersistentDomain(forName: suite) }
        return store
    }
    private func newFolder() -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return folder
    }
    /// Everything of Cinder's in the defaults, as text.
    private func saved(_ store: UserDefaults) -> String {
        store.dictionaryRepresentation().filter { $0.key.hasPrefix("Cinder.") }
            .map { "\($0.key) \(($0.value as? Data).map { String(decoding: $0, as: UTF8.self) } ?? "\($0.value)")" }.sorted().joined(separator: "\n")
    }
    private func newHost(_ store: UserDefaults, _ secrets: Secrets, _ system: Lines, folder: URL? = nil) -> CinderHost {
        let names = Set(Bundled.info.plugins.map(\.name) + Bundled.info.features)
        return CinderHost(defaults: store, trail: Trail(file: nil), secrets: secrets, folder: folder ?? newFolder(), log: CinderLog(names: names) { system.add("\($0) \($1)") })
    }

    // MARK: secret settings

    func testWhichSettingsAreSecret() {
        XCTAssertEqual(Bundled.secrets["Translate"], ["deeplApiKey", "kagiSession"])
        XCTAssertEqual(Bundled.info.plugins.first { $0.name == "TextReplace" }?.keeps, true)
        XCTAssertNil(Bundled.info.plugins.first { $0.name == "SendTimestamps" }?.keeps)
    }

    func testASecretIsOnlyInTheKeychain() throws {
        let defaults = try newDefaults(), secrets = Secrets()
        secrets.all["Translate.deeplApiKey"] = "of an installation that was deleted"
        let store = SettingsStore(defaults: defaults, secrets: secrets), before = store.generation
        XCTAssertNil(store.value("Translate", "deeplApiKey"), "what the keychain kept of an earlier installation isn't used")
        for n in 1...key.count { store.set("Translate", "deeplApiKey", String(key.prefix(n))) }   // as it is typed
        store.set("Translate", "service", "deepl")
        XCTAssertEqual(store.value("Translate", "deeplApiKey") as? String, key)
        XCTAssertEqual(secrets.all, ["Translate.deeplApiKey": key])
        XCTAssertGreaterThan(store.generation, before)
        XCTAssertFalse(saved(defaults).contains(key.prefix(4)), saved(defaults))
        XCTAssertEqual(store.plugin("Translate")?.keys.sorted(), ["service"], "not among all settings of a plugin either")
        store.set("Translate", "deeplApiKey", "")
        XCTAssertEqual(secrets.all, [:])
        XCTAssertNil(store.value("Translate", "deeplApiKey"))
    }

    func testAPlainValueMoves() throws {
        let defaults = try newDefaults(), secrets = Secrets()
        func plain() { defaults.set(Data(#"{"plugins":{"Translate":{"enabled":true,"deeplApiKey":"\#(key)","kagiSession":""}}}"#.utf8), forKey: SettingsStore.key) }
        plain()
        secrets.broken = true
        var store = SettingsStore(defaults: defaults, secrets: secrets)
        XCTAssertEqual(store.value("Translate", "deeplApiKey") as? String, key)
        XCTAssertFalse(store.keepsSecrets)
        XCTAssertTrue(saved(defaults).contains(key), "it isn't lost while the keychain doesn't take it")
        secrets.broken = false
        store = SettingsStore(defaults: defaults, secrets: secrets)
        XCTAssertEqual(store.value("Translate", "deeplApiKey") as? String, key)
        XCTAssertTrue(store.isOn("Translate", byDefault: false))
        XCTAssertEqual(secrets.all, ["Translate.deeplApiKey": key])
        XCTAssertFalse(saved(defaults).contains(key) || saved(defaults).contains("kagiSession"), saved(defaults))
        plain()   // somebody else writes it again, while this one is there
        XCTAssertEqual(store.plugin("Translate")?.keys.sorted(), ["enabled"])
        XCTAssertFalse(saved(defaults).contains(key))
    }

    func testAKeychainThatDoesntWork() throws {
        let defaults = try newDefaults(), secrets = Secrets()
        secrets.broken = true
        let store = SettingsStore(defaults: defaults, secrets: secrets)
        store.set("Translate", "deeplApiKey", key)
        XCTAssertEqual(store.value("Translate", "deeplApiKey") as? String, key, "until the app closes")
        XCTAssertFalse(store.keepsSecrets)
        XCTAssertFalse(saved(defaults).contains(key), "never in the plain settings instead")
        XCTAssertNil(SettingsStore(defaults: defaults, secrets: secrets).value("Translate", "deeplApiKey"))
    }

    func testTheRealKeychain() throws {
        let chain = Keychain(service: "Cinder.test." + UUID().uuidString)
        guard chain.set("a", "1") else { throw XCTSkip("this build may not use the keychain") }
        XCTAssertTrue(chain.set("a", "2") && chain.set("b", "3"))
        XCTAssertEqual([chain.value("a"), chain.value("b"), chain.value("c")], ["2", "3", nil])
        XCTAssertTrue(chain.set("a", nil) && chain.set("a", nil))
        XCTAssertNil(chain.value("a"))
        XCTAssertTrue(chain.removeAll() && chain.removeAll())
        XCTAssertNil(chain.value("b"))
    }

    // MARK: the log

    func testNothingReachesTheSystemsLog() throws {
        let defaults = try newDefaults(), system = Lines(), host = newHost(defaults, Secrets(), system)
        host.onReport = { system.add($0) }
        host.store.set("Translate", "enabled", true)
        host.store.set("Translate", "kagiSession", key)
        let text = "\(message) \(id) \(key)"
        for script in [
            "__cinder.runAs('Translate', () => { for (const f of ['log', 'info', 'warn', 'error', 'debug']) console[f]('\(text)', { id: '\(id)' }, new Error('\(text)')); })",
            "console.error('\(text)')",
            "__native.log('error', '\(text)', '\(message)')",      // a name there is none of
            "__native.log('\(message)', '\(text)')",
            "__link.log('error', '\(text)', 'Translate')",
            "__cinder.runAs('Translate', () => { throw new Error('\(text)'); })",
            "__cinder.runAs('Translate', () => { Promise.reject(new Error('\(text)')).catch(e => console.error('failed', e)); })",
            "__native.settingSet('Translate', 'kagiSession', '\(text)')",   // no JSON
        ] { _ = host.evaluate(script) }
        _ = host.evaluate("1")
        XCTAssertGreaterThan(system.all.count, 10)
        XCTAssertTrue(system.all.contains("true error Translate"), "\(system.all)")
        XCTAssertTrue(system.all.contains("false warning Translate"), "\(system.all)")
        for line in system.all { XCTAssertNotNil(line.range(of: "^((true|false) (error|warning|note|exception) [A-Za-z.]+|exception)$", options: .regularExpression), line) }
        for secret in [message, "harbour", id, key] {
            XCTAssertFalse(system.all.joined().contains(secret), secret)
            XCTAssertFalse(saved(defaults).contains(secret), secret)
        }
        // The user's own log has the text, and even that not the key.
        let own = host.log.lines.map(\.text).joined(separator: "\n")
        XCTAssertTrue(own.contains(message) && own.contains(id))
        XCTAssertFalse(own.contains(key))
        host.log.clear()
        XCTAssertEqual(host.log.lines, [])
    }

    func testTheLogIsSmall() {
        let log = CinderLog(names: ["Translate"]) { _, _ in }
        log.hide("key with a space")
        for i in 0..<CinderLog.most + 5 { log.add(.note, "Translate", "\(i) " + String(repeating: "x", count: 50_000)) }
        XCTAssertEqual(log.lines.count, CinderLog.most)
        XCTAssertTrue(log.lines[0].text.hasPrefix("5 "))
        XCTAssertTrue(log.lines.allSatisfy { $0.text.count <= CinderLog.longest })
        log.add(.note, "", "https://example.com/?k=key%20with%20a%20space and key with a space")
        XCTAssertEqual(log.lines.last?.text, "https://example.com/?k=••• and •••")
    }

    // MARK: reset

    func testAResetDeletesEverything() throws {
        let defaults = try newDefaults(), secrets = Secrets(), folder = newFolder(), system = Lines()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for name in ["react-native.plist", "phoenix.plist", "running"] { try Data(name.utf8).write(to: folder.appendingPathComponent(name)) }
        defaults.set(Data(#"{"textReplace":true,"timestamps":true,"find":"/hi","replace":"hello"}"#.utf8), forKey: "Cinder.iOS.plugins.v1")
        defaults.set(true, forKey: CinderRuntime.welcome)
        defaults.set(["same": 3], forKey: "Cinder.iOS.messages")
        defaults.set("Discord's", forKey: "SomethingElse")
        let host = newHost(defaults, secrets, system, folder: folder)
        let session = host.connect("test", features: ["message.send"]) { _, _, _ in }
        host.state(session, "message.send", "yes")
        XCTAssertEqual(host.phoenixMessage(session, "/hi", "1"), "hello")
        host.store.changesMessages = false
        host.store.set("Translate", "deeplApiKey", key)
        host.crashes.switched("TextReplace", on: true)
        // A plugin's own data, and more that waits to be saved while the reset comes.
        XCTAssertNotNil(host.evaluate("const D = __phone.load('@api/DataStore'); D.set('list', '\(message)'); __native.dataSave(JSON.stringify({ a: '\(message)' })); console.error('\(message)')"))
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("datastore.json").path))

        let told = expectation(forNotification: CinderHost.forgot, object: host), done = expectation(description: "done")
        host.forget { XCTAssertTrue($0); done.fulfill() }
        wait(for: [told, done], timeout: 30)
        XCTAssertEqual(saved(defaults), "")
        XCTAssertEqual(defaults.string(forKey: "SomethingElse"), "Discord's")
        XCTAssertEqual(secrets.all, [:])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["running"])
        XCTAssertFalse(host.log.lines.contains { $0.text.contains(message) })

        // It goes on as after an installation, also after the time in which data would have been saved.
        XCTAssertNil(host.phoenixMessage(session, "/hi", "1"))
        XCTAssertFalse(host.running.contains("TextReplace"))
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertEqual(host.evaluate("String(__native.dataLoad())"), "null")
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appendingPathComponent("datastore.json").path))
        host.store.set("TextReplace", "enabled", true)
        host.store.set("TextReplace", "stringRules", [["id": "1", "name": "", "find": "/new", "replace": "works", "onlyIfIncludes": ""]])
        host.changed("TextReplace", "stringRules")
        XCTAssertEqual(host.phoenixMessage(session, "/new /hi", "1"), "works /hi")
        _ = host.store.forget()

        // And the next start finds nothing old.
        let next = newHost(defaults, secrets, system, folder: folder)
        XCTAssertNil(next.store.value("Translate", "deeplApiKey"))
        XCTAssertTrue(next.changesMessages)
        XCTAssertEqual(next.crashes.lines, [])
        XCTAssertFalse(next.isOn("TextReplace"))
        XCTAssertFalse(CinderRuntime(host: next).welcomeSeen)
        XCTAssertEqual(next.evaluate("String(__native.dataLoad())"), "null")
    }

    // MARK: the web

    /// Answers as a server would, without a network.
    private final class Server: URLProtocol {
        static let lock = NSLock()
        static var asked: [URLRequest] = []
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            Self.lock.withLock { Self.asked.append(request) }
            let url = request.url!, parts = url.path.split(separator: "/").map(String.init)
            func respond(_ status: Int, _ headers: [String: String] = [:]) -> HTTPURLResponse { HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)! }
            if parts.first == "to" {   // /to/<scheme>/<host>/...: a redirect there
                var next = request
                next.url = URL(string: parts[1] + "://" + parts[2...].joined(separator: "/"))
                client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: respond(302))
                client?.urlProtocol(self, didReceive: respond(302), cacheStoragePolicy: .notAllowed)   // for who doesn't follow it
                client?.urlProtocolDidFinishLoading(self)
                return
            }
            let size = Int(parts.last ?? "") ?? 10
            client?.urlProtocol(self, didReceive: respond(200, parts.first == "says" ? ["Content-Length": String(size)] : [:]), cacheStoragePolicy: .allowed)
            for _ in 0..<max(1, size / 1000) { client?.urlProtocol(self, didLoad: Data(count: min(size, 1000))) }
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private func load(_ address: String, headers: [String: String] = [:], stay: Bool = false, allows: @escaping (URL) -> Bool = Web.allows) -> Web.Answer {
        Server.lock.withLock { Server.asked = [] }
        let web = Web(protocols: [Server.self]), done = expectation(description: address)
        var request = URLRequest(url: URL(string: address)!), out: Web.Answer = .failure(.failed(0))
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        web.load(request, largest: 5000, stay: stay, allows: allows) { out = $0; done.fulfill() }
        wait(for: [done], timeout: 10)
        return out
    }
    private func failure(_ answer: Web.Answer) -> Web.Failure? { if case let .failure(why) = answer { return why } else { return nil } }

    func testWebOnlyHttpsAndNotTooMuch() throws {
        XCTAssertEqual(try load("https://a.example/4000").get().1.count, 4000)
        for bad in ["http://a.example/1", "https://name:word@a.example/1", "file:///etc/hosts", "data:text/plain,x"] {
            XCTAssertEqual(failure(load(bad)), .notAllowed, bad)
            XCTAssertEqual(Server.lock.withLock { Server.asked.count }, 0, bad)
        }
        XCTAssertEqual(failure(load("https://a.example/9000")), .tooLarge)
        XCTAssertEqual(failure(load("https://a.example/says/9000")), .tooLarge)
    }

    func testRedirectsAreCheckedAgain() throws {
        XCTAssertEqual(failure(load("https://a.example/to/http/a.example/1")), .notAllowed)
        XCTAssertEqual(Server.lock.withLock { Server.asked.count }, 1)
        XCTAssertEqual(try load("https://a.example/to/http/a.example/1", stay: true).get().0.statusCode, 302)
        let headers = ["Cookie": "kagi_session=\(key)", "Authorization": key, "X-Api-Key": key, "Accept": "text/plain"]
        XCTAssertEqual(try load("https://a.example/to/https/b.example/100", headers: headers).get().1.count, 100)
        let other = try XCTUnwrap(Server.lock.withLock { Server.asked.last })
        XCTAssertEqual(other.url?.host, "b.example")
        XCTAssertFalse("\(other.allHTTPHeaderFields ?? [:])".contains(key), "no key for another host")
        XCTAssertEqual(other.value(forHTTPHeaderField: "Accept"), "text/plain")
        _ = try load("https://a.example/to/https/a.example/100", headers: ["X-Api-Key": key]).get()
        XCTAssertEqual(Server.lock.withLock { Server.asked.last }?.value(forHTTPHeaderField: "X-Api-Key"), key, "the same host")
    }

    func testPicturesComeOnlyFromDiscord() async throws {
        for good in ["https://cdn.discordapp.com/avatars/1/a.png", "https://MEDIA.discordapp.net/x"] { XCTAssertTrue(Pictures.allows(URL(string: good)!), good) }
        for bad in ["http://cdn.discordapp.com/a.png", "https://cdn.discordapp.com.example/a.png", "https://example.com/a.png", "https://discord.com/api/v9/users/@me",
                    "https://cdn.discordapp.com:8443/a.png", "https://x@cdn.discordapp.com/a.png", "data:image/png;base64,AA"] { XCTAssertFalse(Pictures.allows(URL(string: bad)!), bad) }
        XCTAssertEqual(failure(load("https://cdn.discordapp.com/to/https/tracker.example/1", allows: Pictures.allows)), .notAllowed)
        let none = await Pictures.load("https://example.com/a.png")
        XCTAssertNil(none)
        let large = UIGraphicsImageRenderer(size: CGSize(width: 1500, height: 750), format: { let f = UIGraphicsImageRendererFormat(); f.scale = 1; return f }()).pngData { UIColor.red.setFill(); $0.fill($0.format.bounds) }
        XCTAssertEqual(Pictures.small(large)?.size, CGSize(width: 960, height: 480))
        XCTAssertNil(Pictures.small(Data("no picture".utf8)))
    }
}
