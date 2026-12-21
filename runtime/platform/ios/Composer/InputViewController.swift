import UIKit
import SwiftUI
import CinderRuntime

final class InputViewController: UIInputViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ComposerModel(runtime: CinderRuntime()) { [weak self] text in
            self?.textDocumentProxy.insertText(text)
        }
        let host = UIHostingController(rootView: ComposerPanel(model: model))
        addChild(host)
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        host.didMove(toParent: self)

        let globe = UIButton(type: .system)
        globe.setImage(UIImage(systemName: "globe"), for: .normal)
        globe.accessibilityLabel = "Next keyboard"
        globe.addTarget(self, action: #selector(handleInputModeList(from:with:)), for: .allTouchEvents)
        globe.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(globe)
        let height = view.heightAnchor.constraint(equalToConstant: 274)
        height.priority = .defaultHigh
        NSLayoutConstraint.activate([
            height, host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.bottomAnchor.constraint(equalTo: globe.topAnchor),
            globe.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            globe.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            globe.widthAnchor.constraint(equalToConstant: 46),
            globe.heightAnchor.constraint(equalToConstant: 44)
        ])
    }
}
