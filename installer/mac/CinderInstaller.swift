// Cinder Installer for macOS: a small native window that installs, repairs or removes Cinder for
// the current Mac user. Nothing needs admin rights.
//
// Install / Repair:
//   1. quits a running Cinder Discord (after asking),
//   2. copies the Cinder.app inside this installer to ~/Applications/Cinder.app (staged under
//      ~/Library/Application Support/Cinder/install.tmp and swapped in at the end, so a failed
//      install leaves the old one working), quarantine removed,
//   3. optionally adds Cinder to the Dock,
//   4. runs "Cinder --build-only" once (through LaunchServices, so it runs as Cinder), so the
//      first start does not have to wait for the build; its steps come from progress.txt
//      ("<percent>\t<step>") and its outcome from build-result.txt, both written by
//      launcher/cinder_mac.py. If macOS privacy protection keeps Cinder from reading Discord's
//      folder, Cinder writes "blocked" and waits; this window then shows one short message and an
//      Open Settings button, and goes on by itself once the user has allowed Cinder. Nothing works
//      around the protection. This app itself never reads Discord's folder (only Cinder.app does,
//      so Cinder is the one app to allow), and on success it shows Cinder.app in Finder.
//   5. "Open Cinder when Discord opens" (on by default): runs `Cinder --takeover on` (or off), see
//      launcher/mac_takeover.py: discord:// links go to Cinder Link, Discord's Dock tile and login
//      item open Cinder, and a LaunchAgent sends any other start of stock Discord to Cinder.
// Uninstall runs `Cinder --takeover off` (puts all of that back), then removes
// ~/Applications/Cinder.app, the Dock entry and Cinder's Discord copies
// (~/Library/Application Support/Cinder/builds). Settings, plugin data and themes stay unless
// "Also delete my settings" is ticked. Discord's app bundles are never touched.
//
// The same binary is Cinder.app/Contents/Helpers/Cinder Link.app (bundle id dev.inimi.cinder.link),
// the discord:// handler: it passes the URL to Cinder.app and quits.
//
// The same binary ships inside Cinder.app as CinderUI, the launcher's dialogs:
//   --progress --pid N --text T          progress window until pid N exits (reads progress.txt)
//   --alert --text T --ok L [--cancel L] [--error]   exit 0 if L was picked
//   --wait-access --text T --ok L --url U [--reveal APP]   "needs your OK" window; exit 1 on Cancel
// Build and test helpers:
//   --render-icon out.png                the Cinder icon, 1024 px
//   --install [--yes] [--dock] [--direct] [--takeover|--no-takeover] | --uninstall [--yes] [--purge]
//   | --launch | --status
//     the window's actions without the window (--yes: quit a running Cinder Discord unasked;
//     --direct: run the first build as this process's child, not through LaunchServices).
//     --install --map-file FILE: with a patch map of your own; --normal-map: back to the normal one.
//
// "Advanced", closed at first: "Use a patch map from a file (experimental)". The file the user picks, or
// drops on the window, is read once and copied to Cinder's folder (chosen-map.json); the launcher checks
// that copy (launcher/own_map.py), and says no with a reason when it doesn't fit. The map in use is in
// own-map.json, written by the launcher.
import AppKit
import CryptoKit
import Darwin
import UniformTypeIdentifiers

// MARK: - palette (Discord dark, Cinder ember accent)

func rgb(_ v: UInt32) -> NSColor {
    NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
            blue: CGFloat(v & 0xff) / 255, alpha: 1)
}
let kBg = rgb(0x313338), kCard = rgb(0x2b2d31), kHeader = rgb(0xf2f3f5), kText = rgb(0xdbdee1),
    kMuted = rgb(0x949ba4), kAccent = rgb(0xf26b2a), kAccentHot = rgb(0xff8040), kButton = rgb(0x4e5058),
    kButtonHot = rgb(0x6d6f78), kDanger = rgb(0xda373c), kDangerHot = rgb(0xf23f43), kDisabled = rgb(0x3f4147),
    kOk = rgb(0x23a559), kBox = rgb(0x1e1f22)

// MARK: - paths

let home = NSHomeDirectory()
let cinderHome = home + "/Library/Application Support/Cinder"
let buildsDir = cinderHome + "/builds"
let progressPath = cinderHome + "/progress.txt"
let userApps = home + "/Applications"
let installedApp = userApps + "/Cinder.app"
let discordRoot = home + "/Library/Application Support/discord"
let stockHosts = ["/Applications/Discord.app", home + "/Applications/Discord.app"]
let cinderExe = installedApp + "/Contents/MacOS/Cinder"
let linkApp = installedApp + "/Contents/Helpers/Cinder Link.app"
let takeoverState = cinderHome + "/takeover.json"
let agentLabel = "dev.inimi.cinder.redirect"
let agentPlist = home + "/Library/LaunchAgents/" + agentLabel + ".plist"
let lsregisterPath = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
let fm = FileManager.default

func exists(_ p: String) -> Bool { fm.fileExists(atPath: p) }

func bundleVersion(_ app: String) -> String? {
    guard let d = NSDictionary(contentsOfFile: app + "/Contents/Info.plist") else { return nil }
    return d["CFBundleShortVersionString"] as? String
}

/// "0.3.1+1a2b3c4" (as built) -> "Cinder 0.3.1 (1a2b3c4)", the same text as Discord's settings footer.
func displayVersion(_ v: String) -> String {
    if v.isEmpty || v == "dev" || v == "unknown" { return v }
    guard let plus = v.firstIndex(of: "+") else { return "Cinder " + v }
    return "Cinder \(v[..<plus]) (\(v[v.index(after: plus)...]))"
}

/// The Cinder.app this installer carries.
func payloadApp() -> String? {
    guard let r = Bundle.main.resourcePath else { return nil }
    let p = r + "/Cinder.app"
    return exists(p + "/Contents/MacOS/Cinder") ? p : nil
}

func parseVersion(_ s: String) -> [Int]? {
    let parts = s.split(separator: ".").map { Int($0) }
    guard parts.count == 3, parts.allSatisfy({ $0 != nil }) else { return nil }
    return parts.map { $0! }
}

let resultPath = cinderHome + "/build-result.txt"   // "<ok|failed|blocked|nodiscord>\t<text>", from the launcher

func readResult() -> (String, String)? {
    guard let s = try? String(contentsOfFile: resultPath, encoding: .utf8), let tab = s.firstIndex(of: "\t") else { return nil }
    return (String(s[..<tab]), String(s[s.index(after: tab)...]))
}

/// Whether Discord's new app is set up for this Mac user: its version as Cinder last built it, or
/// "found". This app never lists or reads Discord's folder (macOS guards it): only the installed
/// Cinder.app does, so Cinder is the one app the user has to allow. A stat is not guarded.
func findPhoenix() -> String? {
    if exists(discordRoot + "/install-state/phoenix.toml") {
        if let (code, text) = readResult(), code == "ok", text.hasPrefix("phoenix-") { return String(text.dropFirst(8)) }
        return "found"
    }
    for app in stockHosts {
        if let v = bundleVersion(app), let pv = parseVersion(v), pv[0] >= 2 { return v }
    }
    return nil
}

func stockHostInstalled() -> Bool { stockHosts.contains { exists($0) } }

// MARK: - processes

@discardableResult
func runTool(_ path: String, _ args: [String]) -> (Int32, String) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    p.standardInput = FileHandle.nullDevice
    do { try p.run() } catch { return (-1, "\(error)") }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self))
}

/// Patched Discord processes: the ones running from Cinder's builds folder, owned by this user.
func cinderDiscordPids() -> [pid_t] {
    let prefix = (buildsDir as NSString).resolvingSymlinksInPath + "/"
    let (_, out) = runTool("/bin/ps", ["-axo", "pid=,uid=,comm="])
    var pids: [pid_t] = []
    for line in out.split(separator: "\n") {
        let parts = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
        guard parts.count == 3, let pid = pid_t(parts[0]), UInt32(parts[1]) == getuid() else { continue }
        let path = String(parts[2])
        if path.hasPrefix(prefix) && path.hasSuffix("/Contents/MacOS/Discord") { pids.append(pid) }
    }
    return pids
}

