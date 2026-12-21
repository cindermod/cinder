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
}
