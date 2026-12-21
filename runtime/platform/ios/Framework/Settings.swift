import SwiftUI

public struct CinderSettings: View {
    @ObservedObject private var runtime: CinderRuntime
    public init(runtime: CinderRuntime) { self.runtime = runtime }

    public var body: some View {
        Form {
            if runtime.insideDiscord && !runtime.actsOnMessages {
                Section {
                    Label("Plugins don’t change your messages here yet", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                        .accessibilityIdentifier("messagesUnavailable")
                } footer: {
                    Text("Cinder can’t reach messages in the Discord interface that is running now (Phoenix). Your choices are saved for when it can.")
                }
            }
            Section {
                Toggle("Text Replace", isOn: $runtime.preferences.textReplace)
                    .accessibilityIdentifier("textReplace")
                if runtime.preferences.textReplace {
                    TextField("Shortcut", text: $runtime.preferences.find)
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                    TextField("Replacement", text: $runtime.preferences.replace, axis: .vertical)
                }
            } header: { Text("Plugins") } footer: {
                Text(runtime.actsOnMessages ? "Replaces the shortcut in messages you send or edit." : runtime.insideDiscord ? "Not used in this interface yet." : "Expand a shortcut in a draft. Start with /brb for “be right back”.")
            }
            Section {
                Toggle("Send Timestamps", isOn: $runtime.preferences.timestamps)
                    .accessibilityIdentifier("timestamps")
            } footer: { Text(verbatim: "Type a time between backticks, like `18:00`, for Discord’s local time format.") }
            Section {
                LabeledContent("Active plugins", value: runtime.insideDiscord && !runtime.actsOnMessages ? "None here" : String(runtime.active.count))
                if let error = runtime.error { Text(error).foregroundStyle(.red) }
            } footer: { Text(runtime.actsOnMessages ? "Plugins run on this phone, on the messages you send or edit." : runtime.insideDiscord ? "Saved, but not used in this interface yet." : "Plugins run locally on the drafts you choose to preview.") }
        }
        .navigationTitle("Cinder Settings")
        .animation(.easeInOut(duration: 0.2), value: runtime.preferences.textReplace)
    }
}

public struct CinderWelcome: View {
    private let hint: String?
    private let proceed: () -> Void
    public init(hint: String? = nil, proceed: @escaping () -> Void) {
        self.hint = hint
        self.proceed = proceed
    }
    public var body: some View {
        VStack(spacing: 17) {
            Spacer()
            Image(systemName: "flame.fill")
                .font(.system(size: 66)).foregroundStyle(.orange.gradient)
            Text("Welcome to Cinder").font(.largeTitle.bold()).multilineTextAlignment(.center)
            Text("Choose your plugins and see what they change before you send a message.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            if let hint {
                Text(hint).font(.footnote).multilineTextAlignment(.center).foregroundStyle(.secondary)
            }
            Spacer()
            Button(action: proceed) {
                Label("Choose plugins", systemImage: "slider.horizontal.3")
                    .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 7)
            }.buttonStyle(.borderedProminent).tint(.orange).foregroundStyle(.black)
        }.padding(28)
    }
}