func quitCinderDiscord() -> Bool {
    let pids = cinderDiscordPids()
    if pids.isEmpty { return true }
    for p in pids { kill(p, SIGTERM) }
    for _ in 0..<50 {
        if cinderDiscordPids().isEmpty { return true }
        usleep(100_000)
    }
    for p in cinderDiscordPids() { kill(p, SIGKILL) }
    usleep(500_000)
    return cinderDiscordPids().isEmpty
}

/// CINDER_* variables of this process, for `open --env` (tests set CINDER_REST_GET_ONLY this way).
func cinderEnvArgs() -> [String] {
    ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("CINDER_") }.sorted { $0.key < $1.key }
        .flatMap { ["--env", "\($0.key)=\($0.value)"] }
}

// MARK: - a patch map of the user's own (launcher/own_map.py)

let ownMapPath = cinderHome + "/own-map.json", chosenMapPath = cinderHome + "/chosen-map.json"

struct ChosenMap { var name: String, sha256: String }

/// The own map in use: (its SHA-256, the Discord version it is for, whether a signed map is there too).
func ownMap() -> (sha256: String, version: String, replaces: Bool)? {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: ownMapPath)),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
          let sha = o["map_sha256"] as? String, let version = o["version"] as? String else { return nil }
    return (sha, version, o["replaces"] is String)
}

/// Reads the picked file, once, and puts what it read into Cinder's folder. nil: `why` says what is wrong.
/// Whether it is a map at all is for the launcher to say.
func takeMapFile(_ url: URL, _ why: inout String) -> ChosenMap? {
    let most = 16 << 20   // mapapply.MAX_MAP_BYTES
    do {
        guard url.isFileURL, try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            why = "That isn't a file."
            return nil
        }
        let f = try FileHandle(forReadingFrom: url)
        defer { try? f.close() }
        let data = try f.read(upToCount: most + 1) ?? Data()
        if data.count > most { why = "That file is too large for a patch map."; return nil }
        try fm.createDirectory(atPath: cinderHome, withIntermediateDirectories: true)
        try data.write(to: URL(fileURLWithPath: chosenMapPath), options: .atomic)
        return ChosenMap(name: url.lastPathComponent,
                         sha256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())
    } catch {
        why = "That file can't be read: \(error.localizedDescription)"
        return nil
    }
}

// MARK: - Dock (com.apple.dock persistent-apps)

let dockDomain = "com.apple.dock" as CFString
let dockKey = "persistent-apps" as CFString

func dockItems() -> [[String: Any]] {
    CFPreferencesAppSynchronize(dockDomain)
    return CFPreferencesCopyAppValue(dockKey, dockDomain) as? [[String: Any]] ?? []
}

func dockItemPath(_ item: [String: Any]) -> String? {
    guard let tile = item["tile-data"] as? [String: Any], let file = tile["file-data"] as? [String: Any],
          let s = file["_CFURLString"] as? String else { return nil }
    let path = URL(string: s)?.path ?? s
    return path.hasSuffix("/") ? String(path.dropLast()) : path
}

func setDockItems(_ items: [[String: Any]]) {
    CFPreferencesSetAppValue(dockKey, items as CFArray, dockDomain)
    CFPreferencesAppSynchronize(dockDomain)
    runTool("/usr/bin/killall", ["Dock"])
}

func inDock() -> Bool { dockItems().contains { dockItemPath($0) == installedApp } }

func addToDock() {
    var items = dockItems()
    if items.contains(where: { dockItemPath($0) == installedApp }) { return }
    items.append(["tile-type": "file-tile",
                  "tile-data": ["file-label": "Cinder",
                                "file-data": ["_CFURLString": URL(fileURLWithPath: installedApp).absoluteString,
                                              "_CFURLStringType": 15]]])
    setDockItems(items)
}

func removeFromDock() {
    let items = dockItems()
    let kept = items.filter { dockItemPath($0) != installedApp }
    if kept.count != items.count { setDockItems(kept) }
}

// MARK: - Open Cinder when Discord opens (launcher/mac_takeover.py does the work)

/// The user's choice: nil when never made (a new install, or a Cinder from before the option).
func takeoverChoice() -> Bool? {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: takeoverState)),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
    return o["enabled"] as? Bool
}

func takeoverEnabled() -> Bool { takeoverChoice() ?? false }

/// Discord's login items (LaunchAgents com.discord.launcher*.plist) that open Cinder now.
func loginItemsTaken() -> [String] {
    let dir = home + "/Library/LaunchAgents"
    let names = (try? fm.contentsOfDirectory(atPath: dir)) ?? []
    return names.filter { n in
        guard n.hasPrefix("com.discord.launcher"), n.hasSuffix(".plist"),
              let d = NSDictionary(contentsOfFile: dir + "/" + n),
              let args = d["ProgramArguments"] as? [Any] else { return false }
        return args.contains { ($0 as? String).map { $0 == installedApp || $0 == installedApp + "/" } ?? false }
    }
}

/// discord:// opens Cinder Link now.
func linksTaken() -> Bool {
    guard let u = URL(string: "discord://"), let app = NSWorkspace.shared.urlForApplication(toOpen: u) else { return false }
    return Bundle(url: app)?.bundleIdentifier == "dev.inimi.cinder.link"
}

/// Something of Discord's is still Cinder's: by the record (mac_takeover.py takeover_off empties it), or,
/// as a record can be broken or missing, by what really points at Cinder. A record that cannot be read
/// counts as something left.
func takeoverLeft() -> Bool {
    if !loginItemsTaken().isEmpty || linksTaken() { return true }
    guard exists(takeoverState) else { return false }
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: takeoverState)),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return true }
    return o["enabled"] as? Bool == true || ["url_prev", "dock", "login_items"].contains { o[$0] != nil }
}

/// The redirect watcher runs from Cinder.app: stop it before the app is replaced or removed.
func stopWatcher() { runTool("/bin/launchctl", ["bootout", "gui/\(getuid())/\(agentLabel)"]) }

/// `Cinder --takeover on|off`. Returns (ok, its report lines).
func setTakeover(_ on: Bool) -> (Bool, String) {
    guard exists(cinderExe) else { return (false, "Cinder is not installed") }
    let (rc, out) = runTool(cinderExe, ["--takeover", on ? "on" : "off"])
    return (rc == 0, out.trimmingCharacters(in: .whitespacesAndNewlines))
}

// MARK: - work (runs on a worker thread)

struct Reporter {
    var status: (String) -> Void
    var percent: (Int) -> Void
    var blocked: (Bool) -> Void = { _ in }   // Cinder waits for the user's OK in System Settings
}

// macOS 27 never prompts for Discord's folder (Apple's app-protection rules; tccd: "does not allow
// prompting; recording denied"). Cinder's denied read puts Cinder in Files & Folders with a switch
// for Discord; Full Disk Access works too. Same wording as launcher/cinder_mac.py BLOCKED_TEXT.
let privacyURL = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders"
let blockedText = "macOS needs your OK before Cinder can read Discord.\n\nClick Open Settings, then turn on "
    + "Discord under Cinder. Not listed? Drag Cinder from the Finder window (Applications in your "
    + "home folder) into Full Disk Access.\n\nCinder goes on by itself."
let waitCancelPath = cinderHome + "/wait-cancel"   // tells a waiting Cinder (--build-only) to stop

/// System Settings at Files & Folders, and the app selected in Finder (to drag into Full Disk Access).
func openPrivacySettings(reveal app: String) {
    if exists(app) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: app)]) }
    runTool("/usr/bin/open", [privacyURL])   // last, so Settings is in front
}

func readProgress() -> (Int, String)? {
    guard let s = try? String(contentsOfFile: progressPath, encoding: .utf8), let tab = s.firstIndex(of: "\t"),
          let pct = Int(s[..<tab]) else { return nil }
    return (max(0, min(100, pct)), String(s[s.index(after: tab)...]))
}

