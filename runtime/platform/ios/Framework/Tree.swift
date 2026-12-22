import SwiftUI

/// An element of a plugin's own (js/cinder/ui.js makes them; docs/host-contract.md has the format).
struct TreeNode: Decodable {
    struct Style: Decodable {
        var color: UInt32?, bg: UInt32?, size: Double?, weight: Int?
        var p: [Double]?, m: [Double]?, w: Double?, h: Double?, maxh: Double?, fullWidth: Int?
        var radius: Double?, gap: Double?, justify: Int?, align: Int?, center: Int?, upper: Int?, scroll: Int?
    }
    /// A piece of a text with pictures in it: a text, or a picture from the web. Discord's own icons are
    /// not here; what they mean is usually in the text too.
    struct Part: Decodable {
        struct Image: Decodable { let url: String, width: Double, height: Double, radius: Double }
        private struct Picture: Decodable { let image: Image? }
        let text: String?, image: Image?
        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            text = try? value.decode(String.self)
            image = text == nil ? (try? value.decode(Picture.self))?.image : nil
        }
    }
    var t: String, s: String?, st: Style?, dir: String?, click: Int?, c: [TreeNode]?
    var id: String?, ph: String?, v: String?, parts: [Part]?, img: String?

    /// All the text in it, for people and for VoiceOver.
    var words: String {
        let own = ([s] + (parts ?? []).map(\.text)).compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        return (own + (c ?? []).map(\.words).filter { !$0.isEmpty }).joined(separator: " ")
    }

    /// What VoiceOver calls the child at `index` when it has no text of its own: the first text before it
    /// here, which is its title, or else what `outer` is about.
    func name(ofChild index: Int, outer: String?) -> String? {
        (c ?? []).prefix(index).lazy.map(\.words).first { !$0.isEmpty } ?? outer
    }
}

/// Who hears what is tapped and typed in a tree.
@MainActor protocol TreeOwner {
    func tap(_ id: Int)
    func type(_ id: String, _ text: String)
}
extension CinderRuntime: TreeOwner {}

struct TreeView: View {
    let node: TreeNode
    let runtime: TreeOwner
    /// What the elements around it say it is about.
    var name: String?

    var body: some View {
        switch node.t {
        case "text" where node.parts != nil: mixed
        case "text": text
        case "input": TreeField(node: node, runtime: runtime, name: name).modifier(Look(style: node.st))
        default: box
        }
    }

    private var text: some View {
        let style = node.st
        let words = style?.upper == 1 ? (node.s ?? "").uppercased() : node.s ?? ""
        // The desktop's 16 is the size of the system's body text, so it grows with the user's setting.
        return Text(verbatim: words)
            .font(style?.size.map { .system(size: UIFontMetrics.default.scaledValue(for: $0)) } ?? .body)
            .fontWeight(style?.weight.map { $0 >= 700 ? .bold : $0 >= 600 ? .semibold : $0 >= 500 ? .medium : .regular })
            .foregroundStyle(style?.color.map(Color.init(rgba:)) ?? .primary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var mixed: some View {
        HStack(spacing: 4) {
            ForEach(node.parts!.indices, id: \.self) { i in
                if let words = node.parts![i].text {
                    TreeView(node: TreeNode(t: "text", s: words, st: node.st, dir: nil, click: nil, c: nil), runtime: runtime)
                } else if let image = node.parts![i].image {
                    Picture(address: image.url, width: image.width, height: image.height, radius: image.radius)
                }
            }
        }
    }

    private func child(_ index: Int) -> TreeView {
        TreeView(node: node.c![index], runtime: runtime, name: node.name(ofChild: index, outer: name))
    }

    @ViewBuilder private var box: some View {
        let children = node.c ?? []
        let gap = node.st?.gap ?? 0
        let content = Group {
            if let address = node.img {
                Picture(address: address, width: node.st?.w ?? 32, height: node.st?.h ?? 32, radius: node.st?.radius ?? 0)
            } else if node.dir == "row" {
                HStack(alignment: node.st?.align == 4 ? .center : .top, spacing: gap) {
                    if node.st?.justify == 4 || node.st?.center == 1 { Spacer(minLength: 0) }
                    ForEach(children.indices, id: \.self) { i in
                        if i > 0, node.st?.justify == 6 { Spacer(minLength: 0) }
                        child(i)
                    }
                    if node.st?.justify == 4 || node.st?.center == 1 { Spacer(minLength: 0) }
                }
            } else {
                VStack(alignment: node.st?.center == 1 || node.st?.align == 4 ? .center : .leading, spacing: gap) {
                    ForEach(children.indices, id: \.self) { child($0) }
                }.frame(maxWidth: .infinity, alignment: node.st?.center == 1 ? .center : .leading)
            }
        }
        if let click = node.click, click != 0 {
            Button { runtime.tap(click) } label: { content.frame(minHeight: 28).contentShape(Rectangle()) }
                .buttonStyle(.plain).modifier(Look(style: node.st))
                .accessibilityLabel(node.words.isEmpty ? name ?? "Button" : node.words)
        } else {
            content.modifier(Look(style: node.st))
        }
    }
}

/// Pictures.swift says where pictures may come from.
private struct Picture: View {
    let address: String, width: Double, height: Double, radius: Double
    @State private var image: UIImage?
    var body: some View {
        Group { if let image { Image(uiImage: image).resizable().scaledToFit() } else { Color.clear } }
            .task(id: address) { image = await Pictures.load(address) }
            .frame(width: min(width, 320), height: height * min(1, 320 / max(width, 1)))
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .accessibilityHidden(true)
    }
}

/// The parts of a style that are around an element. Widths stay the phone's: a desktop width can be wider
/// than the screen.
private struct Look: ViewModifier {
    let style: TreeNode.Style?
    func body(content: Content) -> some View {
        content
            .padding(insets(style?.p))
            .frame(minHeight: style?.h.map { CGFloat($0) })
            .frame(maxWidth: style?.fullWidth == 1 ? .infinity : style?.w.map { CGFloat($0) }, maxHeight: style?.maxh.map { CGFloat($0) })
            .background(style?.bg.map(Color.init(rgba:)) ?? .clear, in: RoundedRectangle(cornerRadius: style?.radius ?? 0))
            .padding(insets(style?.m))
    }
    private func insets(_ sides: [Double]?) -> EdgeInsets {
        guard let sides, sides.count == 4 else { return EdgeInsets() }
        return EdgeInsets(top: max(0, sides[0]), leading: max(0, sides[3]), bottom: max(0, sides[2]), trailing: max(0, sides[1]))
    }
}

/// Typing goes to the plugin; what it answers may come later, so it doesn't replace newer typing.
private struct TreeField: View {
    let node: TreeNode
    let runtime: TreeOwner
    let name: String?
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        TextField(node.ph ?? "", text: $text, axis: .vertical)
            .textFieldStyle(.roundedBorder)
            .autocorrectionDisabled().textInputAutocapitalization(.never)
            .focused($focused)
            .accessibilityLabel(name ?? node.ph ?? "Text")
            .onAppear { text = node.v ?? "" }
            .onChange(of: text) { new in if focused, let id = node.id { runtime.type(id, new) } }
            .onChange(of: node.v) { new in if !focused { text = new ?? "" } }
            .onChange(of: node.id) { _ in text = node.v ?? "" }
    }
}

extension Color {
    init(rgba: UInt32) {
        self.init(red: Double(rgba >> 24) / 255, green: Double(rgba >> 16 & 255) / 255, blue: Double(rgba >> 8 & 255) / 255, opacity: Double(rgba & 255) / 255)
    }
}
