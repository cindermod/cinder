import UIKit

@objc(CinderSystem_clipboard)
final class ClipboardFeature: NSObject, CinderFeature {
    init(host: CinderFeatureHost) {}
    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "copy", let text = args.first as? String else { return false }
        DispatchQueue.main.async { UIPasteboard.general.string = text }
        return true
    }
}