/// Result text: prefix "!" marks an error, "+" a success.
/// map: a file takeMapFile has copied, to be used for this Discord version. When the launcher refuses it, or
/// its build fails, Cinder is built without it, so the user has a Cinder that works either way.
func doInstall(dock: Bool, takeover: Bool?, map: ChosenMap? = nil, direct: Bool = false, _ r: Reporter) -> String {
    defer { try? fm.removeItem(atPath: chosenMapPath) }
    guard let payload = payloadApp() else { return "!This installer has no Cinder app in it." }
    r.status("Copying Cinder...")
    let stage = cinderHome + "/install.tmp", old = cinderHome + "/install.old"
    try? fm.removeItem(atPath: stage)
    try? fm.removeItem(atPath: old)
    do {
        try fm.createDirectory(atPath: stage, withIntermediateDirectories: true)
        try fm.createDirectory(atPath: userApps, withIntermediateDirectories: true)
    } catch { return "!Could not create folders: \(error.localizedDescription)" }
    let fresh = stage + "/Cinder.app"
    let (rc, out) = runTool("/usr/bin/ditto", [payload, fresh])
    if rc != 0 { try? fm.removeItem(atPath: stage); return "!Could not copy Cinder: \(out.prefix(200))" }
    runTool("/usr/bin/xattr", ["-dr", "com.apple.quarantine", fresh])

    r.status("Replacing the old version...")
    // The main executable carries the ad-hoc signature, so equal bytes mean the same code identity.
    let exe = "/Contents/MacOS/Cinder"
    let sameCode = fm.contentsEqual(atPath: installedApp + exe, andPath: fresh + exe)
    stopWatcher()   // it runs from the old Cinder.app; --takeover on starts the new one
    if exists(installedApp) {
        do {
            try fm.createDirectory(atPath: old, withIntermediateDirectories: true)
            try fm.moveItem(atPath: installedApp, toPath: old + "/Cinder.app")
        } catch {
            try? fm.removeItem(atPath: stage)
            return "!Could not replace the installed Cinder (is it open?)"
        }
    }
    do { try fm.moveItem(atPath: fresh, toPath: installedApp) } catch {
        if exists(old + "/Cinder.app") { try? fm.moveItem(atPath: old + "/Cinder.app", toPath: installedApp) }
        return "!Could not move the new files into place: \(error.localizedDescription)"
    }
    try? fm.removeItem(atPath: old)
    try? fm.removeItem(atPath: stage)
    runTool(lsregisterPath, ["-f", installedApp])
    if exists(linkApp) { runTool(lsregisterPath, ["-f", linkApp]) }
    // Before the first build, which may wait for the user's OK in System Settings: the choice holds
    // even if this window is closed while it waits. nil (command line without the flag): as it was.
    var takeoverNote = ""
    if let on = takeover ?? (takeoverEnabled() ? true : nil) {
        r.status(on ? "Setting Discord to open Cinder..." : "Setting Discord to open by itself...")
        let (ok, out) = setTakeover(on)
        if !ok { takeoverNote = " (\"Open Cinder when Discord opens\" did not fully apply: "
                 + out.split(separator: "\n").joined(separator: "; ") + ")" }
    }
    if dock { r.status("Adding Cinder to the Dock..."); addToDock() }
    // Cinder is ad-hoc signed: a new build has a new code requirement, and macOS keeps answering
    // from the old build's entry ("Failed to match existing code requirement"), even if the user
    // turned it on. When the code changed, clear Cinder's own entry so the next read makes a fresh
    // one the user can turn on. (Same bytes, e.g. Repair with the same installer: keep it.)
    if !sameCode {
        runTool("/usr/bin/tccutil", ["reset", "SystemPolicyAppDataDetailed", "dev.inimi.cinder"])
    }

    if map != nil {
        if prepare(["--map-file", chosenMapPath, "--map-sha256", map!.sha256], direct: direct, r) != nil {
            return "!Cinder is installed, but macOS could not start it, so your patch map was not used. Click Repair / Update to try again." + takeoverNote
        }
        if readResult()?.0 == "ok" {
            guard ownMap()?.sha256 == map!.sha256 else {   // the launcher compares it too
                let after = doNormalMap(direct: direct, r)
                return "!Stopped: Cinder used another patch map than the file you chose. " + String(after.dropFirst()) + takeoverNote
            }
            let more = ownMap()?.replaces == true ? " There is a signed patch map for this version too: yours is used instead." : ""
            return firstBuildOutcome(dock: dock) + " It uses your own patch map \(map!.sha256.prefix(8)) until Discord updates." + more + takeoverNote
        }
        if ["mapfile", "failed"].contains(readResult()?.0) {
            let why = readResult()!.1
            if let done = prepare([], direct: direct, r) { return "!Your patch map was not used: \(why). " + String(done.dropFirst()) + takeoverNote }
            return "!Your patch map was not used: \(why). " + String(firstBuildOutcome(dock: dock).dropFirst()) + ownMapNote() + takeoverNote
        }
        return firstBuildOutcome(dock: dock) + takeoverNote   // blocked, or it did not finish
    }
    if let done = prepare([], direct: direct, r) { return done }
    return firstBuildOutcome(dock: dock) + ownMapNote() + takeoverNote
}

/// The own map a build was made with (its build.json). The launcher can refuse the kept one and fail to delete
/// it: then own-map.json is still there, but the build doesn't use it.
func builtWith(_ build: String) -> String? {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: "\(buildsDir)/\(build)/build.json")),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
    return o["own_map"] as? String
}

/// After Install or Repair without a new file: the map chosen before stays, and the user should know.
func ownMapNote() -> String {
    guard let (code, build) = readResult(), code == "ok", let own = ownMap(), builtWith(build) == own.sha256 else { return "" }
    return " It still uses your own patch map \(own.sha256.prefix(8)) until Discord updates. To take it out: Advanced, \"Use the normal map again\"."
}

/// "Use the normal map again": only a new build of the installed Cinder.
func doNormalMap(direct: Bool = false, _ r: Reporter) -> String {
    guard exists(cinderExe) else { return "!Cinder is not installed." }
    if prepare(["--no-map-file"], direct: direct, r) != nil {
        return "!macOS could not start Cinder. Your own patch map is " + (exists(ownMapPath) ? "still there." : "out.")
    }
    switch readResult() {
    case ("ok", _)?: return "+Cinder uses the normal patch map again."
    case ("mapfile", let why)?: return "!Nothing was changed: \(why)."
    default: break
    }
    // The launcher takes the map out first, whatever comes of the build after it.
    let outcome = firstBuildOutcome(dock: false)
    let gone = exists(ownMapPath) ? "Your own patch map is still there. " : "Your own patch map is out. "
    return String(outcome.prefix(1)) + gone + String(outcome.dropFirst())
}

/// `Cinder --build-only` with these arguments more. How it ended is in readResult(). Non-nil: macOS could not
/// start it, with the text for a normal install.
func prepare(_ extra: [String], direct: Bool, _ r: Reporter) -> String? {
    r.status("Preparing Discord (first start): starting...")
    try? fm.removeItem(atPath: progressPath)
    try? fm.removeItem(atPath: resultPath)
    try? fm.removeItem(atPath: waitCancelPath)
    let start = Date()
    var attempt = 0
    while true {
        attempt += 1
        if let done = runFirstBuild(extra, direct: direct, since: start, r) { return done }
        // Cinder ended while still blocked, but nobody cancelled and time is left: System Settings
        // may have quit it ("Quit & Reopen") right after the user allowed it. Run it once more.
        if attempt >= 2 || readResult()?.0 != "blocked" || exists(waitCancelPath)
            || Date().timeIntervalSince(start) > 9 * 60 { break }
    }
    return nil
}

