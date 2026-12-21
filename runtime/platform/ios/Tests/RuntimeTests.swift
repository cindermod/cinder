import XCTest
import CinderRuntime

final class RuntimeTests: XCTestCase {
    @MainActor func testShortcutValidation() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let runtime = CinderRuntime(defaults: store)
        runtime.preferences.textReplace = true
        runtime.preferences.replace = "$& $' $1"
        XCTAssertEqual(try runtime.transform("/brb later"), "$& $' $1 later")
        runtime.preferences.replace = String(repeating: "a", count: 257)
        XCTAssertNotNil(runtime.error)
        XCTAssertThrowsError(try runtime.transform("/brb"))
        XCTAssertEqual(CinderRuntime(defaults: store).preferences.replace, "$& $' $1")
        runtime.preferences.replace = "ok"
        XCTAssertNil(runtime.error)
        XCTAssertEqual(try runtime.transform("/brb"), "ok")
    }

    @MainActor func testLifecycle() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let runtime = CinderRuntime(defaults: store)
        XCTAssertNil(runtime.error)
        XCTAssertFalse(runtime.welcomeSeen)
        XCTAssertEqual(try runtime.transform("test /brb"), "test /brb")
        runtime.completeWelcome()
        runtime.preferences.textReplace = true
        XCTAssertEqual(runtime.active, ["TextReplace"])
        XCTAssertEqual(try runtime.transform("test /brb"), "test be right back")
        runtime.preferences.replace = "back soon"
        XCTAssertEqual(try runtime.transform("/brb"), "back soon")
        runtime.preferences.timestamps = true
        XCTAssertTrue(try runtime.transform("`18:00`").hasPrefix("<t:"))
        let restored = CinderRuntime(defaults: store)
        XCTAssertTrue(restored.welcomeSeen)
        XCTAssertEqual(restored.active.count, 2)
        XCTAssertEqual(try restored.transform("/brb"), "back soon")
        restored.preferences.textReplace = false
        XCTAssertEqual(try restored.transform("/brb"), "/brb")
        XCTAssertThrowsError(try restored.transform(String(repeating: "a", count: 4001)))
    }

    /// The engine used for sent messages follows the settings screen's saved values.
    @MainActor func testMessagesFollowSettings() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let messages = CinderMessages(defaults: store)
        let send = { (text: String) in
            await Task.detached { messages.transform(text, channel: "1") }.value
        }
        var out = await send("/brb")
        XCTAssertNil(out)
        let settings = CinderRuntime(defaults: store)
        settings.preferences.textReplace = true
        out = await send("/brb now")
        XCTAssertEqual(out, "be right back now")
        settings.preferences.find = "/hi"
        settings.preferences.replace = "hello"
        out = await send("/hi /brb")
        XCTAssertEqual(out, "hello /brb")
        settings.preferences.timestamps = true
        out = await send("`18:00`")
        XCTAssertTrue(out?.hasPrefix("<t:") == true)
        out = await send(String(repeating: "a", count: 4001))
        XCTAssertNil(out)
        settings.preferences.textReplace = false
        settings.preferences.timestamps = false
        out = await send("/hi `18:00`")
        XCTAssertNil(out)
    }

    /// React Native sends from its JavaScript thread, a plain NSThread with the default 512 KB stack.
    @MainActor func testMessagesOnReactNativesThread() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let settings = CinderRuntime(defaults: store)
        settings.preferences.textReplace = true
        settings.preferences.timestamps = true
        settings.preferences.find = "/hi"
        settings.preferences.replace = "hello"
        let messages = CinderMessages(defaults: store)
        for stack in [1024, 512, 256] {
            let done = expectation(description: "\(stack) KB")
            let thread = Thread {
                XCTAssertEqual(messages.transform("/hi jjj", channel: "1"), "hello jjj", "\(stack) KB")
                XCTAssertEqual(CinderMessages(defaults: store).transform("/hi", channel: "1"), "hello", "new engine, \(stack) KB")
                done.fulfill()
            }
            thread.stackSize = stack * 1024
            thread.start()
            await fulfillment(of: [done], timeout: 20)
        }
    }

    /// The words the loader counts say what happened and carry nothing from the message.
    @MainActor func testOutcomes() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let messages = CinderMessages(defaults: store)
        func outcome(_ text: String) -> String {
            var word = ""
            _ = messages.transform(text, channel: "1") { word = $0 }
            return word
        }
        XCTAssertEqual(messages.prepare(), "off")
        XCTAssertEqual(outcome("/brb"), "off")
        let settings = CinderRuntime(defaults: store)
        settings.preferences.textReplace = true
        XCTAssertEqual(messages.prepare(), "ready")
        XCTAssertEqual(messages.plugins, ["TextReplace"])
        XCTAssertEqual(outcome("/brb"), "changed")
        XCTAssertEqual(outcome("hello"), "same")
        XCTAssertEqual(outcome(String(repeating: "a", count: 4001)), "too-long")
        settings.preferences.textReplace = false
        XCTAssertEqual(outcome("/brb"), "off")
        XCTAssertEqual(messages.plugins, [])
    }

    @MainActor func testSettingsSayWhenPluginsCantAct() {
        let client = CinderClient()
        XCTAssertFalse(client.insideDiscord)
        client.insideDiscord = true
        XCTAssertFalse(client.actsOnMessages)
        client.actsOnMessages = true
        XCTAssertTrue(client.actsOnMessages)
    }
}
