import Foundation
import os

/// What plugins and Cinder print, for the user to read in the settings. It can hold anything, also from
/// messages, so it is only in memory, and it is gone when the app closes. The system's log gets a fixed
/// word and the name of the plugin or the feature, and nothing else.
final class CinderLog: @unchecked Sendable {
    struct Line: Identifiable, Equatable { let id: Int, time: Date, isError: Bool, who: String, text: String }
    static let most = 300, longest = 2000

    private let lock = NSLock()
    private var kept: [Line] = [], last = 0
    private var hidden: Set<String> = []
    private let system: (Bool, String) -> Void
    private let names: Set<String>

    private static let logger = Logger(subsystem: "dev.inimi.cinder", category: "runtime")
    /// names: of the plugins and features there are. Nothing else is taken for a name.
    init(names: Set<String>, system: @escaping (Bool, String) -> Void = { isError, line in
        if isError { CinderLog.logger.error("\(line, privacy: .public)") } else { CinderLog.logger.debug("\(line, privacy: .public)") }
    }) {
        self.names = names
        self.system = system
    }

    /// The words for the system's log.
    enum Event: String { case error, warning, note, exception }

    func add(_ event: Event, _ who: String, _ text: String) {
        let who = names.contains(who) ? who : ""
        let isError = event == .error || event == .exception
        lock.withLock {
            var text = String(text.prefix(10 * Self.longest))
            for secret in hidden.sorted(by: { $0.count > $1.count }) { text = text.replacingOccurrences(of: secret, with: "•••") }
            last += 1
            kept.append(Line(id: last, time: Date(), isError: isError, who: who, text: String(text.prefix(Self.longest))))
            if kept.count > Self.most { kept.removeFirst(kept.count - Self.most) }
        }
        system(isError, "\(event.rawValue) \(who.isEmpty ? "Cinder" : who)")
    }
    func add(level: String, _ who: String, _ text: String) {
        add(level == "error" ? .error : level == "warn" ? .warning : .note, who, text)
    }

    /// A secret setting. Not even this log shows it, however it got there.
    func hide(_ secret: String) {
        guard secret.count >= 4 else { return }
        let escaped = secret.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? secret
        lock.withLock { hidden.formUnion([secret, escaped]) }
    }

    var lines: [Line] { lock.withLock { kept } }
    func clear() { lock.withLock { kept = [] } }
}