/// One `Cinder --build-only` run, shown step by step. Non-nil: the final result text already.
func runFirstBuild(_ extra: [String], direct: Bool, since start: Date, _ r: Reporter) -> String? {
    // The build reads Discord's folder, which macOS guards. Started through LaunchServices it runs
    // as Cinder (its own responsible app), so the OK the user gives is Cinder's, the one every start
    // needs; this installer (often run from the DMG) never needs one. When blocked, Cinder writes
    // "blocked", waits for the OK and goes on by itself. --direct (ssh tests) runs it as our child.
    let p = Process()
    if direct {
        p.executableURL = URL(fileURLWithPath: installedApp + "/Contents/MacOS/Cinder")
        p.arguments = ["--build-only"] + extra
    } else {
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-W", "-n"] + cinderEnvArgs() + [installedApp, "--args", "--build-only"] + extra
    }
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch {
        return "+Cinder is installed. Start it from your Applications folder (it prepares Discord on its first start)."
    }
    // Show each step of the build as the launcher reports it, so the window never looks stuck.
    var last: (Int, String)? = nil
    var waiting = false
    while p.isRunning && Date().timeIntervalSince(start) < 15 * 60 {
        usleep(300_000)
        let blocked = readResult()?.0 == "blocked"
        if blocked != waiting {
            waiting = blocked
            r.blocked(blocked)
            last = nil
            if blocked { r.percent(-1); r.status(blockedText) }
        }
        if !waiting, let (pct, t) = readProgress(), last == nil || last! != (pct, t) {
            last = (pct, t)
            r.percent(pct)
            r.status("Preparing Discord (first start): \(t) (\(pct)%)")
        }
    }
    if waiting { r.blocked(false) }
    if p.isRunning { p.terminate() }
    p.waitUntilExit()
    r.percent(-1)
    return nil
}

func firstBuildOutcome(dock: Bool) -> String {
    switch readResult() {
    case ("ok", _)?: break
    case ("paused", _)?:
        // install.sh --check-update paused Cinder for this Discord build (no release supports it yet).
        return "+Cinder is installed. It waits for a Cinder release that supports this Discord version; until then Discord starts without it."
    case ("blocked", _)?:
        return "!Cinder is installed, but macOS has not allowed it to read Discord yet. Start Cinder: it asks again."
    case ("nodiscord", _)?:
        return "!Cinder is installed, but Discord's new app is not set up for this Mac user yet. Open Discord once, then click Repair / Update."
    case let (_, why)?:
        return "!Cinder is installed, but preparing this Discord version failed: \(why) Details: \(cinderHome)/launcher.log"
    case nil:
        return "!Cinder is installed, but preparing Discord did not finish. Details: \(cinderHome)/launcher.log"
    }
    return "+Cinder is installed. Start \"Cinder\" from your Applications folder" + (dock ? " or the Dock." : ".")
}

/// What the launcher and this installer make in Cinder's folder, and with "purge" what the runtime keeps
/// there (as linux.py's DATA_NAMES). Nothing else is deleted: a file Cinder does not know is somebody's.
let ourFolders = ["builds", "install.tmp", "install.old"], dataFolders = ["userplugins", "themes"]
// The names with something that changes are exactly as Cinder writes them, so that no name somebody gave a file matches:
// .log.<6 letters or digits> (install.sh, mktemp), takeover.json.broken-<1 to 99> and datastore.json.bad-<unix time>.
let ourNames = ["progress.txt", "progress.txt.tmp", ".log." + String(repeating: "[0-9A-Za-z]", count: 6), "progress-detail.txt",
                "stock-allowed", "takeover.json", "takeover.json.tmp", "takeover.json.broken", "takeover.json.broken-[1-9]",
                "takeover.json.broken-[1-9][0-9]", "build-result.txt", "wait-cancel", "launcher.lock",
                "own-map.json", "chosen-map.json"]
let dataNames = ["settings.json", "settings.json.tmp", "datastore.json", "datastore.json.tmp",
                 "datastore.json.bad-" + String(repeating: "[0-9]", count: 10), "msglog.jsonl", "notification-log.json",
                 "notification-log.json.tmp", "health.json", "health.json.tmp", "errors.json", "import-vencord.json",
                 "import-vencord.imported.json", "vpcore.log", "vpcore.log.1", "launcher.log", "launcher.log.1", "install.log",
                 "install.log.1", "core.lock", "cinder.lock", "vp-symbols.json", "dev-page",
                 "cinder.log", "cinder.log.1", "redirect.log", "redirect.log.1", "debug-cmd.txt"]

/// Removes the files of Cinder's folder with these names, and these folders. A folder with the name of a file (or the
/// other way round) is not Cinder's and stays. A link goes itself, never what it points at.
func removeNamed(_ patterns: [String], folders: [String], _ failed: inout [String]) {
    for name in ((try? fm.contentsOfDirectory(atPath: cinderHome)) ?? []).sorted()
        where folders.contains(name) || patterns.contains(where: { fnmatch($0, name, 0) == 0 }) {
        let kind = (try? fm.attributesOfItem(atPath: cinderHome + "/" + name))?[.type] as? FileAttributeType
        if kind != .typeSymbolicLink && (kind == .typeDirectory) != folders.contains(name) { continue }
        do { try fm.removeItem(atPath: cinderHome + "/" + name) } catch { failed.append(cinderHome + "/" + name) }
    }
}

/// The signed patch maps the launcher kept (cinder_mac.py MAPS_DIR), and their folder when nothing else is in it.
func removeMaps(_ failed: inout [String]) {
    let dir = cinderHome + "/maps"
    guard (try? fm.attributesOfItem(atPath: dir))?[.type] as? FileAttributeType == .typeDirectory else { return }
    for name in (try? fm.contentsOfDirectory(atPath: dir)) ?? [] where fnmatch("stable-osx-arm64-[0-9]*.json", name, 0) == 0 {
        do { try fm.removeItem(atPath: dir + "/" + name) } catch { failed.append(dir + "/" + name) }
    }
    rmdir(dir)
}

func doUninstall(purge: Bool, _ r: Reporter) -> String {
    r.status("Giving Discord back its Dock tile, links and login item...")
    var failed: [String] = []
    // First, and nothing is removed before it worked: only the installed Cinder can give these back,
    // from its record (takeover.json) and backups (takeover/), all of which go below.
    // Only when there is a sign it was ever switched on: an older Cinder has no --takeover.
    let backups = cinderHome + "/takeover"
    if exists(cinderExe) && (exists(takeoverState) || exists(agentPlist) || exists(backups) || takeoverLeft()) {
        let (ok, out) = setTakeover(false)
        let still = loginItemsTaken()   // an older Cinder does not look when its record is broken
        if !ok || !still.isEmpty {
            let lines = out.split(separator: "\n").map(String.init)
            var left = lines.filter { $0.hasPrefix("! ") }.map { String($0.dropFirst(2)) }
            if ok { for n in still { left.append("login item \(n) still opens Cinder: turn \"open at login\" off in Discord") } }
            return "!Cinder is still installed: not everything could be given back to Discord.\n"
                + (left.isEmpty ? lines : left).map { "- " + $0 }.joined(separator: "\n")
                + "\nThen uninstall again. Nothing was deleted."
        }
    } else if !exists(cinderExe) && takeoverLeft() {
        return "!Discord's links, Dock tile or login item still belong to Cinder, and Cinder.app, which gives them "
            + "back, is missing. Install Cinder again, then uninstall it. Nothing was deleted."
    }
    stopWatcher()   // also when Cinder.app is already gone
    if exists(agentPlist) { try? fm.removeItem(atPath: agentPlist) }
    if exists(linkApp) { runTool(lsregisterPath, ["-u", linkApp]) }
    r.status("Removing Cinder...")
    removeFromDock()
    removeNamed(ourNames, folders: ourFolders, &failed)
    removeMaps(&failed)
    rmdir(backups)   // only when empty: a backup that is still there was not given back
    if purge { removeNamed(dataNames, folders: dataFolders, &failed) }
    // The app last: a second try starts from it.
    if failed.isEmpty && exists(installedApp) {
        // Another program can be called Cinder too.
        if Bundle(path: installedApp)?.bundleIdentifier == "dev.inimi.cinder" {
            do { try fm.removeItem(atPath: installedApp) } catch { failed.append(installedApp) }
        } else {
            failed.append(installedApp + " (not known to be this Cinder: look at it, then delete it yourself)")
        }
    }
    var note = ""
    if purge {
        rmdir(cinderHome)
        let left = ((try? fm.contentsOfDirectory(atPath: cinderHome)) ?? []).filter { $0 != ".DS_Store" }.sorted()
        if !left.isEmpty { note = " Left in \(cinderHome), as they are not Cinder's or still needed: " + left.joined(separator: ", ") + "." }
    }
    if !failed.isEmpty { return "!Cinder is not completely uninstalled. These could not be removed: " + failed.joined(separator: ", ") + ". Then uninstall again." + note }
    return "+Cinder is uninstalled. Discord opens by itself again." + note
}

