import SwiftUI
import CinderRuntime

/// The panel can emit a chosen snippet. It never needs a reference to a host text field.
@MainActor
final class ComposerModel: ObservableObject {
    static let shortcuts = [
        ("/brb", "be right back"), ("/omw", "on my way"), ("/afk", "away from keyboard"),
        ("/gg", "good game!"), ("/ty", "thank you!"),
    ]

    let runtime: CinderRuntime
    @Published var minutes: Int
    @Published var editing = false
    private let insert: (String) -> Void

    init(runtime: CinderRuntime, now: Date = Date(), insert: @escaping (String) -> Void) {
        self.runtime = runtime
        self.insert = insert
        let date = Calendar.current.dateComponents([.hour, .minute], from: now)
        minutes = (date.hour ?? 0) * 60 + (date.minute ?? 0)
    }

    var time: String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }

    func choose(_ shortcut: (String, String)) {
        var preferences = runtime.preferences
        preferences.find = shortcut.0
        preferences.replace = shortcut.1
        runtime.preferences = preferences
    }

    func addShortcut() {
        guard runtime.preferences.textReplace else { return }
        add(runtime.preferences.find)
    }

    func addTime() {
        guard runtime.preferences.timestamps else { return }
        add("`" + time + "`")
    }

    private func add(_ input: String) {
        guard runtime.welcomeSeen, !editing, let output = try? runtime.transform(input),
              !output.isEmpty, output != input else { return }
        insert(output)
    }
}

struct ComposerPanel: View {
    @ObservedObject var model: ComposerModel
    @ObservedObject var runtime: CinderRuntime
    @Environment(\.accessibilityReduceMotion) var reduceMotion

    init(model: ComposerModel) {
        self.model = model
        runtime = model.runtime
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Label("Cinder", systemImage: "flame.fill").foregroundStyle(.orange).font(.headline)
                Spacer()
                if runtime.welcomeSeen {
                    Button { model.editing.toggle() } label: {
                        Label(model.editing ? "Done" : "Plugins",
                              systemImage: model.editing ? "checkmark" : "slider.horizontal.3")
                            .font(.subheadline.bold()).frame(minHeight: 40)
                    }
                }
            }
            ScrollView {
                if !runtime.welcomeSeen {
                    VStack(spacing: 12) {
                        Text("Welcome to Cinder").font(.title2.bold())
                        Text("Insert shortcuts and Discord timestamps. Cinder only adds what you tap.")
                            .foregroundStyle(.secondary).font(.subheadline).multilineTextAlignment(.center)
                        Button("Choose plugins") {
                            model.editing = true
                            runtime.completeWelcome()
                        }.buttonStyle(.borderedProminent).fontWeight(.semibold)
                    }.padding(.top, 6)
                } else if model.editing {
                    VStack(spacing: 10) {
                        Toggle("Text Replace", isOn: $runtime.preferences.textReplace)
                        if runtime.preferences.textReplace {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack {
                                    ForEach(ComposerModel.shortcuts, id: \.0) { shortcut in
                                        Button(shortcut.0) { model.choose(shortcut) }
                                            .buttonStyle(.bordered)
                                            .tint(runtime.preferences.find == shortcut.0 ? .orange : .secondary)
                                    }
                                }
                            }
                            Text(runtime.preferences.replace).font(.subheadline).foregroundStyle(.secondary)
                        }
                        Toggle("Send Timestamps", isOn: $runtime.preferences.timestamps)
                    }
                } else if let error = runtime.error {
                    Text(error).foregroundStyle(.red)
                } else if runtime.active.isEmpty {
                    Button("Enable a plugin") { model.editing = true }.buttonStyle(.bordered)
                } else {
                    VStack(spacing: 10) {
                        if runtime.preferences.textReplace {
                            Button(action: model.addShortcut) {
                                HStack {
                                    Text(runtime.preferences.find).font(.system(.body, design: .monospaced))
                                    Text(runtime.preferences.replace).foregroundStyle(.primary)
                                    Spacer()
                                    Image(systemName: "plus.circle.fill")
                                }.frame(minHeight: 38)
                            }.buttonStyle(.bordered)
                        }
                        if runtime.preferences.timestamps {
                            HStack {
                                Stepper(value: $model.minutes, in: 0...1439, step: 1) {
                                    Text(model.time).monospacedDigit().font(.headline)
                                }
                                Button(action: model.addTime) {
                                    Label("Insert", systemImage: "clock")
                                }.buttonStyle(.borderedProminent)
                            }
                            Text("Today in your time zone").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 16).padding(.top, 4)
        .tint(.orange)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: model.editing)
    }
}
