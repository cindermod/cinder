import Foundation

/// The one thread that runs Cinder's JavaScript. Its stack is large, because the threads that call us
/// (React Native's has 512 KB) may not have enough. It ends when nobody has it any more.
final class EngineThread: @unchecked Sendable {
    private final class State: @unchecked Sendable {
        let condition = NSCondition()
        var jobs: [() -> Void] = []
        var tickAt: Date?
        var tick: (() -> Void)?
        var since: Date?   // when the running job began
        var over = false
    }
    private let state = State()
    private let thread: Thread

    init(name: String) {
        let state = self.state
        thread = Thread {
            while true {
                state.condition.lock()
                state.since = nil
                while !state.over, state.jobs.isEmpty, state.tickAt.map({ $0 > Date() }) ?? true {
                    if let at = state.tickAt { state.condition.wait(until: at) } else { state.condition.wait() }
                }
                if state.over { state.condition.unlock(); return }
                let job: (() -> Void)?
                if state.jobs.isEmpty { state.tickAt = nil; job = state.tick } else { job = state.jobs.removeFirst() }
                state.since = Date()
                state.condition.unlock()
                autoreleasepool { job?() }
            }
        }
        thread.name = name
        thread.stackSize = 4 << 20
        thread.qualityOfService = .userInitiated
        thread.start()
    }

    deinit { change { $0.over = true } }

    private func change(_ body: (State) -> Void) {
        state.condition.lock()
        body(state)
        state.condition.signal()
        state.condition.unlock()
    }

    var isCurrent: Bool { Thread.current === thread }

    /// What runs when the time given to `tick(in:)` is up.
    func onTick(_ tick: @escaping () -> Void) { change { $0.tick = tick } }
    func tick(in seconds: TimeInterval?) { change { $0.tickAt = seconds.map { Date(timeIntervalSinceNow: $0) } } }

    func async(_ job: @escaping () -> Void) { change { $0.jobs.append(job) } }

    /// Runs `job` and gives its result, or nil when it takes longer than `timeout`. Its result is then
    /// dropped. When something is already stuck for that long, it doesn't wait again.
    func sync<T>(timeout: TimeInterval, _ job: @escaping () -> T?) -> T? {
        if isCurrent { return job() }
        let box = Box<T>(), done = DispatchSemaphore(value: 0)
        var stuck = false
        change {
            if let since = $0.since, -since.timeIntervalSinceNow > timeout { stuck = true; return }
            $0.jobs.append {
                if box.lock.withLock({ box.given }) { return }   // nobody waits any more
                let value = job()
                box.lock.withLock { box.value = value }
                done.signal()
            }
        }
        if stuck { return nil }
        if done.wait(timeout: .now() + timeout) == .timedOut {
            box.lock.withLock { box.given = true }
            return nil
        }
        return box.lock.withLock { box.value }
    }
}

private final class Box<T>: @unchecked Sendable { let lock = NSLock(); var value: T?; var given = false }