func launchCinder() -> Bool {
    runTool("/usr/bin/open", cinderEnvArgs() + [installedApp]).0 == 0
}

// MARK: - drawing helpers

func roundRect(_ r: NSRect, _ radius: CGFloat, _ c: NSColor) {
    c.setFill()
    NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius).fill()
}

func drawText(_ s: String, _ r: NSRect, font: NSFont, color: NSColor, align: NSTextAlignment = .left,
              single: Bool = false, center: Bool = false) {
    let ps = NSMutableParagraphStyle()
    ps.alignment = align
    ps.lineBreakMode = single ? .byTruncatingTail : .byWordWrapping
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: ps]
    var rect = r
    if center {
        let h = (s as NSString).size(withAttributes: attrs).height
        rect = NSRect(x: r.minX, y: r.minY + (r.height - h) / 2, width: r.width, height: h)
    }
    (s as NSString).draw(with: rect, options: single ? [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
                                                     : [.usesLineFragmentOrigin], attributes: attrs)
}

/// The Cinder mark: an ember drop (flame) in the accent colour. Flipped coordinates (y down).
func drawMark(cx: CGFloat, cy: CGFloat, s: CGFloat) {
    let p = NSBezierPath()
    p.move(to: NSPoint(x: cx, y: cy - s))
    p.curve(to: NSPoint(x: cx, y: cy + s * 0.8), controlPoint1: NSPoint(x: cx + s * 0.9, y: cy - s * 0.1),
            controlPoint2: NSPoint(x: cx + s * 0.8, y: cy + s * 0.75))
    p.curve(to: NSPoint(x: cx, y: cy - s), controlPoint1: NSPoint(x: cx - s * 0.8, y: cy + s * 0.75),
            controlPoint2: NSPoint(x: cx - s * 0.9, y: cy - s * 0.1))
    p.close()
    NSGradient(starting: rgb(0xffbe5a), ending: kAccent)?.draw(in: p, angle: 90)
    let t = s * 0.45
    let q = NSBezierPath()
    q.move(to: NSPoint(x: cx, y: cy - t * 0.2))
    q.curve(to: NSPoint(x: cx, y: cy + t * 1.5), controlPoint1: NSPoint(x: cx + t * 0.7, y: cy + t * 0.5),
            controlPoint2: NSPoint(x: cx + t * 0.5, y: cy + t * 1.5))
    q.curve(to: NSPoint(x: cx, y: cy - t * 0.2), controlPoint1: NSPoint(x: cx - t * 0.5, y: cy + t * 1.5),
            controlPoint2: NSPoint(x: cx - t * 0.7, y: cy + t * 0.5))
    q.close()
    rgb(0xffe4a0).setFill()
    q.fill()
}

/// The app icon (installer/build.py draw_icon, on the macOS icon grid): flipped, 1024 x 1024.
func drawIcon() {
    let k: CGFloat = 824.0 / 240.0, o: CGFloat = 100   // the 256-px design's 8..248 box -> 100..924
    func P(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: o + (x - 8) * k, y: o + (y - 8) * k) }
    roundRect(NSRect(x: o, y: o, width: 824, height: 824), 185, kBox)
    func flame(_ cx: CGFloat, _ top: CGFloat, _ bottom: CGFloat, _ half: CGFloat, _ c: UInt32) {
        var pts: [NSPoint] = []
        for i in 0...40 {
            let t = CGFloat(i) / 40, y = top + (bottom - top) * t
            let w = half * (1 - pow(1 - t, 2.2)) * pow(1 - pow(t, 6) * 0.9, 0.5)
            pts.append(P(cx + w, y))
        }
        pts += pts.reversed().map { NSPoint(x: 2 * P(cx, 0).x - $0.x, y: $0.y) }
        let path = NSBezierPath()
        path.move(to: pts[0])
        for p in pts.dropFirst() { path.line(to: p) }
        path.close()
        rgb(c).setFill()
        path.fill()
    }
    flame(128, 36, 222, 78, 0xf26b2a)
    flame(128, 100, 214, 44, 0xffbe5a)
    flame(128, 150, 208, 20, 0xffecb4)
}

class FlippedView: NSView { override var isFlipped: Bool { true } }

/// Test aid: after a second, draw the view to a PNG and quit.
func snapshot(_ content: NSView, _ path: String) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
        if let rep = content.bitmapImageRepForCachingDisplay(in: content.bounds) {
            content.cacheDisplay(in: content.bounds, to: rep)
            try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
        }
        exit(0)
    }
}

// MARK: - installer window

enum Btn: Int, CaseIterable { case install, uninstall, launch, dock, purge, settings, takeover, advanced, mapFile, normalMap }
let advancedHeight: CGFloat = 126   // what "Advanced" adds to the window
enum Work { case install, uninstall, normalMap }

final class InstallerView: FlippedView {
    var rects: [Btn: NSRect] = [:]
    var hot: Btn? = nil, down: Btn? = nil
    var busy = false, dock = false, purge = false, takeover = true
    var waiting = false   // Cinder is blocked and waits for the user's OK in System Settings
    var status = "", statusError = false, statusOK = false
    var pct = -1, tick = 0
    var advanced = false, map: ChosenMap? = nil   // nothing of "Advanced" is on by itself
    var own: (sha256: String, version: String, replaces: Bool)? = nil
    var phoenix: String? = nil, installed: String? = nil, version = "dev"
    var timer: Timer? = nil

