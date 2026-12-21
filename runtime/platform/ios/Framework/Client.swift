import SwiftUI
import UIKit

/// A source-linked client's entry point. The host owns the lifecycle, navigation
/// and draft. No background listeners or automatic access to the host's UI.
@MainActor
@objc(CinderClient)
public final class CinderClient: NSObject {
    private let runtime: CinderRuntime
    private weak var onboarding: UIViewController?

    /// How to open the settings again in this host, shown under the welcome.
    @objc public var settingsHint: String?

    /// What happens to the messages the user sends. A loader keeps this true; the settings show it.
    @objc public var messages: CinderMessagesState {
        get { runtime.messages }
        set { runtime.messages = newValue }
    }

    /// While `messages` is skipped: how many starts after this one leave them alone too.
    @objc public var skipsLeft: Int {
        get { runtime.skipsLeft }
        set { runtime.skipsLeft = newValue }
    }

    /// True when Cinder's row in Discord's settings is left out after a crash.
    @objc public var rowLeftOut: Bool {
        get { runtime.rowLeftOut }
        set { runtime.rowLeftOut = newValue }
    }

    @objc public override convenience init() {
        self.init(runtime: CinderRuntime())
    }

    /// With the host whose plugins the app's hooks use.
    @objc public convenience init(host: CinderHost) {
        self.init(runtime: CinderRuntime(host: host))
    }

    public init(runtime: CinderRuntime) {
        self.runtime = runtime
        super.init()
    }

    /// Call from a visible host scene. A dismissed, unfinished welcome can
    /// be retried. Two scenes cannot present the same welcome concurrently.
    @objc public func welcomeControllerIfNeeded() -> UIViewController? {
        guard !runtime.welcomeSeen, onboarding == nil else { return nil }
        let controller = UIHostingController(rootView: ClientSetup(runtime: runtime, showWelcome: true, hint: settingsHint))
        controller.modalPresentationStyle = .fullScreen
        onboarding = controller
        return controller
    }

    /// Present this from the client's settings menu.
    @objc public func settingsController() -> UIViewController {
        UIHostingController(rootView: ClientSetup(runtime: runtime, showWelcome: false, hint: settingsHint))
    }

    /// Call once for the draft the user has chosen to preview. The host
    /// decides whether the result should replace the draft or be discarded.
    @objc(previewDraft:error:)
    public func previewDraft(_ draft: String) throws -> String {
        try runtime.transform(draft)
    }
}

private struct ClientSetup: View {
    @ObservedObject var runtime: CinderRuntime
    let showWelcome: Bool
    let hint: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            if showWelcome && !runtime.welcomeSeen {
                CinderWelcome(hint: hint) { runtime.completeWelcome() }
            } else {
                CinderSettings(runtime: runtime)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { dismiss() }
                        }
                    }
            }
        }.tint(.orange)
    }
}
