import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// Lets the user choose a photo, a video or a file for a plugin (host/features/files.pick.js), with the system's
/// own pickers: they run outside the app, which gets only what is chosen and needs no permission.
@objc(CinderSystem_files_pick)
final class FilesPickFeature: NSObject, CinderFeature {
    static let largest = 25 << 20   // bytes
    private let host: CinderFeatureHost
    private var open: [ObjectIdentifier: Picking] = [:]
    init(host: CinderFeatureHost) { self.host = host }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "open", args.count == 2, let id = args[0] as? String, let title = args[1] as? String,
              let present = (host as? SystemLink)?.present else { return false }
        DispatchQueue.main.async { [self] in
            let picking = Picking { [weak self] picking, name, error, data in
                self?.open[ObjectIdentifier(picking)] = nil
                self?.host.post("done", args: [id, name, error, data.base64EncodedString()])
            }
            open[ObjectIdentifier(picking)] = picking
            if !present(picking.choice(title)) { picking.end("", "no file can be chosen here", Data()) }
        }
        return true
    }

    /// The contents of a chosen file, or why not.
    static func read(_ url: URL) -> Result<Data, Failure> {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
        if let size, size > largest { return .failure(.tooLarge) }
        guard let data = try? Data(contentsOf: url) else { return .failure(.unreadable) }
        return data.count > largest ? .failure(.tooLarge) : .success(data)
    }
    enum Failure: String, Error { case tooLarge = "the file is larger than 25 MB", unreadable = "the file can't be read" }
}

/// One choice, from the question to the file. It answers exactly once.
@MainActor private final class Picking: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    private var done: ((Picking, String, String, Data) -> Void)?
    private weak var asked: UIViewController?
    init(done: @escaping (Picking, String, String, Data) -> Void) { self.done = done }

    func end(_ name: String, _ error: String, _ data: Data) {
        done?(self, name, error, data)
        done = nil
    }
    private func end(_ name: String, _ file: Result<Data, FilesPickFeature.Failure>) {
        switch file {
        case .success(let data): end(name, "", data)
        case .failure(let failure): end("", failure.rawValue, Data())
        }
    }

    func choice(_ title: String) -> UIViewController {
        let sheet = UIAlertController(title: title, message: nil, preferredStyle: UIDevice.current.userInterfaceIdiom == .pad ? .alert : .actionSheet)
        let parent = { [weak sheet] in sheet?.presentingViewController }
        var above: UIViewController?
        sheet.addAction(UIAlertAction(title: "Photos", style: .default) { _ in
            var configuration = PHPickerConfiguration()
            configuration.filter = .any(of: [.images, .videos])
            let picker = PHPickerViewController(configuration: configuration)
            picker.delegate = self
            self.show(picker, above)
        })
        sheet.addAction(UIAlertAction(title: "Files", style: .default) { _ in
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.delegate = self
            self.show(picker, above)
        })
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in self.end("", "", Data()) })
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { above = parent() }
        return sheet
    }
    private func show(_ picker: UIViewController, _ above: UIViewController?) {
        guard let above else { return end("", "no file can be chosen here", Data()) }
        picker.presentationController?.delegate = self   // swiped down
        above.present(picker, animated: true)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { end("", "", Data()) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { end("", "", Data()) }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return end("", "", Data()) }
        end(url.lastPathComponent, FilesPickFeature.read(url))
        try? FileManager.default.removeItem(at: url)   // the copy made for us
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let item = results.first?.itemProvider,
              let type = item.registeredTypeIdentifiers.first(where: { UTType($0).map { $0.conforms(to: .image) || $0.conforms(to: .movie) } ?? false })
        else { return end("", "", Data()) }
        // The file is gone when this returns, so it is read here.
        item.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
            let file = url.map(FilesPickFeature.read) ?? .failure(.unreadable)
            let name = url?.lastPathComponent ?? ""
            DispatchQueue.main.async { self.end(name, file) }
        }
    }
}