    override init(frame: NSRect) {
        super.init(frame: frame)
        try? fm.removeItem(atPath: chosenMapPath)   // left over: only a file picked in this window counts
        refresh()
        registerForDraggedTypes([.fileURL])
        dock = !inDock() && installed == nil
        takeover = takeoverChoice() ?? true   // on by default, until the user switches it off
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow,
                                                               .inVisibleRect, .cursorUpdate], owner: self))
    }
    required init?(coder: NSCoder) { fatalError() }

    func refresh() {
        phoenix = findPhoenix()
        installed = exists(installedApp + "/Contents/MacOS/Cinder") ? (bundleVersion(installedApp) ?? "unknown") : nil
        version = payloadApp().flatMap(bundleVersion) ?? "dev"
        own = ownMap()
    }

    func enabled(_ b: Btn) -> Bool {
        if b == .settings { return waiting }
        if busy { return false }
        switch b {
        case .uninstall, .launch, .purge: return installed != nil
        case .install, .mapFile: return payloadApp() != nil
        case .normalMap: return own != nil && installed != nil
        default: return true
        }
    }

    override func draw(_ dirty: NSRect) {
        kBg.setFill()
        bounds.fill()
        let m: CGFloat = 32, w = bounds.width
        var y: CGFloat = 20
        drawMark(cx: m + 20, cy: y + 26, s: 24)
        drawText("Cinder", NSRect(x: m + 56, y: y, width: w - 2 * m - 56, height: 40),
                 font: .systemFont(ofSize: 26, weight: .bold), color: kHeader, single: true, center: true)
        drawText("Plugins for Discord's new desktop app", NSRect(x: m + 56, y: y + 38, width: w - 2 * m - 56, height: 18),
                 font: .systemFont(ofSize: 12), color: kMuted, single: true)
        y += 80

        let card = NSRect(x: m, y: y, width: w - 2 * m, height: 92)
        roundRect(card, 8, kCard)
        var cy = y + 14
        func row(_ k: String, _ v: String, _ c: NSColor) {
            drawText(k, NSRect(x: m + 16, y: cy, width: 150, height: 20), font: .systemFont(ofSize: 14), color: kMuted, single: true)
            drawText(v, NSRect(x: m + 170, y: cy, width: card.maxX - 16 - (m + 170), height: 20),
                     font: .systemFont(ofSize: 14), color: c, single: true)
            cy += 22
        }
        row("Discord Phoenix", phoenix ?? "not found", phoenix == nil ? kDangerHot : kText)   // "installed": unreadable here
        row("Installed Cinder", installed.map(displayVersion) ?? "not installed", kText)
        row("This installer", displayVersion(version), kText)
        y = card.maxY + 20

        let bw = (w - 2 * m - 24) / 3, bh: CGFloat = 38
        rects[.install] = NSRect(x: m, y: y, width: bw, height: bh)
        rects[.uninstall] = NSRect(x: m + bw + 12, y: y, width: bw, height: bh)
        rects[.launch] = NSRect(x: m + 2 * bw + 24, y: y, width: w - m - (m + 2 * bw + 24), height: bh)
        button(.install, installed == nil ? "Install" : "Repair / Update", kAccent, kAccentHot)
        button(.uninstall, "Uninstall", kDanger, kDangerHot)
        button(.launch, "Start Cinder", kButton, kButtonHot)
        y += bh + 14
        rects[.takeover] = NSRect(x: m, y: y, width: w - 2 * m, height: 26)
        check(.takeover, takeover, "Open Cinder when Discord opens (Dock, Spotlight, links, login)")
        y += 30
        rects[.dock] = NSRect(x: m, y: y, width: 250, height: 26)
        check(.dock, dock, "Add to the Dock")
        rects[.purge] = NSRect(x: m + 260, y: y, width: w - m - (m + 260), height: 26)
        check(.purge, purge, "Uninstall: also delete my settings")
        y += 30
        rects[.advanced] = NSRect(x: m, y: y, width: 110, height: 26)
        drawText((advanced ? "\u{25be}" : "\u{25b8}") + "  Advanced", rects[.advanced]!, font: .systemFont(ofSize: 13),
                 color: hot == .advanced ? kText : kMuted, single: true, center: true)
        rects[.mapFile] = nil
        rects[.normalMap] = nil
        if advanced { drawAdvanced(m, y + 30, w) }
        y += 38 + (advanced ? advancedHeight : 0)

        if busy {
            let track = NSRect(x: m, y: y, width: w - 2 * m, height: 6)
            roundRect(track, 3, kBox)
            if pct >= 0 {   // known progress: the track fills up
                roundRect(NSRect(x: track.minX, y: track.minY, width: max(6, track.width * CGFloat(pct) / 100), height: 6), 3, kAccent)
            } else {        // indeterminate: an ember segment sliding along the track
                let seg = track.width / 4
                let pos = CGFloat((tick * 6) % Int(track.width + seg)) - seg
                let l = max(pos, 0), r = min(pos + seg, track.width)
                if r > l { roundRect(NSRect(x: track.minX + l, y: track.minY, width: r - l, height: 6), 3, kAccent) }
            }
            y += 18
        }
        var st = status
        if st.isEmpty {
            st = CommandLine.arguments.contains("--uninstall-mode")
                ? "Click Uninstall to remove Cinder. Discord opens by itself again."
                : "Cinder installs for your Mac user only. Discord's own app files are never changed. "
                + "Client mods are against Discord's Terms of Service and can put your account at risk."
        }
        let sc = statusError ? kDangerHot : statusOK ? kOk : (status.isEmpty ? kMuted : kText)
        let font = NSFont.systemFont(ofSize: 13)
        drawText(st, NSRect(x: m, y: y, width: w - 2 * m, height: bounds.height - y - 12), font: font, color: sc)
        rects[.settings] = nil
        if waiting {   // the one button: under the message
            let h = (st as NSString).boundingRect(with: NSSize(width: w - 2 * m, height: 1000), options: [.usesLineFragmentOrigin],
                                                  attributes: [.font: font]).height
            rects[.settings] = NSRect(x: m, y: min(y + ceil(h) + 10, bounds.height - 44), width: 170, height: 34)
            button(.settings, "Open Settings", kAccent, kAccentHot)
        }
    }

    func drawAdvanced(_ m: CGFloat, _ top: CGFloat, _ w: CGFloat) {
        rects[.mapFile] = NSRect(x: m, y: top, width: w - 2 * m, height: 26)
        check(.mapFile, map != nil, map.map { "Patch map: \($0.name) (SHA-256 \($0.sha256.prefix(8)))" }
              ?? "Use a patch map from a file (experimental)")
        drawText("Only use a map from somebody you trust: it decides what Cinder changes in Discord. It is used for "
                 + "this Discord version only, from the next Install or Repair on.",
                 NSRect(x: m + 28, y: top + 28, width: w - 2 * m - 28, height: 36), font: .systemFont(ofSize: 12), color: kMuted)
        if let own = own {
            rects[.normalMap] = NSRect(x: w - m - 190, y: top + 72, width: 190, height: 30)
            button(.normalMap, "Use the normal map again", kButton, kButtonHot)
            drawText("In use: your own map \(own.sha256.prefix(8)), for Discord \(own.version)",
                     NSRect(x: m + 28, y: top + 72, width: w - 2 * m - 28 - 200, height: 30),
                     font: .systemFont(ofSize: 12), color: kText, single: true, center: true)
        }
    }

    func setAdvanced(_ on: Bool) {
        if on == advanced { return }
        advanced = on
        grow(on ? advancedHeight : -advancedHeight)
    }

    func pickMap(_ url: URL) {
        var why = ""
        map = takeMapFile(url, &why)
        setStatus(map == nil ? "!" + why : "Click \(installed == nil ? "Install" : "Repair / Update") to use this patch map.")
    }

    // Dropping a map on the window: only while "Advanced" is open, so that nobody does it by accident.
    func dropped(_ s: NSDraggingInfo) -> URL? {
        guard advanced, !busy, enabled(.mapFile),
              let urls = s.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
              urls.count == 1 else { return nil }
        return urls[0]
    }
    override func draggingEntered(_ s: NSDraggingInfo) -> NSDragOperation { dropped(s) == nil ? [] : .copy }
    override func performDragOperation(_ s: NSDraggingInfo) -> Bool {
        guard let url = dropped(s) else { return false }
        pickMap(url)
        return true
    }

    func button(_ b: Btn, _ label: String, _ base: NSColor, _ hotC: NSColor) {
        let r = rects[b]!
        roundRect(r, 4, !enabled(b) ? kDisabled : (hot == b ? hotC : base))
        drawText(label, r, font: .systemFont(ofSize: 14, weight: .semibold), color: enabled(b) ? .white : kMuted,
                 align: .center, single: true, center: true)
    }

    func check(_ b: Btn, _ on: Bool, _ label: String) {
        let r = rects[b]!, s: CGFloat = 18
        let box = NSRect(x: r.minX, y: r.minY + (r.height - s) / 2, width: s, height: s)
        roundRect(box, 4, !enabled(b) ? kDisabled : on ? kAccent : kBox)
        if on {
            let p = NSBezierPath()
            p.move(to: NSPoint(x: box.minX + 4, y: box.minY + 9))
            p.line(to: NSPoint(x: box.minX + 8, y: box.minY + 13))
            p.line(to: NSPoint(x: box.minX + 14, y: box.minY + 5))
            p.lineWidth = 2
            NSColor.white.setStroke()
            p.stroke()
        }
        drawText(label, NSRect(x: box.maxX + 10, y: r.minY, width: r.width - s - 10, height: r.height),
                 font: .systemFont(ofSize: 14), color: enabled(b) ? kText : kMuted, single: true, center: true)
    }

    func hit(_ e: NSEvent) -> Btn? {
        let p = convert(e.locationInWindow, from: nil)
        return Btn.allCases.first { rects[$0]?.contains(p) == true }
    }
    override func mouseMoved(with e: NSEvent) {
        let h = hit(e)
        if h != hot { hot = h; needsDisplay = true }
        (h != nil && enabled(h!) ? NSCursor.pointingHand : NSCursor.arrow).set()
    }
    override func mouseExited(with e: NSEvent) { hot = nil; needsDisplay = true; NSCursor.arrow.set() }
    override func mouseDown(with e: NSEvent) { down = hit(e) }
    override func mouseUp(with e: NSEvent) {
        let h = hit(e)
        if let h = h, h == down { click(h) }
        down = nil
    }

    func click(_ b: Btn) {
        guard enabled(b) else { return }
        switch b {
        case .install: start(.install)
        case .uninstall: start(.uninstall)
        case .normalMap: start(.normalMap)
        case .advanced: setAdvanced(!advanced)
        case .mapFile:
            if map != nil {
                map = nil
                try? fm.removeItem(atPath: chosenMapPath)
                setStatus("")
                break
            }
            let p = NSOpenPanel()
            p.message = "Choose a patch map from somebody you trust"
            p.allowedContentTypes = [.json]
            if p.runModal() == .OK, let url = p.url { pickMap(url) }
        case .launch:
            if !launchCinder() { setStatus("!Could not start Cinder.") } else { NSApp.terminate(nil) }
        case .dock: dock.toggle()
        case .takeover: takeover.toggle()
        case .purge: purge.toggle()
        case .settings: openPrivacySettings(reveal: installedApp)
        }
        needsDisplay = true
    }

    /// While Cinder waits for the user's OK the window is taller: the message and its button.
    func setWaiting(_ b: Bool) {
        if b != waiting { grow(b ? 90 : -90) }
        waiting = b
        needsDisplay = true
    }

    func grow(_ dh: CGFloat) {
        guard let win = window else { return }
        var f = win.frame
        f.origin.y -= dh
        f.size.height += dh
        win.setFrame(f, display: true, animate: true)
    }

    func setStatus(_ s: String) {
        statusError = s.hasPrefix("!")
        statusOK = s.hasPrefix("+")
        status = statusError || statusOK ? String(s.dropFirst()) : s
        needsDisplay = true
    }

    func confirm(_ text: String, ok: String) -> Bool {
        let a = NSAlert()
        a.messageText = "Cinder"
        a.informativeText = text
        a.addButton(withTitle: ok)
        a.addButton(withTitle: "Cancel")
        return a.runModal() == .alertFirstButtonReturn
    }

    func start(_ work: Work) {
        if busy { return }
        let install = work == .install
        if install && phoenix == nil {
            setStatus(stockHostInstalled()
                ? "!Discord has not set up its new app for this Mac user yet. Open Discord once, then run this again."
                : "!Discord is not installed for this Mac user. Install it from discord.com, open it once, then run this again.")
            return
        }
        if work == .uninstall && !confirm(purge ? "Uninstall Cinder and delete its settings and plugin data?"
                                      : "Uninstall Cinder? Your settings are kept.", ok: "Uninstall") { return }
        if !cinderDiscordPids().isEmpty {
            if !confirm("Discord is running with Cinder. It has to be closed to continue.\n\nClose it now?", ok: "Close Discord") { return }
            if !quitCinderDiscord() { setStatus("!Discord with Cinder could not be closed."); return }
        }
        busy = true
        pct = -1
        statusError = false
        statusOK = false
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            self.tick += 1
            self.needsDisplay = true
        }
        let dockOn = dock, purgeOn = purge, takeoverOn = takeover, chosen = map
        let rep = Reporter(status: { s in DispatchQueue.main.async { self.status = s; self.needsDisplay = true } },
                           percent: { p in DispatchQueue.main.async { self.pct = p; self.needsDisplay = true } },
                           blocked: { b in DispatchQueue.main.async { self.setWaiting(b) } })
        Thread.detachNewThread {
            let result: String
            switch work {
            case .install: result = doInstall(dock: dockOn, takeover: takeoverOn, map: chosen, rep)
            case .uninstall: result = doUninstall(purge: purgeOn, rep)
            case .normalMap: result = doNormalMap(rep)
            }
            DispatchQueue.main.async {
                self.busy = false
                if install { self.map = nil }   // its copy is gone: used, or refused
                self.timer?.invalidate()
                self.timer = nil
                self.setWaiting(false)
                self.refresh()
                self.setStatus(result)
                if install && result.hasPrefix("+") {   // show where Cinder is, so it is easy to find
                    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: installedApp)])
                }
            }
        }
        needsDisplay = true
    }
}

