import SwiftUI
import UniformTypeIdentifiers
import CinderRuntime

// iOS provides only the text explicitly shared into this action.
final class ActionViewController: UIViewController {
    private let runtime = CinderRuntime()
    private var started = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        guard let input = providers.first(where: { $0.canLoadObject(ofClass: NSString.self) }) else {
            presentDraft(items.first?.attributedContentText?.string)
            return
        }
        input.loadObject(ofClass: NSString.self) { [weak self] value, _ in
            let draft = value as? String
            DispatchQueue.main.async { self?.presentDraft(draft) }
        }
    }

    private func presentDraft(_ draft: String?) {
        let view = DraftAction(runtime: runtime, draft: draft) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
        let controller = UIHostingController(rootView: view)
        addChild(controller)
        controller.view.frame = self.view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        self.view.addSubview(controller.view)
        controller.didMove(toParent: self)
    }
}

private struct DraftAction: View {
    @ObservedObject var runtime: CinderRuntime
    let draft: String?
    let finish: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                if !runtime.welcomeSeen {
                    CinderWelcome { runtime.completeWelcome() }
                } else {
                    Form {
                        Section {
                            NavigationLink("Plugin settings") {
                                CinderSettings(runtime: runtime)
                            }
                        } footer: {
                            Text("\(runtime.active.count) active. Choose a plugin to change the preview.")
                        }
                        Section("Preview") {
                            if let draft, !draft.isEmpty {
                                if let output = try? runtime.transform(draft), !output.isEmpty {
                                    Text(verbatim: output).textSelection(.enabled)
                                    Button {
                                        UIPasteboard.general.string = output
                                        finish()
                                    } label: {
                                        Label("Copy and close", systemImage: "doc.on.doc")
                                    }
                                } else {
                                    Text(runtime.error ?? "Choose a shorter selection or adjust your shortcut.")
                                }
                            } else {
                                Text("Select plain text and share it with Cinder.")
                            }
                        }
                    }.navigationTitle("Cinder")
                }
            }.toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: finish) }
            }
        }.tint(.orange)
    }
}
