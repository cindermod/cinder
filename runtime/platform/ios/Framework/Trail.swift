import Foundation

/// What Cinder is doing right now, in a file that is still there after a crash. docs/crash-notes.md has
/// the format. Every write is a write to memory. Any thread, one lane each.
final class Trail: @unchecked Sendable {
    enum Phase: UInt32 { case starting, open, away }
    enum Lane: Int, CaseIterable { case runtime, reactNative, system, phoenix }
    enum Step: UInt32 { case none, plugin, hook, effect }

    /// What the last start left behind.
    struct Last: Equatable {
        struct Place: Equatable { var plugin: UInt32 = 0, feature: UInt32 = 0 }
        var phase = Phase.away, beat: UInt32 = 0, started: UInt32 = 0, pressure: UInt32 = 0
        var lanes = [Place](repeating: Place(), count: Lane.allCases.count)
        var recent = Place(), recentAt: UInt32 = 0
    }

    private static let magic: UInt32 = 0x4E44_4E43, format: UInt32 = 1, size = 4096
    private static let lanes = 8, recent = 24
    /// For the runtime, which writes its own lane (runtime/host/phone.mjs).
    let words: UnsafeMutablePointer<UInt32>
    static let count = size / 4
    /// nil when there was none, or one of another format.
    let last: Last?
    private let clock: () -> Date
    private let beats: DispatchSourceTimer

    /// file nil: in memory only.
    init(file: URL?, clock: @escaping () -> Date = Date.init) {
        self.clock = clock
        var memory: UnsafeMutableRawPointer?
        if let file {
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let fd = open(file.path, O_RDWR | O_CREAT, 0o600)
            if fd >= 0 {
                if ftruncate(fd, off_t(Self.size)) == 0 {
                    let mapped = mmap(nil, Self.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
                    if mapped != MAP_FAILED { memory = mapped }
                }
                close(fd)
            }
        }
        // Never freed: whoever writes to it may do so until the app ends.
        let base = memory ?? UnsafeMutableRawPointer.allocate(byteCount: Self.size, alignment: 16)
        if memory == nil { memset(base, 0, Self.size) }
        words = base.bindMemory(to: UInt32.self, capacity: Self.count)
        last = Self.read(words)
        memset(base, 0, Self.size)
        words[0] = Self.magic
        words[1] = Self.format
        beats = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        words[4] = now
        words[3] = now
        beats.setEventHandler { [words, clock] in
            if words[2] == Phase.open.rawValue { words[3] = UInt32(clamping: Int(clock().timeIntervalSince1970)) }
        }
        beats.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(200))
        beats.resume()
    }
    deinit { beats.cancel() }

    private static func read(_ words: UnsafeMutablePointer<UInt32>) -> Last? {
        guard words[0] == magic, words[1] == format, let phase = Phase(rawValue: words[2]) else { return nil }
        var last = Last(phase: phase, beat: words[3], started: words[4], pressure: words[5])
        for i in last.lanes.indices { last.lanes[i] = .init(plugin: words[lanes + 4 * i], feature: words[lanes + 4 * i + 1]) }
        last.recent = .init(plugin: words[recent], feature: words[recent + 1])
        last.recentAt = words[recent + 2]
        return last
    }

    private var now: UInt32 { UInt32(clamping: Int(clock().timeIntervalSince1970)) }

    /// FNV-1a, 32 bits. "" is 0.
    static func id(_ name: String) -> UInt32 {
        name.isEmpty ? 0 : name.utf8.reduce(2_166_136_261) { ($0 ^ UInt32($1)) &* 16_777_619 }
    }

    func phase(_ phase: Phase) {
        words[3] = now
        words[2] = phase.rawValue
    }
    func memoryIsShort() { words[5] = now }
    /// Which plugin did something last. What runs now stays: the next start needs that.
    var remembers: Bool { words[Self.recent] != 0 || words[Self.recent + 1] != 0 }
    func forget() { (words[Self.recent], words[Self.recent + 1], words[Self.recent + 2]) = (0, 0, 0) }

    /// The plugin whose code runs now, on the runtime's thread.
    var plugin: UInt32 { words[Self.lanes] }

    /// Notes what a lane does while `body` runs.
    func note<T>(_ lane: Lane, plugin: UInt32, feature: UInt32, step: Step, _ body: () throws -> T) rethrows -> T {
        let at = words + Self.lanes + 4 * lane.rawValue
        let before = (at[0], at[1], at[2])
        (at[0], at[1], at[2]) = (plugin, feature, step.rawValue)
        defer { (at[0], at[1], at[2]) = before }
        return try body()
    }
    /// The same in two calls, for code that can't take a closure. feature 0 and plugin 0: nothing.
    func set(_ lane: Lane, plugin: UInt32, feature: UInt32, step: Step) {
        let at = words + Self.lanes + 4 * lane.rawValue
        (at[0], at[1], at[2]) = (plugin, feature, step.rawValue)
    }
    /// A plugin has something done in Discord, which may go wrong a moment later on another thread.
    func did(plugin: UInt32, feature: UInt32) {
        guard plugin != 0 else { return }
        let at = words + Self.recent
        (at[0], at[1], at[2]) = (plugin, feature, now)
    }
}