final class InstallerDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    var view: InstallerView!

    func applicationDidFinishLaunching(_ n: Notification) {
        makeMenu()
        view = InstallerView(frame: NSRect(x: 0, y: 0, width: 600, height: 456))
        window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Cinder Installer"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = kBg
        let content = BgView(frame: NSRect(x: 0, y: 0, width: 600, height: 484))
        view.frame = NSRect(x: 0, y: 28, width: 600, height: 456)
        view.autoresizingMask = [.height]
        content.addSubview(view)
        window.setContentSize(content.frame.size)
        window.contentView = content
        window.delegate = self
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if flag("--demo-blocked") { view.busy = true; view.setWaiting(true); view.status = blockedText }   // test aid
        if flag("--demo-advanced") {   // test aid
            view.own = ("0123456789abcdef", "2.0.7", false)
            view.setAdvanced(true)
        }
        if let shot = arg("--snapshot") { snapshot(content, shot) }   // test aid
    }
    // A half-done install is worse than waiting; but while Cinder only waits for the user's OK,
    // closing is fine: Cinder is installed, it stops waiting and asks again on its next start.
    func canClose() -> Bool {
        if !view.busy { return true }
        if !view.waiting { return false }
        fm.createFile(atPath: waitCancelPath, contents: Data())
        return true
    }
    func windowShouldClose(_ s: NSWindow) -> Bool { canClose() }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ a: NSApplication) -> NSApplication.TerminateReply { canClose() ? .terminateNow : .terminateCancel }
}

func makeMenu() {
    let main = NSMenu(), item = NSMenuItem()
    main.addItem(item)
    let m = NSMenu()
    m.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    item.submenu = m
    NSApp.mainMenu = main
}

// MARK: - launcher helpers: progress window, alert

final class ProgressView: FlippedView {
    var text = "", step = "Starting...", pct = -1, tick = 0
    override func draw(_ dirty: NSRect) {
        kBg.setFill()
        bounds.fill()
        drawMark(cx: 36, cy: 34, s: 16)
        drawText(text, NSRect(x: 60, y: 22, width: bounds.width - 80, height: 24), font: .systemFont(ofSize: 15, weight: .semibold),
                 color: kHeader, single: true, center: true)
        let track = NSRect(x: 24, y: 66, width: bounds.width - 48, height: 6)
        roundRect(track, 3, kBox)
        if pct >= 0 {
            roundRect(NSRect(x: track.minX, y: track.minY, width: max(6, track.width * CGFloat(pct) / 100), height: 6), 3, kAccent)
        } else {
            let seg = track.width / 4, pos = CGFloat((tick * 6) % Int(track.width + seg)) - seg
            let l = max(pos, 0), r = min(pos + seg, track.width)
            if r > l { roundRect(NSRect(x: track.minX + l, y: track.minY, width: r - l, height: 6), 3, kAccent) }
        }
        drawText(step, NSRect(x: 24, y: 84, width: bounds.width - 48, height: 20), font: .systemFont(ofSize: 13), color: kMuted, single: true)
    }
}

final class ProgressDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    let view = ProgressView(frame: NSRect(x: 0, y: 0, width: 440, height: 120))
    let pid: pid_t
    init(pid: pid_t, text: String) { self.pid = pid; super.init(); view.text = text }

    func applicationDidFinishLaunching(_ n: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 148), styleMask: [.titled, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = kBg
        window.level = .floating
        let content = FlippedView(frame: NSRect(x: 0, y: 0, width: 440, height: 148))
        view.frame = NSRect(x: 0, y: 28, width: 440, height: 120)
        content.addSubview(view)
        window.contentView = content
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [self] _ in
            view.tick += 1
            if view.tick % 6 == 0 {
                if pid > 0 && kill(pid, 0) != 0 && errno == ESRCH { NSApp.terminate(nil) }
                if let (p, t) = readProgress() { view.pct = p; view.step = t }
            }
            view.needsDisplay = true
        }
    }
}

func arg(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}
func flag(_ name: String) -> Bool { CommandLine.arguments.contains(name) }

