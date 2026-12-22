import SwiftUI

public struct CinderSettings: View {
    @ObservedObject private var runtime: CinderRuntime
    @State private var search = ""
    @State private var asksToForget = false
    public init(runtime: CinderRuntime) { self.runtime = runtime }

    private var notice: (title: String, detail: String)? {
        if runtime.changesMessages, let line = runtime.crashLines.first(where: { $0.name == "message.send" }) { return ("Your messages stay as you write them", line.text) }
        return runtime.messages.notice(on: runtime.changesMessages, skipsLeft: runtime.skipsLeft)
    }
    private var inDiscord: Bool { runtime.messages != .drafts }
    private var found: [Bundled.Plugin] {
        search.isEmpty ? runtime.plugins : runtime.plugins.filter {
            $0.name.localizedCaseInsensitiveContains(search) || $0.description.localizedCaseInsensitiveContains(search)
        }
    }

    public var body: some View {
        List {
            if inDiscord, search.isEmpty {
                Section {
                    Toggle("Change my messages", isOn: $runtime.changesMessages)
                        .accessibilityIdentifier("changesMessages")
                    if let notice {
                        // Being ready is no problem, so it doesn't look like one.
                        Label(notice.title, systemImage: runtime.messages == .ready && runtime.changesMessages ? "checkmark.circle" : "exclamationmark.triangle")
                            .foregroundStyle(runtime.messages == .ready && runtime.changesMessages ? Color.secondary : .orange)
                            .accessibilityIdentifier("messagesNotice")
                    }
                } footer: {
                    Text(notice?.detail ?? "Plugins change new messages before they are sent. Text Replace and Send Timestamps don’t change a message you edit later. All of it happens on this phone.")
                }
            }
            if search.isEmpty, !runtime.crashLines.isEmpty {
                Section {
                    ForEach(runtime.crashLines, id: \.name) { line in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(line.isPlugin ? line.name : runtime.title(ofFeature: line.name))
                            Text(line.text).font(.footnote).foregroundStyle(.secondary)
                        }.accessibilityElement(children: .combine)
                    }
                    Button("Try again") { runtime.tryAgain() }.accessibilityIdentifier("tryAgain")
                } header: { Text("Off after a crash") } footer: {
                    if runtime.crashLines.contains(where: { !$0.isPlugin }) { Text("Parts of Cinder come back when you close and reopen Discord.") }
                }
            }
            if search.isEmpty {
                Section {
                    LabeledContent("Running plugins", value: String(runtime.active.count)).accessibilityIdentifier("running")
                    LabeledContent("Reading messages", value: runtime.reading.isEmpty ? "None" : runtime.reading.joined(separator: ", ")).accessibilityIdentifier("reading")
                } footer: {
                    Text(runtime.reading.isEmpty ? "No plugin that is on reads messages, so what is in them doesn’t reach Cinder." : "These plugins see what is in your messages while they are on. A plugin’s page says whether it does.")
                }
            }
            section("Plugins", found.filter(runtime.isAvailable))
            section("Not available on this platform", found.filter { !runtime.isAvailable($0) })
            if search.isEmpty {
                Section { NavigationLink("Log") { LogPage(log: runtime.host.log) }.accessibilityIdentifier("log") }
                Section {
                    Button("Reset Cinder", role: .destructive) { asksToForget = true }.accessibilityIdentifier("reset")
                        .alert("Reset Cinder?", isPresented: $asksToForget) {
                            Button("Delete everything", role: .destructive) { runtime.forget() }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text("This deletes everything Cinder has stored on this device: which plugins are on, all their settings, your own rules, lists and commands, saved keys for other services, and notes about crashes. It can’t be undone. Your Discord account and your messages stay as they are.")
                        }
                } footer: {
                    if let gone = runtime.forgot {
                        Text(gone ? "Cinder was reset." : "Some of it couldn’t be deleted. Close Discord, open it again and try once more.").accessibilityIdentifier("wasReset")
                    } else {
                        Text("Switching a plugin off keeps its settings and what it has saved. This deletes them.")
                    }
                }
            }
            if runtime.rowLeftOut, search.isEmpty {
                Section {} footer: {
                    Text("Discord closed unexpectedly, so the Cinder row is left out of Discord’s settings for now. Touch and hold with three fingers to open this screen.")
                        .accessibilityIdentifier("rowLeftOut")
                }
            }
        }
        .searchable(text: $search, prompt: "Search plugins")
        .navigationTitle("Cinder Settings")
        .onAppear { runtime.refresh() }
    }

    @ViewBuilder private func section(_ title: String, _ plugins: [Bundled.Plugin]) -> some View {
        if !plugins.isEmpty {
            Section(title) {
                ForEach(plugins, id: \.name) { plugin in
                    NavigationLink { PluginPage(runtime: runtime, plugin: plugin) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(plugin.name)
                                Spacer()
                                if runtime.isAvailable(plugin), runtime.isOn(plugin), !runtime.host.protectsNothing(plugin) { Text("On").foregroundStyle(.orange) }
                            }
                            Text(plugin.description).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }.accessibilityIdentifier("plugin-" + plugin.name)
                }
            }
        }
    }
}

