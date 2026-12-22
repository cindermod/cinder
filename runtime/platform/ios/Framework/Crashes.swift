import Foundation

/// Which plugins and features are off because Discord closed while they were running, and why.
/// docs/crash-notes.md has the rules. Any thread.
public final class Crashes: @unchecked Sendable {
    enum Verdict: Equatable {
        case fine                                                // closed normally, or by the system
        case unknown                                             // it crashed, and nothing says why
        case suspect(plugin: String?, feature: String?, sure: Bool)   // one of the two
    }
    struct Entry: Codable, Equatable {
        var times = 0, sure = true, good = 0
        var off = false       // this start
        var stays = false     // until somebody switches it on again
    }
    private struct State: Codable {
        var plugins: [String: Entry] = [:], features: [String: Entry] = [:]
        var switched: [String: UInt32] = [:]   // switched on and not yet through a good start -> when
        var build = ""
    }
    static let key = "Cinder.crashes"
    private static let minute: UInt32 = 60, goodStarts = 5

    let verdict: Verdict
    private let defaults: UserDefaults, clock: () -> Date
    private let lock = NSLock()
    private var state: State

    /// Once per start, before anything of Cinder runs. build: of the app and Cinder together.
    /// locked: what was saved can't be read yet (Store.swift), so nothing is written over it now.
    init(defaults: UserDefaults, last: Trail.Last?, plugins: [String], features: [String], build: String, locked: Bool = false, clock: @escaping () -> Date = Date.init) {
        self.defaults = defaults
        self.clock = clock
        var state = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(State.self, from: $0) } ?? State()
        if state.build != build { state.features = [:]; state.build = build }
        verdict = last.map { Self.judge($0, switched: state.switched, plugins: plugins, features: features) } ?? .fine

        // How the last start went for those that were on in it. Those that sat it out are back.
        let good = verdict == .fine && last.map { $0.phase == .away && $0.beat >= $0.started && $0.beat - $0.started >= Self.minute } ?? false
        func count(_ entries: inout [String: Entry]) {
            for (name, entry) in entries {
                if entry.off { entries[name]!.off = entry.stays; continue }
                if good { entries[name]!.good += 1 }
                if entries[name]!.good >= Self.goodStarts { entries[name] = nil }
            }
        }
        count(&state.plugins)
        count(&state.features)
        if good { state.switched = [:] }
        if case let .suspect(plugin, feature, sure) = verdict {
            func blame(_ entry: inout Entry) {
                entry.times += 1
                entry.sure = (entry.times == 1 || entry.sure) && sure
                entry.good = 0
                entry.off = true
                entry.stays = entry.times >= 2
            }
            if let plugin { blame(&state.plugins[plugin, default: Entry()]) }
            if let feature { blame(&state.features[feature, default: Entry()]) }
        }
        self.state = state
        if !locked { save() }
    }

    static func judge(_ last: Trail.Last, switched: [String: UInt32], plugins: [String], features: [String]) -> Verdict {
        if last.phase == .away { return .fine }
        // Times that don't fit: the note is from before a loss of power, or the clock was changed.
        guard last.beat >= last.started else { return .unknown }
        if last.pressure != 0, last.beat <= last.pressure &+ 30 { return .fine }

        func plugin(_ id: UInt32) -> String? { id == 0 ? nil : plugins.first { Trail.id($0) == id } }
        for lane in [Trail.Lane.reactNative, .system, .phoenix, .runtime] {
            let at = last.lanes[lane.rawValue]
            if let name = plugin(at.plugin) { return .suspect(plugin: name, feature: nil, sure: true) }
            if at.feature != 0, let name = features.first(where: { Trail.id($0) == at.feature }) { return .suspect(plugin: nil, feature: name, sure: true) }
        }
        let new = switched.filter { plugins.contains($0.key) && ($0.value >= last.started ? last.beat <= $0.value &+ minute : last.beat <= last.started &+ minute) }
        if let newest = new.max(by: { ($0.value, $0.key) < ($1.value, $1.key) }) { return .suspect(plugin: newest.key, feature: nil, sure: false) }
        if last.phase == .open, last.recentAt != 0, last.beat <= last.recentAt &+ 3, let name = plugin(last.recent.plugin) {
            return .suspect(plugin: name, feature: nil, sure: false)
        }
        return .unknown
    }

    private func save() {
        if state.plugins.isEmpty, state.features.isEmpty, state.switched.isEmpty { defaults.removeObject(forKey: Self.key); return }
        if let data = try? JSONEncoder().encode(state) { defaults.set(data, forKey: Self.key) }
    }

    func isOff(plugin: String) -> Bool { lock.withLock { state.plugins[plugin]?.off == true } }
    var offFeatures: [String] { lock.withLock { state.features.filter(\.value.off).keys.sorted() } }

    /// The user switched a plugin on or off. On is also "try it again".
    func switched(_ plugin: String, on: Bool) {
        lock.withLock {
            state.plugins[plugin] = nil
            state.switched[plugin] = on ? UInt32(clamping: Int(clock().timeIntervalSince1970)) : nil
            save()
        }
    }

    /// Everything again: plugins at once, features with the next start. They count as switched on now, so
    /// if it goes wrong again, they are the first suspects.
    func tryAgain() {
        lock.withLock {
            let now = UInt32(clamping: Int(clock().timeIntervalSince1970))
            for (name, entry) in state.plugins where entry.off { state.plugins[name] = nil; state.switched[name] = now }
            state.features = state.features.filter { !$0.value.off }
            save()
        }
    }

    /// Nothing is off any more, and nobody is remembered.
    func forget() {
        lock.withLock {
            state = State(build: state.build)
            save()
        }
    }

    struct Line: Equatable { let name: String, isPlugin: Bool, text: String }
    /// What is off and why, for the settings.
    var lines: [Line] {
        lock.withLock {
            state.plugins.filter(\.value.off).sorted { $0.key < $1.key }.map { Line(name: $0.key, isPlugin: true, text: Self.text($0.value, plugin: true)) }
                + state.features.filter(\.value.off).sorted { $0.key < $1.key }.map { Line(name: $0.key, isPlugin: false, text: Self.text($0.value, plugin: false)) }
        }
    }
    static func text(_ entry: Entry, plugin: Bool) -> String {
        let it = plugin ? "this plugin" : "this part of Cinder"
        let what = entry.sure ? "Discord closed \(entry.stays ? "twice " : "")while \(it) was running."
            : "\(plugin ? "This plugin" : "This part of Cinder") may have made Discord close\(entry.stays ? " twice" : "")."
        return what + (entry.stays ? " It stays off until you switch it on again." : " It is off until the next start.")
    }
}
