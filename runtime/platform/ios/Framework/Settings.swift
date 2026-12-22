import SwiftUI

public struct CinderSettings: View {
    @ObservedObject private var runtime: CinderRuntime
    public init(runtime: CinderRuntime) { self.runtime = runtime }

    private var notice: (title: String, detail: String)? { runtime.messages.notice(on: runtime.changesMessages, skipsLeft: runtime.skipsLeft) }
    private var inDiscord: Bool { runtime.messages != .drafts }

    public var body: some View {
        Form {
            if inDiscord {
                Section {
                    Toggle("Change my messages", isOn: $runtime.changesMessages)
                        .accessibilityIdentifier("changesMessages")
                    if let notice {
                        Label(notice.title, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                            .accessibilityIdentifier("messagesNotice")
                    }
                } footer: {
                    Text(notice?.detail ?? "The plugins below act on messages you type or edit. They run on this phone.")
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
                Text(inDiscord ? "Replaces the shortcut wherever it appears in a message." : "Expand a shortcut in a draft. Start with /brb for “be right back”.")
            }
            Section {
                Toggle("Send Timestamps", isOn: $runtime.preferences.timestamps)
                    .accessibilityIdentifier("timestamps")
            } footer: { Text(verbatim: "Type a time between backticks, like `18:00`, for Discord’s local time format.") }
            Section {
                LabeledContent("Active plugins", value: notice == nil ? String(runtime.active.count) : "None")
                if let error = runtime.error { Text(error).foregroundStyle(.red) }
            } footer: {
                if !inDiscord { Text("Plugins run locally on the drafts you choose to preview.") }
                if runtime.rowLeftOut {
                    Text("Discord closed unexpectedly, so the Cinder row is left out of Discord’s settings for now. Touch and hold with three fingers to open this screen.")
                        .accessibilityIdentifier("rowLeftOut")
                }
            }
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
            Text("Choose the plugins you want. They run on this phone, and you can change them at any time.")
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