/// A plugin's page, made from what its file says about its options.
struct PluginPage: View {
    @ObservedObject var runtime: CinderRuntime
    let plugin: Bundled.Plugin

    private var available: Bool { runtime.isAvailable(plugin) }
    private var isTheUsers: Bool { runtime.isTheUsers(plugin) }
    @State private var warns = false

    var body: some View {
        Form {
            Section {
                Toggle("Use this plugin", isOn: Binding(get: { isTheUsers ? runtime.host.isOn(plugin.name) : available && runtime.isOn(plugin) }, set: { on in
                    runtime.setOn(plugin.name, on)
                    guard on, runtime.host.protectsNothing(plugin) else { return }
                    runtime.host.told([plugin.name])
                    warns = true
                }))
                    .disabled(!available && !isTheUsers || plugin.required && runtime.crashLine(plugin.name) == nil)
                    .accessibilityIdentifier("enabled")
            } header: { Text(plugin.description).textCase(nil).font(.subheadline) } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if let line = runtime.crashLine(plugin.name) { Text(line).foregroundStyle(.orange).accessibilityIdentifier("crashLine") }
                    ForEach(runtime.notes(plugin), id: \.self) { Text($0).foregroundStyle(.orange) }
                    if plugin.reads == true { Text("This plugin reads messages.").accessibilityIdentifier("reads") }
                    if let line = runtime.protectionLine(plugin) { Text(line).foregroundStyle(.orange).accessibilityIdentifier("protection") }
                    if !runtime.host.protectsNothing(plugin), let line = plugin.protectsLine { Text(line).accessibilityIdentifier("protects") }
                    if let line = plugin.hidesLine { Text(line).accessibilityIdentifier("hides") }
                    if available, plugin.keeps == true {
                        Text("Switching it off keeps what it has saved. “Reset Cinder”, at the end of Cinder’s settings, deletes that.").accessibilityIdentifier("keeps")
                    }
                    if !plugin.authors.isEmpty { Text("By " + plugin.authors.joined(separator: ", ")) }
                }
            }
            if available {
                let state = runtime.host.optionState(plugin.name)
                ForEach(plugin.options.filter { !state.hidden.contains($0.key) }, id: \.key) { option in
                    OptionView(runtime: runtime, plugin: plugin.name, option: option).disabled(state.disabled.contains(option.key))
                }
            }
        }
        .navigationTitle(plugin.name)
        .navigationBarTitleDisplayMode(.inline)
        .alert("Not protected", isPresented: $warns) { Button("OK", role: .cancel) {} } message: {
            Text("\(plugin.name) doesn’t protect anything in this version of Discord yet. What it is there to hide still goes out.")
        }
        .onAppear { if available { runtime.open(plugin.name, true) } }
        .onDisappear { runtime.open(plugin.name, false) }
    }
}

/// One option, by its type (OptionType in js/cinder.js).
private struct OptionView: View {
    @ObservedObject var runtime: CinderRuntime
    let plugin: String
    let option: Bundled.Plugin.Option

    private var value: Any? { runtime.value(plugin, option) }
    private func save(_ value: Any) { runtime.set(plugin, option.key, value) }
    /// "showInChat" as "Show in chat".
    private var title: String {
        let words = option.key.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
        return words.prefix(1).uppercased() + words.dropFirst().lowercased()
    }

    private var secretLine: String {
        switch runtime.secretState(plugin, option.key) {
        case .kept: return "Kept in the keychain of this device."
        case .notSaved: return "The keychain doesn’t take it now, so this is only used until Discord closes. If there was one before, it may still be in the keychain, but Cinder doesn’t use it any more."
        case .notDeleted: return "It couldn’t be deleted from the keychain. Cinder doesn’t use it any more, and tries to delete it again at the next start."
        }
    }

