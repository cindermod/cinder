// Runs Cinder's engine as a plain program on a Mac and crashes it on purpose, to check what the next start
// makes of it (docs/crash-notes.md). See run.sh. No simulator, no Discord, no account.
//   host <folder> crash <how>     starts, does something and dies
//   host <folder> say             starts and prints the verdict and what is off
//   host <folder> try-again
import Foundation

let folder = URL(fileURLWithPath: CommandLine.arguments[1]), what = CommandLine.arguments[2]
let how = CommandLine.arguments.count > 3 ? CommandLine.arguments[3] : ""
let defaults = UserDefaults(suiteName: "dev.inimi.CinderCrashHost")!
if what == "forget" { defaults.removePersistentDomain(forName: "dev.inimi.CinderCrashHost"); try? FileManager.default.removeItem(at: folder); exit(0) }

// A start long ago or a crash in the future, without waiting for it.
var ahead: TimeInterval = 0
let trail = Trail(file: folder.appendingPathComponent("running"), clock: { Date(timeIntervalSinceNow: ahead) })
for name in ["TextReplace", "Unindent"] where defaults.data(forKey: SettingsStore.key) == nil || what == "crash" {
    SettingsStore(defaults: defaults).set(name, "enabled", true)
}
let host = CinderHost(defaults: defaults, trail: trail)

func off() -> String {
    let lines = host.crashes.lines.map { "\($0.name): \($0.text)" }
    return lines.isEmpty ? "nothing is off" : lines.joined(separator: " | ")
}
func leave(_ line: String) -> Never {
    print(line)
    fflush(stdout)
    host.appIsOpen(false)   // as the loader, when the app ends by itself
    defaults.synchronize()
    exit(0)
}

/// Dies as a real crash does: nothing more of ours runs.
func crash() { UnsafeMutablePointer<Int>(bitPattern: 8)!.pointee = 1 }
func killed() { kill(getpid(), SIGKILL); sleep(5) }

switch what {
case "say":
    _ = host.evaluate("1")
    leave("\(host.crashes.verdict) / \(off()) / runs: \(host.running.joined(separator: ","))")
case "try-again": host.crashes.tryAgain(); leave(off())
case "good":   // a start that lasts a minute and is closed normally
    host.appIsOpen(true)
    _ = host.evaluate("1")
    ahead = 90
    host.appIsOpen(false)
    leave("good")
default: break
}

host.appIsOpen(true)
let done = DispatchSemaphore(value: 0)
let client = host.connect("discord", features: ["toast", "message.send"]) { feature, name, _ in
    guard feature == "toast" else { return }   // what no plugin has asked for
    // As Host.mm: what a plugin asked for is done on Discord's thread, a moment later.
    let plugin = host.pluginNow
    DispatchQueue.global().async {
        host.note(plugin, feature, phoenix: false)
        if how == "effect" { crash() }
        host.note(0, "", phoenix: false)
        done.signal()
    }
}
host.state(client, "toast", "yes")
host.state(client, "message.send", "yes")
host.prepare()
_ = host.evaluate("1")
host.evaluateWith("die") { how.hasPrefix("kill") ? killed() : crash() }

switch how {
case "callback", "kill-callback":   // inside a plugin's code
    _ = host.evaluate("__cinder.runAs('TextReplace', () => die())")
case "inner":      // one plugin's code inside another's
    _ = host.evaluate("__cinder.runAs('TextReplace', () => __cinder.runAs('Unindent', () => die()))")
case "outer":      // and back in the outer one
    _ = host.evaluate("__cinder.runAs('TextReplace', () => { __cinder.runAs('Unindent', () => 1); die(); })")
case "start":      // in a plugin's start()
    _ = host.evaluate("const p = __cinder.plugins.find(p => p.name === 'Unindent'); __cinder.runAs('Unindent', () => 1); p.started = false; p.start = () => die(); __phone.sync()")
case "effect":     // in Discord, doing what a plugin asked for
    _ = host.evaluate("__cinder.runAs('Unindent', () => __native.toast('x'))")
    done.wait()
case "after":      // a moment later, with nothing running
    _ = host.evaluate("__cinder.runAs('Unindent', () => __native.toast('x'))")
    done.wait()
    crash()
case "hook":       // a feature that is going into Discord
    host.note(0, "menu.message", phoenix: true)
    crash()
case "idle":       // Discord's own
    crash()
case "switched":   // just switched on
    host.crashes.switched("TextReplace", on: true)
    defaults.synchronize()
    crash()
case "away":       // the system ends the app in the background, in the middle of a plugin's code
    _ = host.evaluate("__cinder.runAs('TextReplace', () => 1)")
    host.appIsOpen(false)
    trail.set(.runtime, plugin: Trail.id("TextReplace"), feature: 0, step: .plugin)
    killed()
case "memory":     // the system ends the app because memory is short
    host.memoryIsShort()
    trail.set(.runtime, plugin: Trail.id("TextReplace"), feature: 0, step: .plugin)
    killed()
case "old":        // the note is from before a loss of power: its times don't fit
    trail.words[3] = 5
    trail.set(.runtime, plugin: Trail.id("TextReplace"), feature: 0, step: .plugin)
    killed()
default: leave("unknown: \(how)")
}
leave("still alive")