func runAlert() -> Int32 {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.appearance = NSAppearance(named: .darkAqua)
    app.activate(ignoringOtherApps: true)
    let a = NSAlert()
    a.messageText = "Cinder"
    a.informativeText = arg("--text") ?? ""
    a.alertStyle = flag("--error") ? .warning : .informational
    a.addButton(withTitle: arg("--ok") ?? "OK")
    if let c = arg("--cancel") { a.addButton(withTitle: c) }
    a.window.level = .floating
    return a.runModal() == .alertFirstButtonReturn ? 0 : 1
}

/// --wait-access: the launcher's "macOS needs your OK" window. Open Settings opens --url (and selects
/// --reveal in Finder) and keeps the window; Cancel or closing exits 1. The launcher checks access
/// itself and ends this window (SIGTERM) once Cinder may read Discord's folder.
final class WaitDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    let spinner = NSProgressIndicator()
    let note = NSTextField(labelWithString: "")

    func applicationDidFinishLaunching(_ n: Notification) {
        let w: CGFloat = 460, text = arg("--text") ?? ""
        let body = NSTextField(wrappingLabelWithString: text)
        body.font = .systemFont(ofSize: 13)
        body.textColor = kText
        body.preferredMaxLayoutWidth = w - 48
        let th = ceil(body.fittingSize.height)
        let h = 66 + th + 70
        let content = BgView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        let title = NSTextField(labelWithString: "Cinder")
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        title.textColor = kHeader
        title.frame = NSRect(x: 56, y: 28, width: w - 80, height: 22)
        let mark = MarkView(frame: NSRect(x: 20, y: 22, width: 32, height: 32))
        body.frame = NSRect(x: 24, y: 66, width: w - 48, height: th)
        let ok = NSButton(title: arg("--ok") ?? "Open Settings", target: self, action: #selector(openSettings))
        ok.keyEquivalent = "\r"
        ok.bezelColor = kAccent
        ok.sizeToFit()
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancel))
        cancel.keyEquivalent = "\u{1b}"
        cancel.sizeToFit()
        let by = 66 + th + 22
        ok.frame.origin = NSPoint(x: w - 24 - ok.frame.width, y: by)
        cancel.frame.origin = NSPoint(x: ok.frame.minX - 10 - cancel.frame.width, y: by)
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.frame = NSRect(x: 24, y: by + 6, width: 16, height: 16)
        spinner.isHidden = true
        note.font = .systemFont(ofSize: 12)
        note.textColor = kMuted
        note.frame = NSRect(x: 46, y: by + 5, width: cancel.frame.minX - 56, height: 18)
        for v in [mark, title, body, ok, cancel, spinner, note] as [NSView] { content.addSubview(v) }
        window = NSWindow(contentRect: content.frame, styleMask: [.titled, .closable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = kBg
        window.contentView = content
        window.delegate = self
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let shot = arg("--snapshot") { snapshot(content, shot) }
    }
    @objc func openSettings() {
        if let app = arg("--reveal"), exists(app) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: app)]) }
        if let u = arg("--url") { runTool("/usr/bin/open", [u]) }   // last, so Settings is in front
        spinner.isHidden = false
        spinner.startAnimation(nil)
        note.stringValue = "Waiting for your OK..."
    }
    @objc func cancel() { exit(1) }
    func windowWillClose(_ n: Notification) { exit(1) }
}

final class BgView: FlippedView {
    override func draw(_ dirty: NSRect) { kBg.setFill(); bounds.fill() }
}

final class MarkView: FlippedView {
    override func draw(_ dirty: NSRect) { drawMark(cx: bounds.midX, cy: bounds.midY, s: bounds.height / 2) }
}

func renderIcon(_ path: String) -> Int32 {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = ctx
    ctx.cgContext.translateBy(x: 0, y: 1024)   // flipped, as the window drawing
    ctx.cgContext.scaleBy(x: 1, y: -1)
    drawIcon()
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]), (try? png.write(to: URL(fileURLWithPath: path))) != nil else {
        return 1
    }
    return 0
}

// MARK: - Cinder Link: the discord:// handler

/// Cinder.app/Contents/Helpers/Cinder Link.app runs this binary. LaunchServices hands it discord://
/// URLs; it passes them to Cinder.app (which gives them to the running Discord or starts one) and quits.
final class LinkDelegate: NSObject, NSApplicationDelegate {
    var urls: [String] = []
    func application(_ application: NSApplication, open urls: [URL]) {
        self.urls += urls.map { $0.absoluteString }.filter { $0.lowercased().hasPrefix("discord://") }
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        // Links arrive right after launch (or with it); give them a moment, then hand over once.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            let cinder = ((Bundle.main.bundlePath as NSString).deletingLastPathComponent as NSString)
                .deletingLastPathComponent as NSString
            let app = cinder.deletingLastPathComponent   // .../Cinder.app/Contents/Helpers/X.app -> Cinder.app
            var args = ["-n", app]
            if !self.urls.isEmpty { args += ["--args"] + self.urls }
            runTool("/usr/bin/open", args)
            NSApp.terminate(nil)
        }
    }
}

// MARK: - command line (tests, build)

func runCLI() -> Int32 {
    let rep = Reporter(status: { print($0); fflush(stdout) }, percent: { _ in })
    func finish(_ r: String) -> Int32 {
        print(r.hasPrefix("!") || r.hasPrefix("+") ? String(r.dropFirst()) : r)
        return r.hasPrefix("!") ? 1 : 0
    }
    if flag("--status") {
        print("discord phoenix: \(findPhoenix() ?? "not found")")
        print("installed cinder: \(exists(installedApp) ? (bundleVersion(installedApp) ?? "unknown") : "not installed")")
        print("this installer: \(payloadApp().flatMap(bundleVersion) ?? "no payload")")
        print("in dock: \(inDock())")
        print("cinder discord pids: \(cinderDiscordPids())")
        print("open cinder when discord opens: \(takeoverEnabled())")
        print("own patch map: \(ownMap().map { "\($0.sha256) for Discord \($0.version)" } ?? "none")")
        if exists(cinderExe) && takeoverEnabled() { print(runTool(cinderExe, ["--takeover", "status"]).1, terminator: "") }
        return 0
    }
    if flag("--launch") {
        if !exists(installedApp) { return finish("!Cinder is not installed.") }
        return launchCinder() ? 0 : finish("!Could not start Cinder.")
    }
    let install = flag("--install"), normal = flag("--normal-map")
    if install && findPhoenix() == nil { return finish("!Discord's new app is not set up for this Mac user (open Discord once).") }
    if !cinderDiscordPids().isEmpty {
        if !flag("--yes") { return finish("!Discord is running with Cinder; quit it first or pass --yes.") }
        if !quitCinderDiscord() { return finish("!Discord with Cinder could not be closed.") }
    }
    if normal { return finish(doNormalMap(direct: flag("--direct"), rep)) }
    var map: ChosenMap? = nil
    if install && flag("--map-file") {
        var why = "--map-file needs a file."
        map = arg("--map-file").flatMap { takeMapFile(URL(fileURLWithPath: $0), &why) }
        if map == nil { return finish("!" + why + " Nothing was changed.") }
    }
    let takeover: Bool? = flag("--takeover") ? true : flag("--no-takeover") ? false : nil
    return finish(install ? doInstall(dock: flag("--dock"), takeover: takeover, map: map, direct: flag("--direct"), rep)
                          : doUninstall(purge: flag("--purge"), rep))
}

// MARK: - main

setvbuf(stdout, nil, _IOLBF, 0)
if Bundle.main.bundleIdentifier == "dev.inimi.cinder.link" {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let d = LinkDelegate()
    app.delegate = d
    app.run()
} else if let out = arg("--render-icon") {
    exit(renderIcon(out))
} else if flag("--install") || flag("--uninstall") || flag("--launch") || flag("--status") || flag("--normal-map") {
    exit(runCLI())
} else if flag("--alert") {
    exit(runAlert())
} else if flag("--wait-access") {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let d = WaitDelegate()
    app.delegate = d
    app.run()
} else if flag("--progress") {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let d = ProgressDelegate(pid: pid_t(arg("--pid") ?? "") ?? 0, text: arg("--text") ?? "Preparing Discord for Cinder")
    app.delegate = d
    app.run()
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let d = InstallerDelegate()
    app.delegate = d
    app.run()
}
