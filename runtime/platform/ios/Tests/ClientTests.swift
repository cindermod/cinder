import XCTest
import CinderRuntime

final class ClientTests: XCTestCase {
    @MainActor func testHostLifecycle() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let runtime = CinderRuntime(defaults: store)
        let client = CinderClient(runtime: runtime)
        XCTAssertTrue(client.responds(to: NSSelectorFromString("previewDraft:error:")))
        let first = try XCTUnwrap(client.welcomeControllerIfNeeded())
        first.loadViewIfNeeded()
        XCTAssertNil(client.welcomeControllerIfNeeded())
        XCTAssertFalse(runtime.welcomeSeen)
        runtime.completeWelcome()
        let settings = client.settingsController()
        settings.loadViewIfNeeded()
        XCTAssertFalse(settings === first)
        let input = "test /brb `18:00`"
        XCTAssertEqual(try client.previewDraft(input), input)
        runtime.preferences.textReplace = true
        runtime.preferences.timestamps = true
        let output = try client.previewDraft(input)
        XCTAssertTrue(output.hasPrefix("test be right back <t:"))
        let relaunched = CinderClient(runtime: CinderRuntime(defaults: store))
        XCTAssertNil(relaunched.welcomeControllerIfNeeded())
        XCTAssertEqual(try relaunched.previewDraft(input), output)
        XCTAssertThrowsError(try relaunched.previewDraft(String(repeating: "a", count: 4001)))
    }
}
