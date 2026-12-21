import XCTest
import SwiftUI
import CinderRuntime

final class ComposerTests: XCTestCase {
    @MainActor func testChosenOutputOnly() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let runtime = CinderRuntime(defaults: store)
        var inserts: [String] = []
        let model = ComposerModel(runtime: runtime) { inserts.append($0) }
        runtime.preferences.textReplace = true
        model.addShortcut()
        XCTAssertTrue(inserts.isEmpty)
        runtime.completeWelcome()
        model.addShortcut()
        XCTAssertEqual(inserts, ["be right back"])
        model.editing = true
        model.choose(ComposerModel.shortcuts[1])
        model.addShortcut()
        XCTAssertEqual(inserts.count, 1)
        model.editing = false
        model.addShortcut()
        XCTAssertEqual(inserts.last, "on my way")
        model.addTime()
        XCTAssertEqual(inserts.count, 2)
        runtime.preferences.timestamps = true
        model.minutes = 1080
        model.addTime()
        XCTAssertEqual(inserts.last, try runtime.transform("`18:00`"))
        XCTAssertTrue(inserts.last?.hasPrefix("<t:") == true)
        let reloaded = CinderRuntime(defaults: store)
        XCTAssertTrue(reloaded.welcomeSeen)
        XCTAssertEqual(try reloaded.transform("/omw"), "on my way")
    }

    @MainActor func testCompactPanelRendering() async throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let runtime = CinderRuntime(defaults: store)
        let model = ComposerModel(runtime: runtime) { _ in XCTFail("Rendering must not insert text") }
        for state in ["Welcome", "Settings", "Insert"] {
            if state == "Settings" {
                runtime.completeWelcome()
                runtime.preferences.textReplace = true
                runtime.preferences.timestamps = true
            }
            model.editing = state == "Settings"
            let panel = ComposerPanel(model: model).frame(width: 375, height: 230)
                .background(Color(white: 0.1)).environment(\.colorScheme, .dark)
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            let container = UIViewController()
            window.rootViewController = container
            window.isHidden = false
            defer { window.isHidden = true }
            let host = UIHostingController(rootView: panel)
            container.addChild(host)
            host.view.frame = CGRect(x: 0, y: 120, width: 375, height: 230)
            container.view.addSubview(host.view)
            host.didMove(toParent: container)
            host.view.layoutIfNeeded()
            try await Task.sleep(nanoseconds: 160_000_000)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(size: host.view.bounds.size, format: format).image { _ in
                XCTAssertTrue(host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true))
            }
            XCTAssertEqual(image.size, CGSize(width: 375, height: 230))
            let attachment = XCTAttachment(image: image)
            attachment.name = "Cinder " + state
            attachment.lifetime = .keepAlways
            add(attachment)
        }
    }

    func testEmbeddedComposerRequestsNoOpenAccess() throws {
        let dir = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let bundle = try XCTUnwrap(Bundle(url: dir.appendingPathComponent("CinderComposer.appex")))
        let ext = try XCTUnwrap(bundle.infoDictionary?["NSExtension"] as? [String: Any])
        XCTAssertEqual(ext["NSExtensionPointIdentifier"] as? String, "com.apple.keyboard-service")
        let attrs = try XCTUnwrap(ext["NSExtensionAttributes"] as? [String: Any])
        XCTAssertEqual(attrs["RequestsOpenAccess"] as? Bool, false)
    }
}
