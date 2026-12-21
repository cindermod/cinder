import XCTest

final class ActionTests: XCTestCase {
    func testEmbeddedPlainTextAction() throws {
        let directory = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let action = try XCTUnwrap(Bundle(url: directory.appendingPathComponent("CinderAction.appex")))
        let hostID = try XCTUnwrap(Bundle.main.bundleIdentifier)
        XCTAssertEqual(action.bundleIdentifier, hostID + ".CinderAction")
        let config = try XCTUnwrap(action.infoDictionary?["NSExtension"] as? [String: Any])
        XCTAssertEqual(config["NSExtensionPointIdentifier"] as? String, "com.apple.ui-services")
        XCTAssertEqual(config["NSExtensionPrincipalClass"] as? String, "CinderAction.ActionViewController")
        let attrs = try XCTUnwrap(config["NSExtensionAttributes"] as? [String: Any])
        let rule = try XCTUnwrap(attrs["NSExtensionActivationRule"] as? [String: Bool])
        XCTAssertEqual(rule, ["NSExtensionActivationSupportsText": true])
    }
}
