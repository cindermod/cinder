import SwiftUI

/// An element of a plugin's own (js/cinder/ui.js makes them; docs/host-contract.md has the format).
struct TreeNode: Decodable {
    struct Style: Decodable {
        var color: UInt32?, bg: UInt32?, size: Double?, weight: Int?
        var p: [Double]?, m: [Double]?, w: Double?, h: Double?, maxh: Double?, fullWidth: Int?
        var radius: Double?, gap: Double?, justify: Int?, align: Int?, center: Int?, upper: Int?, scroll: Int?
    }
    var t: String, s: String?, st: Style?, dir: String?, click: Int?, c: [TreeNode]?
    var id: String?, ph: String?, v: String?
}

struct TreeView: View {
    let node: TreeNode
    let runtime: CinderRuntime

    var body: some View {
        switch node.t {
        case "text": text
        case "input": TreeField(node: node, runtime: runtime).modifier(Look(style: node.st))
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

    @ViewBuilder private var box: some View {
        let children = node.c ?? []
        let gap = node.st?.gap ?? 0
        let content = Group {
            if node.dir == "row" {
                HStack(alignment: node.st?.align == 4 ? .center : .top, spacing: gap) {
                    if node.st?.justify == 4 || node.st?.center == 1 { Spacer(minLength: 0) }
                    ForEach(children.indices, id: \.self) { i in
                        if i > 0, node.st?.justify == 6 { Spacer(minLength: 0) }
                        TreeView(node: children[i], runtime: runtime)
                    }
                    if node.st?.justify == 4 || node.st?.center == 1 { Spacer(minLength: 0) }
                }
            } else {
                VStack(alignment: node.st?.center == 1 || node.st?.align == 4 ? .center : .leading, spacing: gap) {
                    ForEach(children.indices, id: \.self) { TreeView(node: children[$0], runtime: runtime) }
                }.frame(maxWidth: .infinity, alignment: node.st?.center == 1 ? .center : .leading)
            }
        }
        if let click = node.click, click != 0 {
            Button { runtime.tap(click) } label: { content.frame(minHeight: 28).contentShape(Rectangle()) }
                .buttonStyle(.plain).modifier(Look(style: node.st))
        } else {
            content.modifier(Look(style: node.st))
        }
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
    let runtime: CinderRuntime
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        TextField(node.ph ?? "", text: $text, axis: .vertical)
            .textFieldStyle(.roundedBorder)
            .autocorrectionDisabled().textInputAutocapitalization(.never)
            .focused($focused)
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
