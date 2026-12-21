import SwiftUI

public struct CinderSettings: View {
    @ObservedObject private var runtime: CinderRuntime
    public init(runtime: CinderRuntime) { self.runtime = runtime }

    public var body: some View {
        Form {
            Section {
                Toggle("Text Replace", isOn: $runtime.preferences.textReplace)
                    .accessibilityIdentifier("textReplace")
                if runtime.preferences.textReplace {
                    TextField("Shortcut", text: $runtime.preferences.find)
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                    TextField("Replacement", text: $runtime.preferences.replace, axis: .vertical)
                }
            } header: { Text("Plugins") } footer: {
                Text("Expand a shortcut in a draft. Start with /brb for “be right back”.")
            }
            Section {
                Toggle("Send Timestamps", isOn: $runtime.preferences.timestamps)
                    .accessibilityIdentifier("timestamps")
            } footer: { Text(verbatim: "Type a time between backticks, like `18:00`, for Discord’s local time format.") }
            Section {
                LabeledContent("Active plugins", value: String(runtime.active.count))
                if let error = runtime.error { Text(error).foregroundStyle(.red) }
            } footer: { Text("Plugins run locally on drafts in this app. Share the result when you’re ready.") }
        }
        .navigationTitle("Cinder Settings")
        .animation(.easeInOut(duration: 0.2), value: runtime.preferences.textReplace)
    }
}

public struct CinderWelcome: View {
    private let proceed: () -> Void
    public init(proceed: @escaping () -> Void) { self.proceed = proceed }
    public var body: some View {
        VStack(spacing: 17) {
            Spacer()
            Image(systemName: "flame.fill")
                .font(.system(size: 66)).foregroundStyle(.orange.gradient)
            Text("Welcome to Cinder").font(.largeTitle.bold()).multilineTextAlignment(.center)
            Text("Choose your plugins, try them on a draft, then share it with Discord.")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
            Spacer()
            Button(action: proceed) {
                Label("Choose plugins", systemImage: "slider.horizontal.3")
                    .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 7)
            }.buttonStyle(.borderedProminent).tint(.orange).foregroundStyle(.black)
        }.padding(28)
    }
}
