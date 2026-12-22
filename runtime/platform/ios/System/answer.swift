import SwiftUI
import UIKit

/// A note above the message box: what a plugin answers to the user's own command or tap (host/features/answer.js).
/// For Discord's Phoenix client, which has no place for it; the React Native one draws its own. The text is only
/// on screen: it isn't stored, sent or logged. false where no window is known: then nothing is shown.
@objc(CinderSystem_answer)
final class AnswerFeature: NSObject, CinderFeature {
    private let host: CinderFeatureHost
    init(host: CinderFeatureHost) { self.host = host }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard let id = args.first as? String else { return false }
        let tree = args.last.flatMap { JSONSerialization.isValidJSONObject($0) ? try? JSONSerialization.data(withJSONObject: $0) : nil }
            .flatMap { try? JSONDecoder().decode(TreeNode.self, from: $0) }
        let host = host
        switch name {
        case "show":
            guard args.count == 4, let channel = args[1] as? String, let title = args[2] as? String, let window = (host as? SystemLink)?.window else { return false }
            Task { @MainActor in AnswerNote.shared.show(AnswerNote.Answer(id: id, title: title, copies: !channel.isEmpty, tree: tree), host: host, window: window) }
        case "tree": Task { @MainActor in AnswerNote.shared.change(id, tree) }
        case "hide": Task { @MainActor in AnswerNote.shared.hide(id) }
        default: return false
        }
        return true
    }
}

@MainActor
private final class AnswerNote: ObservableObject, TreeOwner {
    struct Answer: Identifiable { let id: String, title: String, copies: Bool; var tree: TreeNode? }
    static let shared = AnswerNote()
    /// The message box with one line in it, and how long a note stays where nobody says that the chat was left.
    private static let box: CGFloat = 60, stays: UInt64 = 120
    @Published private(set) var answers: [Answer] = []
    private var host: CinderFeatureHost?
    private var controller: UIViewController?

    func show(_ answer: Answer, host: CinderFeatureHost, window: () -> NSObject?) {
        self.host = host
        answers.insert(answer, at: 0)
        guard controller != nil || place(over: window() as? UIWindow) else { return close([answer.id]) }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.stays * 1_000_000_000)
            self?.close([answer.id])
        }
    }
    func change(_ id: String, _ tree: TreeNode?) {
        if let at = answers.firstIndex(where: { $0.id == id }) { answers[at].tree = tree }
    }
    func hide(_ id: String) {
        answers.removeAll { $0.id == id }
        if answers.isEmpty { controller?.view.removeFromSuperview(); controller = nil }
    }
    /// By the user, or because the time is up. The runtime is told.
    func close(_ ids: [String]) {
        for id in ids where answers.contains(where: { $0.id == id }) { hide(id); host?.post("closed", args: [id]) }
    }
    func copy(_ id: String) { host?.post("copy", args: [id]) }
    func tap(_ id: Int) { host?.post("click", args: [id]) }
    func type(_ id: String, _ text: String) {}   // an answer has nothing to type in

    /// Over Discord's window, above the keyboard or the bottom edge.
    private func place(over window: UIWindow?) -> Bool {
        guard let window else { return false }
        let made = UIHostingController(rootView: AnswerView(note: self, highest: window.bounds.height * 0.4))
        made.view.backgroundColor = .clear
        made.view.translatesAutoresizingMaskIntoConstraints = false
        made.sizingOptions = [.intrinsicContentSize]
        window.addSubview(made.view)
        NSLayoutConstraint.activate([
            made.view.leadingAnchor.constraint(equalTo: window.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            made.view.trailingAnchor.constraint(equalTo: window.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            made.view.bottomAnchor.constraint(equalTo: window.keyboardLayoutGuide.topAnchor, constant: -Self.box),
        ])
        controller = made
        UIAccessibility.post(notification: .layoutChanged, argument: made.view)
        return true
    }
}

private struct AnswerView: View {
    @ObservedObject var note: AnswerNote
    let highest: CGFloat

    private func close(_ label: String, _ ids: [String]) -> some View {
        Button { note.close(ids) } label: { Image(systemName: "xmark") }.accessibilityLabel(label)
    }

    var body: some View {
        let several = note.answers.count > 1
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 16) {
                Text("Only you can see this").font(.caption).foregroundStyle(.secondary)
                Spacer()
                if several { Button("Close all") { note.close(note.answers.map(\.id)) } } else if let one = note.answers.first {
                    if one.copies { Button("Copy") { note.copy(one.id) } }
                    close("Close", [one.id])
                }
            }
            ViewThatFits(in: .vertical) {
                list(several)
                ScrollView { list(several) }
            }.frame(maxHeight: highest)
        }
        .font(.subheadline)
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .tint(.orange)
        .accessibilityIdentifier("answers")
    }

    private func list(_ several: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(note.answers) { answer in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 16) {
                        Text(answer.title).font(.headline).lineLimit(1)
                        Spacer()
                        if several {
                            if answer.copies { Button("Copy") { note.copy(answer.id) }.accessibilityLabel("Copy the answer of \(answer.title)") }
                            close("Close the answer of \(answer.title)", [answer.id])
                        }
                    }
                    if let tree = answer.tree { TreeView(node: tree, runtime: note) } else { Text("This can’t be shown here. You can copy it.").foregroundStyle(.secondary) }
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
