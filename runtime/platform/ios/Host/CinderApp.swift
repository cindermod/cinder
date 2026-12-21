import SwiftUI
import CinderRuntime

@main
struct CinderApp: App {
    @StateObject private var runtime = CinderRuntime()
    @State private var draft = ""
    @State private var tab = 0

    var body: some Scene {
        WindowGroup {
            if runtime.welcomeSeen {
                TabView(selection: $tab) {
                    NavigationStack {
                        Form {
                            Section("Draft") {
                                TextField("Try /brb or `18:00`", text: $draft, axis: .vertical)
                                    .lineLimit(4...12).autocorrectionDisabled()
                                    .textInputAutocapitalization(.never)
                            }
                            Section("Preview") {
                                if let output = try? runtime.transform(draft) {
                                    if output.isEmpty {
                                        Text("Type a message above to preview it.").foregroundStyle(.secondary)
                                    } else {
                                        Text(verbatim: output).textSelection(.enabled)
                                        ShareLink(item: output) { Label("Share draft", systemImage: "square.and.arrow.up") }
                                    }
                                } else {
                                    Text(runtime.error ?? "Keep the draft and preview to 4,000 characters each.")
                                }
                            }
                            Section {
                                Button { tab = 1 } label: {
                                    Label("Plugins · " + String(runtime.active.count) + " active", systemImage: "puzzlepiece.extension")
                                }
                            } footer: { Text("Only the draft you choose to share leaves this app.") }
                        }.navigationTitle("Cinder")
                    }.tabItem { Label("Compose", systemImage: "square.and.pencil") }.tag(0)
                    NavigationStack { CinderSettings(runtime: runtime) }
                        .tabItem { Label("Settings", systemImage: "gearshape") }.tag(1)
                }.tint(.orange)
            } else {
                CinderWelcome { tab = 1; runtime.completeWelcome() }
            }
        }
    }
}
