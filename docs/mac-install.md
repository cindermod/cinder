# Cinder on macOS: installer and launcher

## For users

1. Install Discord from discord.com and open it once, so it can set up its new desktop app
   ("Phoenix") for your Mac user. Quit it again.
2. On Apple silicon, download `CinderInstaller-macos-arm64.zip` from the release. Expand
   the ZIP and open **Cinder Installer**. Keep the installer for repair and removal.
   The app is not notarized, so macOS blocks it the first time. Check that the ZIP came from Cinder's
   release page, then open System Settings > Privacy & Security and click "Open Anyway". On a Mac
   that your school or company manages, ask them first.
   To keep the two apps separate, clear **Open Cinder when Discord opens** before installing.
3. Click **Install**. Cinder goes to `~/Applications/Cinder.app` (your user only, no admin
   password). **Open Cinder when Discord opens** is ticked by default: then Discord's Dock icon,
   Spotlight, Launchpad, discord:// links, notifications and Discord's "open on startup" all
   start Cinder (see [One Discord](#one-discord-open-cinder-when-discord-opens)). Tick "Add to the
   Dock" if you want a Cinder icon and there is no Discord icon to take over. The installer then
   prepares Discord for Cinder once (about half a minute), with progress, and shows Cinder in Finder.
4. If you left **Open Cinder when Discord opens** checked, use your usual Discord icon.
   Hold **Option** while starting Cinder to open regular Discord once. If you cleared the
   checkbox, open **Cinder** for plugins and **Discord** for regular Discord.

If macOS asks for your OK (Discord's folder is protected on macOS 27), click **Open
Settings**, then turn on Discord under Cinder. The install goes on by itself. See
[macOS privacy permission](#macos-privacy-permission) below.

### "Discord wants to use your confidential information"

macOS can show a window that says Discord wants to use your confidential information stored in "Discord sign-in", and ask for
the password of your login keychain (usually the one you log in to your Mac with). It comes from macOS, not from Cinder.
Discord keeps its sign-in in the macOS keychain, and macOS asks before a program that it doesn't know yet may read it.
Cinder's copy of Discord can't carry Discord's own signature, so macOS knows each copy only by its exact content.

- **Always Allow** (with your password): macOS doesn't ask again for this copy.
- **Allow** (with your password): only this once. macOS asks again the next time, and can ask twice in a row.
- **Deny**: Discord can't read its saved sign-in, so you may have to log in again. Nothing is deleted.

**It comes back after a Discord update,** because the updated copy is a new program for macOS. A Cinder update or a repair
doesn't change the copy, so macOS shouldn't ask again. It can, if you moved or renamed your home folder, or after an update of macOS.

Type that password only into this window of macOS. Cinder doesn't see it, and nobody needs it anywhere else: not Cinder's
installer, not a website, and nobody who writes to you. Cinder itself never reads or changes that keychain entry.

### Logging in

The first time, you may have to log in to Discord inside Cinder: the patched copy keeps its own
login and data (`~/Library/Application Support/libdiscord`), separate from stock Discord's.
Stock Discord keeps working as before. Running stock and Cinder at the same time should work
(separate data folders and locks) but has not been tested yet.

**Repair / Update** reinstalls Cinder.app and rebuilds the patched copy. **Uninstall** first gives
Discord back everything "Open Cinder when Discord opens" took over (Dock tile, discord:// links,
login item, the background watcher), then removes Cinder.app, its Dock entry and the patched
copies. Settings, plugins, themes, plugin data and logs (`~/Library/Application Support/Cinder`) stay
unless "Uninstall: also delete all data" is ticked. Then those go, and any other file in that folder still stays. Discord's
own app files are never changed.

## How it works

Discord on a Mac is two parts. `/Applications/Discord.app` (version 0.0.x) is only a small
Electron host. The Phoenix app itself is installed per user, like on Windows:

    ~/Library/Application Support/discord/phoenix-<ver>/Discord.app
    ~/Library/Application Support/discord/install-state/phoenix.toml   (next = "<ver>")

`launcher/cinder_mac.py` (frozen into Cinder.app) does this on every start:

1. Picks the current official Phoenix: the build `install-state` names when its folder is
   complete, else the newest complete `phoenix-<ver>`. A standalone Phoenix `Discord.app`
   (version 2 or later) in `/Applications` or `~/Applications` is used if there is none. The
   official app is only read.
2. Checks `~/Library/Application Support/Cinder/builds/phoenix-<ver>/build.json`. It rebuilds
   when the build is missing or failed, or when any of these changed: the official binary
   (sha256), `libcinder.dylib`, or the map finders (`mac_symbols.py`, `macho.py`,
   `native_anchors.py`, `mac_ui_symbols.py`) and the build recipe.
3. Builds into `phoenix-<ver>.partial`, then renames it:
   - `cp -cR` (an APFS clone: instant, no extra disk space; `ditto` when cloning is not possible);
   - `xattr -dr com.apple.quarantine`;
   - `codesign --force --deep --sign -`. This is an ad-hoc signature with no hardened runtime and
     no entitlements, so dyld honours `DYLD_INSERT_LIBRARIES`. The official build's restricted
     entitlements (team id, keychain groups) cannot be kept without Discord's certificate. macOS knows
     such a program by its hash, so for the same Discord the signed bytes stay the same with every
     Cinder: what changes with Cinder lies beside the app (tests in `launcher/tests/test_cinder_mac.py`);
   - `vp-symbols.json` from a signed patch map when one fits this exact program and Cinder's finders
     ([patch-maps.md](patch-maps.md#installing-from-a-map)); else from a scan with
     `patcher/mac_symbols.py` and `patcher/mac_ui_symbols.py`, about 15 s. `launcher.log` says which;
   - `libcinder.dylib` and `vp-symbols.json` go beside the copy, outside its sealed bundle:
     `builds/phoenix-<ver>/{Discord.app, libcinder.dylib, vp-symbols.json, build.json}`.
   The newest 2 builds are kept.
   - the copy's `Info.plist` gets `LSEnvironment` `DYLD_INSERT_LIBRARIES=<build>/libcinder.dylib`
     (before signing), so every LaunchServices start of the copy loads Cinder, not only the
     launcher's: a Dock icon the user kept for the running copy, a notification click. After the
     rename the copy is registered again (`lsregister -f`) so LaunchServices reads it.
4. Starts the copy with LaunchServices, so the Dock icon and notifications work:
   `open -n --env DYLD_INSERT_LIBRARIES=<build>/libcinder.dylib <build>/Discord.app --args -ApplePersistenceIgnoreState YES [discord://...]`.
   It first clears `~/Library/Saved Application State/com.hnc.Discord.savedState`. If a patched
   copy already runs, it is brought to the front instead (`open -a <that copy> [discord://...]`):
   no second instance, and a link goes to the running Discord. Then it exits.

If the map lacks what the runtime needs to run safely (`crash_reports_gate_branch`, which turns
Phoenix's crash reporter off, and the gateway parsers), the copy is not started. A dialog
offers to start stock Discord instead. Details are in `~/Library/Application Support/Cinder/launcher.log`.

The launcher's dialogs and its progress window come from `CinderUI`, which is the installer
binary shipped inside Cinder.app.

## macOS privacy permission

Apple's app-protection rules (shipped with XProtect, enforced on macOS 27) guard Discord's
folder `~/Library/Application Support/discord`: only apps from Discord's team may read it
unless the user allows another app (`kTCCServiceSystemPolicyAppDataDetailed`). macOS never
shows a prompt for this. tccd logs "does not allow prompting; recording denied", also for a
normal foreground app, and adds the app to System Settings > Privacy & Security > Files &
Folders with its switch off (a switch named after the protected app, Discord). Full Disk
Access covers it too. `stat` still works there; listing and reading do not. Programs started
from an ssh session are not affected.

Cinder needs to read that folder to copy Phoenix, so:

- Only the installed `Cinder.app` reads it, so Cinder is the one app the user allows. The
  installer, often run straight from the DMG, never lists or reads Discord's folder (a `stat`
  of `install-state/phoenix.toml` tells it that Phoenix is set up). It runs the first build
  through LaunchServices (`open -W -n Cinder.app --args --build-only`), so the read is Cinder's.
- When blocked, the launcher writes `blocked` to `build-result.txt` and waits (up to 10 min,
  outside its lock). Every 2 s it checks access with a new child process (`/bin/ls`); a new
  process sees a permission given after the launcher started. Once allowed, it runs itself
  again as a new process and goes on (build, then start Discord).
- The installer shows one short message and an **Open Settings** button. The button opens
  Files & Folders (`x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders`)
  and selects Cinder.app in Finder, so it can be dragged into Full Disk Access if it is not
  listed. The install then finishes by itself. Closing the window while it waits is allowed;
  Cinder stops waiting (`wait-cancel`) and asks again on its next start.
- Started from Finder or the Dock, Cinder shows the same message in its own window
  (`CinderUI --wait-access`) and starts Discord by itself once allowed.

Cinder is ad-hoc signed, so its code requirement changes with every Cinder build, and tccd
then keeps answering from the old build's entry ("Failed to match existing code
requirement"). When Install / Repair puts a different Cinder build in place (other executable
bytes), the installer clears Cinder's own entry (`tccutil reset SystemPolicyAppDataDetailed dev.inimi.cinder`, no
admin needed), so the first read makes a fresh one. The user then turns it on again after
each Cinder update. A stable signing identity (Developer ID, or one self-signed certificate
used for every build) would keep the permission across updates. If Cinder ends while still
blocked and nobody cancelled (System Settings may quit an app after a change), the installer
runs it once more.

Not verified live yet: that the switch (or Full Disk Access) takes effect for the waiting
launcher, the switch's exact label, and that the deep link lands on Files & Folders on
macOS 27.

## One Discord: "Open Cinder when Discord opens"

Without this there can be two Discord windows: Cinder's copy, plus stock Discord
that something else opened. Stock Phoenix keeps its data in `discord/phoenix`, Cinder's copy
in `libdiscord`, so Phoenix's own single-instance check ("a second launch hands its URL to the
running app") never sees the other one.

### What opens "Discord" on a Mac

`/Applications/Discord.app` (version 0.0.x, `com.hnc.Discord`) is a 766 KB Rust launcher
(CoreFoundation only, no Apple Event handling). It reads `discord/launcher_settings.toml`
(`distribution = "phoenix"`) and `install-state/phoenix.toml`, runs
`/usr/bin/open .../discord/phoenix-<ver>/Discord.app` and exits. Every copy of Phoenix also has
the bundle id `com.hnc.Discord` and declares `discord://`. LaunchServices resolves both the bundle
id and the scheme to `/Applications/Discord.app` (checked with
`NSWorkspace.URLForApplicationWithBundleIdentifier` / `URLForApplicationToOpenURL`). So the Dock
tile, Spotlight, Launchpad, Finder, a discord:// link and a notification click while nothing runs
all go: Discord's launcher, then stock Phoenix.

Discord's "Open Discord when your computer starts" is a LaunchAgent that Phoenix writes,
`~/Library/LaunchAgents/com.discord.launcher...plist`, with `RunAtLoad` and
`/usr/bin/open -a <launcher> --args ...`. Phoenix only writes it when it knows its launcher; Cinder's
copy logs "login item: no launcher known for this install".

A notification click while Discord runs goes to the running app with that bundle id, which is
Cinder's copy when Cinder runs. This was not tested with a real click.

### The design

The three options were weighed like this:

- **Patch in place** (project note 2125ec: patch Discord's Phoenix, and re-patch from a
  LaunchAgent after each update). Not chosen.
  - `/Applications/Discord.app` belongs to whoever installed Discord, often an admin; on the test
    Mac it is owned by another user. Its updater (ShipIt) replaces it on host updates, and
    macOS 13+ App Management guards it.
  - Phoenix's folder is the read-only source of every Cinder build. It is guarded by Apple's
    app-protection rules, Discord's updater replaces it, and Phoenix's updater checks what is
    installed (`installer.db`).
  - The Dock, Spotlight and links would still find the same apps, so nothing is gained there.
- **Take over the launch points without touching Discord.** Fast and no flash, but it cannot
  cover Spotlight, Launchpad, Finder or notification clicks.
- **Redirect**: catches everything, but stock Phoenix starts for a moment.

Cinder uses the last two together:

1. **Fast paths, so stock Discord never starts:**
   - **discord:// links** go to **Cinder Link** (`Cinder.app/Contents/Helpers/Cinder Link.app`,
     `dev.inimi.cinder.link`, `LSUIElement`). It is the CinderUI binary again: it takes the URL
     (`application(_:open:)`) and runs `open -n Cinder.app --args <url>`. The launcher passes the
     URL to the running copy, or starts the copy with it.
     `LSSetDefaultHandlerForURLScheme("discord", "dev.inimi.cinder.link")`; the previous handler
     is saved. Cinder.app itself does not declare the scheme. PyInstaller's argv emulation would
     need that, and it registers every start as a foreground app, which would give the watcher
     below a Dock icon.
   - **Dock:** Discord's tile (`/Applications/Discord.app` or `~/Applications/Discord.app`)
     becomes Cinder's, in the same place. Discord's tile and any Cinder tile the user had are
     saved.
   - **Discord's login item:** a `com.discord.launcher*.plist` whose ProgramArguments name
     Discord's launcher gets Cinder.app there instead, keeping the other arguments
     (`--start-minimized`). The original is backed up to `Cinder/takeover/`. The watcher checks
     every minute in case Discord writes it again.
2. **The backstop:** the redirect watcher, a LaunchAgent
   (`~/Library/LaunchAgents/dev.inimi.cinder.redirect.plist`: `Cinder --redirect-watch --app <Cinder.app>`,
   `RunAtLoad`, restarted if it crashes, `LimitLoadToSessionType Aqua`,
   `AssociatedBundleIdentifiers dev.inimi.cinder`).
   - Every 0.25 s it lists processes (libproc through ctypes; no `ps`, no permission needed). It
     sees launchd's `xpcproxy` turn into the app, then looks at each new process once.
   - It acts only on a process of this user whose binary is exactly
     `~/Library/Application Support/discord/phoenix-<ver>/Discord.app/Contents/MacOS/Discord`.
     It never touches Discord's launcher, Cinder's copies or a Phoenix copy anywhere else.
   - It acts only on a process that started less than 20 s ago. It never ends a Discord that was
     already running, for example one opened on purpose without Cinder.
   - It leaves stock Discord alone while `Cinder/stock-allowed` says so. The launcher writes that
     file (for 90 s) whenever it opens stock Discord on purpose: Option held, `--stock`, or
     "Start Discord without Cinder" after a failed build. So a failed build can never loop.
   - Loop guard: at most 3 redirects per 60 s.
   - **Redirect:** `SIGSTOP` at once (no window), read the arguments (`KERN_PROCARGS2`),
     `SIGTERM` plus `SIGCONT`, `SIGKILL` after 2 s, then `open -n Cinder.app --args` with the
     discord:// URLs and `--start-minimized` it was given.
   - In the test below the process was stopped 0.1 to 0.2 s after it started. Phoenix needs
     longer than that before its window appears (its log has the window created at about 4 s,
     cold).
   - The watcher exits (and launchd leaves it stopped) when takeover is off or Cinder.app is
     gone, so it never ends Discord for a Cinder that cannot start.
3. **Cinder's copies carry `LSEnvironment`** (see above). Any LaunchServices start of a copy is
   Cinder, never a plain copy with a separate login.

The launcher, started from any of these, never starts a second copy: if one runs, it is brought to
the front and gets the URL.

| Launch point | What happens |
|---|---|
| Dock | Discord's tile is now Cinder's: Cinder starts directly |
| discord:// link | Cinder Link, then Cinder: the running copy gets the URL, or a new one starts with it |
| Discord's "open on startup" | its LaunchAgent opens Cinder.app (with `--start-minimized` if set) |
| Spotlight, Launchpad, Finder: "Discord" | Discord's launcher starts stock Phoenix; the watcher stops it within about 0.2 s and opens Cinder (about 1 s slower than opening Cinder directly; Discord's icon may show in the Dock for a moment) |
| Notification click, Discord running | goes to the running app with that bundle id: Cinder's copy (untested) |
| Notification click, nothing running | LaunchServices opens `/Applications/Discord.app`, then the watcher opens Cinder. The notification's target (channel) is lost |
| A Dock tile kept for the running copy | `LSEnvironment`: starts with Cinder |
| Option held while starting Cinder, or `Cinder --stock` | stock Discord, on purpose (the watcher lets it run) |

### Permissions

There are no prompts: listing processes, signalling your own processes, a LaunchAgent in
`~/Library/LaunchAgents`, the Dock's preferences and URL handlers are not guarded by TCC. What the
user sees:

- macOS shows a **"Background Items Added"** notice for Cinder's watcher. It is listed under
  System Settings > General > Login Items & Extensions > Allow in the Background, and can be
  switched off there. Then only the fast paths work (`--takeover status` shows
  "loaded: False").
- Possibly a notice for the changed Discord login item. Not seen yet: the test Mac has none.
- Changing the discord:// handler showed no prompt and took effect at once
  (`LSSetDefaultHandlerForURLScheme` returned 0). That was run over ssh; not checked from the
  GUI yet. macOS does ask for some schemes (http, mailto).

Nothing reads Discord's folder for this, so the existing Files & Folders permission is the only one.

### Survives updates

- **Discord updates:** the watcher matches any `phoenix-<ver>`. The Dock tile, links and login
  item point at Cinder.app and Cinder Link, not at a Discord version. Nothing has to be
  re-applied, and nothing of Discord's is patched.
- **Cinder updates (Repair / Update):** the installer stops the watcher before it replaces
  Cinder.app, then runs `--takeover on` again. That starts the new watcher (bootout plus
  bootstrap) and registers the new Cinder Link.

**Limit:** Discord downloads its updates only while stock Phoenix runs (Phoenix's own updater;
Cinder's copies log "Updates are off"). With "Open Cinder when Discord opens" on, stock Phoenix
never runs longer than a moment, so Discord no longer updates by itself. To update, hold Option
while starting Cinder: stock Discord opens and updates. Quit it and start Cinder; it builds the new
version. Without the option, Discord updates whenever you open stock Discord, as before.

### Uninstall

The installer's Uninstall runs `Cinder --takeover off` first (it also works on its own):
- `launchctl bootout` of the watcher, and its plist is deleted;
- discord:// goes back to the saved handler (`com.hnc.Discord` if none was saved), and Cinder
  Link is unregistered;
- Discord's Dock tile goes back where it was, and so does the user's own Cinder tile (the
  uninstall then removes Cinder's tiles). Nothing changes if Discord's tile is already back;
- Discord's login item is restored from the backup, but only if it still points at Cinder (if
  Discord rewrote or removed it, that stays);
- `takeover.json` then only records `"enabled": false`, so Repair / Update keeps it off. The
  installer's Uninstall deletes it, the backups and `stock-allowed`.

A broken or missing `takeover.json` never means "nothing to do". Then what really points at Cinder
counts: each of Discord's login items that opens Cinder goes back from its backup (without one it is
pointed at Discord again, or removed when Discord is not installed), discord:// goes to Discord if it
opens Cinder Link, and Cinder's Dock tile becomes Discord's. A broken file is kept as
`takeover.json.broken` until the uninstall is through. The installer looks at the login items itself
afterwards.

When one of these cannot be put back (a read-only folder, something else or something unreadable in
its place), the uninstall stops there and deletes nothing: Cinder.app, `takeover.json` and the backups
are what a second try needs. The message names each thing and what to do about it. What did work
leaves `takeover.json`, so the second try only does the rest. The same goes when Cinder.app is gone
while the record still has something to give back: install Cinder again, then uninstall.

Unticking the option and clicking Repair / Update does the same and keeps Cinder installed. The
checkbox is ticked unless the user switched the option off before, also when Repair / Update
replaces a Cinder from before the option. On the command line, `--install` without `--takeover` /
`--no-takeover` keeps whatever was chosen and does not switch it on. If
Cinder.app is deleted without uninstalling, the watcher removes its own LaunchAgent the next time it
starts or checks. The Dock tile and link handler then point at a missing app until Discord's tile
is put back (LaunchServices falls back to Discord for links).

Command line: `Cinder --takeover on|off|status [--app PATH]`. The watcher logs to
`~/Library/Application Support/Cinder/redirect.log`.

## Discord updates

- Phoenix updates itself only when it runs from Discord's own folder. The log then says
  "updater: selected ... install: integrated". It installs `phoenix-<new>` next to the old
  folder and points `install-state` at it.
- A copy anywhere else, Cinder's included, logs "updater: selected none ... This is the
  integrated build, which updates only inside an Electron install. Updates are off." So it
  never changes itself or the official install, and Cinder never changes the copy in place.
- Cinder follows Discord. The next start after Discord has installed a new build sees the new
  version or binary hash and builds a new copy, with a progress window. If the new build is not
  supported yet, it offers stock Discord. The old copy stays until it is pruned.
- Limitation: while you only ever open Cinder, nothing downloads Discord updates. Discord
  updates when stock Discord runs (with "Open Cinder when Discord opens" on: start Cinder with
  Option held); Cinder picks the new build up on its next start. On Windows it is the same for
  Discord's own app, but Cinder says so when that stays behind, and it downloads newer builds itself when
  its installer downloaded Discord.

## Building

On the Mac, from the repo:

    export PATH=$HOME/.local/node/bin:$PATH
    bash runtime/platform/mac/build.sh                              # runtime/out/mac/libcinder.dylib
    PYTHON=~/venv/bin/python bash installer/mac/build.sh  # needs numpy, capstone, truststore, pyinstaller

Output in `installer/out/mac/`: `CinderInstaller.dmg`, `CinderInstaller.zip` (both hold
`Cinder Installer.app`), and `Cinder.app` (with `Contents/Helpers/Cinder Link.app`), `CinderUI`
and the icon. Everything is ad-hoc signed. `launcher/tests/test_cinder_mac.py` and
`launcher/tests/test_mac_takeover.py` cover the launcher's and the takeover's decisions and run
anywhere.

### Testing without clicking

`Cinder Installer.app/Contents/MacOS/CinderInstaller` has a command line for tests:

    --status                         what is installed, Dock entry, running patched pids
    --install [--yes] [--dock] [--direct] [--takeover|--no-takeover]
                                     Install / Repair (--yes: quit a running Cinder Discord unasked;
                                     --direct: run the build as a child process instead of
                                     through LaunchServices, for ssh sessions; --takeover /
                                     --no-takeover: "Open Cinder when Discord opens" on / off,
                                     neither: as it was)
    --uninstall [--yes] [--purge]    Uninstall (--purge: also settings, plugins, themes, plugin
                                     data and logs, without asking)
    --launch                         Start Cinder

Variables named `CINDER_*` in the environment pass through `--launch` and the launcher to
Discord (e.g. `CINDER_REST_GET_ONLY=1` for test accounts). Nothing sets them by default. The
launcher can also be run directly: `~/Applications/Cinder.app/Contents/MacOS/Cinder [--force] [--build-only]`.