    var body: some View {
        switch option.type {
        case 0 where runtime.isSecret(plugin, option.key):
            Section { SecretOption(title: title, text: value as? String ?? "") { save($0) } } footer: {
                Text(option.description + "\n" + secretLine)
            }
        case 0:
            section { TextOption(title: title, text: value as? String ?? "", multiline: option.multiline ?? false, number: false) { save($0) } }
        case 1:
            section {
                TextOption(title: title, text: (value as? NSNumber)?.stringValue ?? "", multiline: false, number: true) {
                    if let n = Double($0.replacingOccurrences(of: ",", with: ".")), n.isFinite { save(n) }
                }
            }
        case 3:
            section { Toggle(title, isOn: Binding(get: { value as? Bool ?? false }, set: { save($0) })).accessibilityIdentifier(option.key) }
        case 4:
            section {
                let options = option.options ?? []
                Picker(title, selection: Binding(get: { options.firstIndex { JSON.text($0.value.value) == JSON.text(value ?? NSNull()) } ?? -1 },
                                                 set: { if options.indices.contains($0) { save(options[$0].value.value) } })) {
                    ForEach(options.indices, id: \.self) { Text(options[$0].label).tag($0) }
                }
            }
        case 5:
            section { SliderOption(title: title, value: (value as? NSNumber)?.doubleValue ?? 0, markers: option.markers ?? []) { save($0) } }
        case 6:
            if let tree = runtime.trees["setting:\(plugin):\(option.key)"] { Section { TreeView(node: tree, runtime: runtime).padding(.vertical, 6) } }
        default: EmptyView()   // kept by the plugin itself
        }
    }

    private func section<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        Section { content() } footer: { Text(option.description) }
    }
}

private struct TextOption: View {
    let title: String, text: String, multiline: Bool, number: Bool
    let save: (String) -> Void
    @State private var typed: String?

    var body: some View {
        TextField(title, text: Binding(get: { typed ?? text }, set: { typed = $0; save($0) }), axis: multiline ? .vertical : .horizontal)
            .keyboardType(number ? .numbersAndPunctuation : .default)
            .autocorrectionDisabled().textInputAutocapitalization(.never)
    }
}

/// Never readable on the screen, and never in the plain settings (Store.swift).
private struct SecretOption: View {
    let title: String, text: String
    let save: (String) -> Void
    @State private var typed: String?

    var body: some View {
        SecureField(title, text: Binding(get: { typed ?? text }, set: { typed = $0; save($0) }))
            .autocorrectionDisabled().textInputAutocapitalization(.never).privacySensitive()
    }
}

private struct SliderOption: View {
    let title: String, value: Double, markers: [Double]
    let save: (Double) -> Void
    @State private var moving: Double?

    var body: some View {
        let low = markers.first ?? 0, high = max(markers.last ?? 100, low + 1), now = moving ?? value
        VStack(alignment: .leading) {
            LabeledContent(title, value: now.formatted(.number.precision(.fractionLength(0...2))))
            Slider(value: Binding(get: { min(max(now, low), high) }, set: { moving = $0 }), in: low...high) { editing in
                if !editing, let moving { save(moving.rounded(toPlaces: high - low > 10 ? 0 : 2)) }
            }.accessibilityLabel(title)
        }
    }
}
private extension Double {
    func rounded(toPlaces places: Int) -> Double { let f = pow(10, Double(places)); return (self * f).rounded() / f }
}

/// Log.swift says what is in it.
struct LogPage: View {
    let log: CinderLog
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let lines = log.lines
            List {
                Section {
                    ForEach(lines.reversed()) { line in
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(line.time.formatted(date: .omitted, time: .standard)) \(line.who)").font(.caption).foregroundStyle(line.isError ? Color.orange : Color.secondary)
                            Text(verbatim: line.text).font(.footnote.monospaced()).textSelection(.enabled)
                        }
                    }
                } header: { Text(lines.isEmpty ? "Nothing yet" : "Newest first") } footer: {
                    Text("What plugins report. It can hold parts of messages. Only this screen has it, and it is gone when Discord closes.")
                }
            }
        }
        .navigationTitle("Log")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Clear") { log.clear() } }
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
