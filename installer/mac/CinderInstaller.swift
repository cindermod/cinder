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
//      folder, it says how to allow that; nothing works around the protection.
// Uninstall removes ~/Applications/Cinder.app, the Dock entry and Cinder's Discord copies
// (~/Library/Application Support/Cinder/builds). Settings, plugin data and themes stay unless
// "Also delete my settings" is ticked. The official Discord app is never touched.
//
// The same binary ships inside Cinder.app as CinderUI, the launcher's dialogs:
//   --progress --pid N --text T          progress window until pid N exits (reads progress.txt)
//   --alert --text T --ok L [--cancel L] [--error]   exit 0 if L was picked
// Build and test helpers:
//   --render-icon out.png                the Cinder icon, 1024 px
//   --install [--yes] [--dock] [--direct] | --uninstall [--yes] [--purge] | --launch | --status
//     the window's actions without the window (--yes: quit a running Cinder Discord unasked;
//     --direct: run the first build as this process's child, not through LaunchServices).
import AppKit
import Darwin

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
let fm = FileManager.default

func exists(_ p: String) -> Bool { fm.fileExists(atPath: p) }

func bundleVersion(_ app: String) -> String? {
    guard let d = NSDictionary(contentsOfFile: app + "/Contents/Info.plist") else { return nil }
    return d["CFBundleShortVersionString"] as? String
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

/// Set when macOS privacy protection refused to list Discord's folder (stat still works there).
var phoenixUnreadable = false

/// The Phoenix build Cinder will patch, as "2.0.x", like launcher/cinder_mac.py find_source.
/// macOS may refuse this app (not Cinder) the reads: then "installed" if the folder is there.
func findPhoenix() -> String? {
    var best: [Int]? = nil
    var names = Set<String>()
    var listing: [String] = []
    phoenixUnreadable = false
    do { listing = try fm.contentsOfDirectory(atPath: discordRoot) } catch {
        if exists(discordRoot + "/install-state/phoenix.toml") { phoenixUnreadable = true; return "installed" }
    }
    for name in listing where name.hasPrefix("phoenix-") {
        let v = String(name.dropFirst(8))
        guard let pv = parseVersion(v), exists("\(discordRoot)/\(name)/Discord.app/Contents/MacOS/Discord") else { continue }
        names.insert(v)
        if best == nil || pv.lexicographicallyPrecedes(best!) == false { best = pv }
    }
    if let state = try? String(contentsOfFile: discordRoot + "/install-state/phoenix.toml", encoding: .utf8),
       let r = state.range(of: #"(?m)^\s*next\s*=\s*"([^"]+)""#, options: .regularExpression) {
        let line = String(state[r])
        if let q1 = line.firstIndex(of: "\""), let q2 = line.lastIndex(of: "\""), q1 < q2 {
            let v = String(line[line.index(after: q1)..<q2]).replacingOccurrences(of: "phoenix-", with: "")
            if names.contains(v) { return v }
        }
    }
    if let b = best { return b.map(String.init).joined(separator: ".") }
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

// MARK: - work (runs on a worker thread)

struct Reporter {
    var status: (String) -> Void
    var percent: (Int) -> Void
}

let resultPath = cinderHome + "/build-result.txt"   // "<ok|failed|blocked|nodiscord>\t<text>", from the launcher
let privacyURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
let blockedText = "macOS does not let Cinder read Discord's files yet. Open System Settings > Privacy & Security, "
    + "allow Cinder to access data from other apps (Full Disk Access for Cinder works too), then click Repair / Update. "
    + "Discord itself stays unchanged: Cinder only reads it to make its own copy."

func readResult() -> (String, String)? {
    guard let s = try? String(contentsOfFile: resultPath, encoding: .utf8), let tab = s.firstIndex(of: "\t") else { return nil }
    return (String(s[..<tab]), String(s[s.index(after: tab)...]))
}

func readProgress() -> (Int, String)? {
    guard let s = try? String(contentsOfFile: progressPath, encoding: .utf8), let tab = s.firstIndex(of: "\t"),
          let pct = Int(s[..<tab]) else { return nil }
    return (max(0, min(100, pct)), String(s[s.index(after: tab)...]))
}

/// Result text: prefix "!" marks an error, "+" a success.
func doInstall(dock: Bool, direct: Bool = false, _ r: Reporter) -> String {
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
    runTool("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
            ["-f", installedApp])
    if dock { r.status("Adding Cinder to the Dock..."); addToDock() }

    r.status("Preparing Discord (first start): starting...")
    try? fm.removeItem(atPath: progressPath)
    try? fm.removeItem(atPath: resultPath)
    // The build reads Discord's folder, which macOS may guard ("data from other apps"). Started
    // through LaunchServices it runs as Cinder, so the permission the user gives is Cinder's, the
    // one every start needs. --direct (scripts) runs it as this process's child instead.
    let p = Process()
    if direct {
        p.executableURL = URL(fileURLWithPath: installedApp + "/Contents/MacOS/Cinder")
        p.arguments = ["--build-only"]
    } else {
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-W", "-n"] + cinderEnvArgs() + [installedApp, "--args", "--build-only"]
    }
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch {
        return "+Cinder is installed. Start it from your Applications folder (it prepares Discord on its first start)."
    }
    // Show each step of the build as the launcher reports it, so the window never looks stuck.
    var last: (Int, String)? = nil
    let start = Date()
    while p.isRunning && Date().timeIntervalSince(start) < 15 * 60 {
        usleep(300_000)
        if let (pct, t) = readProgress(), last == nil || last! != (pct, t) {
            last = (pct, t)
            r.percent(pct)
            r.status("Preparing Discord (first start): \(t) (\(pct)%)")
        }
    }
    if p.isRunning { p.terminate() }
    p.waitUntilExit()
    r.percent(-1)
    switch readResult() {
    case ("ok", _)?: break
    case ("blocked", _)?: return "!Cinder is installed, but " + blockedText.prefix(1).lowercased() + blockedText.dropFirst()
    case ("nodiscord", _)?:
        return "!Cinder is installed, but Discord's new app is not set up for this Mac user yet. Open Discord once, then click Repair / Update."
    case let (_, why)?:
        return "!Cinder is installed, but preparing this Discord version failed: \(why) Details: \(cinderHome)/launcher.log"
    case nil:
        return "!Cinder is installed, but preparing Discord did not finish. Details: \(cinderHome)/launcher.log"
    }
    return "+Cinder is installed. Start \"Cinder\" from your Applications folder" + (dock ? " or the Dock." : ".")
}

func doUninstall(purge: Bool, _ r: Reporter) -> String {
    r.status("Removing Cinder...")
    removeFromDock()
    var failed: [String] = []
    for p in [installedApp, buildsDir, progressPath, cinderHome + "/install.tmp", cinderHome + "/install.old"]
        where exists(p) {
        do { try fm.removeItem(atPath: p) } catch { failed.append(p) }
    }
    if purge && exists(cinderHome) {
        // Settings, plugin data, themes and logs: everything under Cinder.
        do { try fm.removeItem(atPath: cinderHome) } catch { failed.append(cinderHome) }
    }
    if !failed.isEmpty { return "!Some files could not be removed: " + failed.joined(separator: ", ") }
    return "+Cinder is uninstalled. Discord itself was not changed."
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

// MARK: - installer window

enum Btn: Int, CaseIterable { case install, uninstall, launch, dock, purge }

final class InstallerView: FlippedView {
    var rects: [Btn: NSRect] = [:]
    var hot: Btn? = nil, down: Btn? = nil
    var busy = false, dock = false, purge = false
    var status = "", statusError = false, statusOK = false
    var pct = -1, tick = 0
    var phoenix: String? = nil, installed: String? = nil, version = "dev"
    var timer: Timer? = nil

    override init(frame: NSRect) {
        super.init(frame: frame)
        refresh()
        dock = !inDock() && installed == nil
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow,
                                                               .inVisibleRect, .cursorUpdate], owner: self))
    }
    required init?(coder: NSCoder) { fatalError() }

    func refresh() {
        phoenix = findPhoenix()
        installed = exists(installedApp + "/Contents/MacOS/Cinder") ? (bundleVersion(installedApp) ?? "unknown") : nil
        version = payloadApp().flatMap(bundleVersion) ?? "dev"
    }

    func enabled(_ b: Btn) -> Bool {
        if busy { return false }
        switch b {
        case .uninstall, .launch, .purge: return installed != nil
        case .install: return payloadApp() != nil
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
        row("Installed Cinder", installed ?? "not installed", kText)
        row("This installer", version, kText)
        y = card.maxY + 20

        let bw = (w - 2 * m - 24) / 3, bh: CGFloat = 38
        rects[.install] = NSRect(x: m, y: y, width: bw, height: bh)
        rects[.uninstall] = NSRect(x: m + bw + 12, y: y, width: bw, height: bh)
        rects[.launch] = NSRect(x: m + 2 * bw + 24, y: y, width: w - m - (m + 2 * bw + 24), height: bh)
        button(.install, installed == nil ? "Install" : "Repair / Update", kAccent, kAccentHot)
        button(.uninstall, "Uninstall", kDanger, kDangerHot)
        button(.launch, "Start Cinder", kButton, kButtonHot)
        y += bh + 14
        rects[.dock] = NSRect(x: m, y: y, width: 250, height: 26)
        check(.dock, dock, "Add to the Dock")
        rects[.purge] = NSRect(x: m + 260, y: y, width: w - m - (m + 260), height: 26)
        check(.purge, purge, "Uninstall: also delete my settings")
        y += 42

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
                ? "Click Uninstall to remove Cinder. Discord itself is never changed."
                : "Cinder installs for your Mac user only. The official Discord app is never changed."
        }
        let sc = statusError ? kDangerHot : statusOK ? kOk : (status.isEmpty ? kMuted : kText)
        drawText(st, NSRect(x: m, y: y, width: w - 2 * m, height: bounds.height - y - 12), font: .systemFont(ofSize: 13), color: sc)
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
        case .install: start(install: true)
        case .uninstall: start(install: false)
        case .launch:
            if !launchCinder() { setStatus("!Could not start Cinder.") } else { NSApp.terminate(nil) }
        case .dock: dock.toggle()
        case .purge: purge.toggle()
        }
        needsDisplay = true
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

    func start(install: Bool) {
        if busy { return }
        if install && phoenix == nil {
            setStatus(stockHostInstalled()
                ? "!Discord has not set up its new app for this Mac user yet. Open Discord once, then run this again."
                : "!Discord is not installed for this Mac user. Install it from discord.com, open it once, then run this again.")
            return
        }
        if !install && !confirm(purge ? "Uninstall Cinder and delete its settings and plugin data?"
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
        let dockOn = dock, purgeOn = purge
        let rep = Reporter(status: { s in DispatchQueue.main.async { self.status = s; self.needsDisplay = true } },
                           percent: { p in DispatchQueue.main.async { self.pct = p; self.needsDisplay = true } })
        Thread.detachNewThread {
            let result = install ? doInstall(dock: dockOn, rep) : doUninstall(purge: purgeOn, rep)
            DispatchQueue.main.async {
                self.busy = false
                self.timer?.invalidate()
                self.timer = nil
                self.refresh()
                self.setStatus(result)
                if install && readResult()?.0 == "blocked" && self.confirm(blockedText, ok: "Open Privacy Settings") {
                    runTool("/usr/bin/open", [privacyURL])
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
        view = InstallerView(frame: NSRect(x: 0, y: 0, width: 600, height: 400))
        window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Cinder Installer"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = kBg
        let content = FlippedView(frame: NSRect(x: 0, y: 0, width: 600, height: 428))
        view.frame = NSRect(x: 0, y: 28, width: 600, height: 400)
        content.addSubview(view)
        window.setContentSize(content.frame.size)
        window.contentView = content
        window.delegate = self
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let shot = arg("--snapshot") {   // test aid: draw this window's content to a PNG and quit
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                if let rep = content.bitmapImageRepForCachingDisplay(in: content.bounds) {
                    content.cacheDisplay(in: content.bounds, to: rep)
                    try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: shot))
                }
                NSApp.terminate(nil)
            }
        }
    }
    func windowShouldClose(_ s: NSWindow) -> Bool { !view.busy }   // a half-done install is worse than waiting
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ a: NSApplication) -> NSApplication.TerminateReply { view.busy ? .terminateCancel : .terminateNow }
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
        return 0
    }
    if flag("--launch") {
        if !exists(installedApp) { return finish("!Cinder is not installed.") }
        return launchCinder() ? 0 : finish("!Could not start Cinder.")
    }
    let install = flag("--install")
    if install && findPhoenix() == nil { return finish("!Discord's new app is not set up for this Mac user (open Discord once).") }
    if !cinderDiscordPids().isEmpty {
        if !flag("--yes") { return finish("!Discord is running with Cinder; quit it first or pass --yes.") }
        if !quitCinderDiscord() { return finish("!Discord with Cinder could not be closed.") }
    }
    return finish(install ? doInstall(dock: flag("--dock"), direct: flag("--direct"), rep) : doUninstall(purge: flag("--purge"), rep))
}

// MARK: - main

setvbuf(stdout, nil, _IOLBF, 0)
if let out = arg("--render-icon") {
    exit(renderIcon(out))
} else if flag("--install") || flag("--uninstall") || flag("--launch") || flag("--status") {
    exit(runCLI())
} else if flag("--alert") {
    exit(runAlert())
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
