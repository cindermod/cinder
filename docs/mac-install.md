# Cinder on macOS: installer and launcher

## For users

1. Install Discord from discord.com and open it once, so it can set up its new desktop app
   ("Phoenix") for your Mac user. Quit it again.
2. Open `CinderInstaller.dmg` and run **Cinder Installer**. It is not notarized: if macOS says it
   cannot be opened, open System Settings > Privacy & Security and click "Open Anyway" (or
   right-click the app > Open).
3. Click **Install**. Cinder goes to `~/Applications/Cinder.app` (your user only, no admin
   password). Tick "Add to the Dock" first if you want it there. The installer then prepares
   Discord for Cinder once (about half a minute), with progress.
4. Start **Cinder** (Applications folder, Spotlight or the Dock). It starts Discord with Cinder.

If the installer or Cinder says macOS blocked access to Discord's files, see
[macOS privacy permission](#macos-privacy-permission) below.

The first time, you may have to log in to Discord inside Cinder: the patched copy keeps its own
login and data (`~/Library/Application Support/libdiscord`), separate from stock Discord's.
Stock Discord keeps working as before. Running stock and Cinder at the same time should work
(separate data folders and locks) but has not been tested yet.

**Repair / Update** reinstalls Cinder.app and rebuilds the patched copy. **Uninstall** removes
Cinder.app, its Dock entry and the patched copies. Settings, plugins and themes
(`~/Library/Application Support/Cinder`) stay unless "Uninstall: also delete my settings" is
ticked. The official Discord app is never changed.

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
     entitlements (team id, keychain groups) cannot be kept without Discord's certificate;
   - `vp-symbols.json` from `patcher/mac_symbols.py` (merged with `patcher/mac_ui_symbols.py`
     when present), about 15 s;
   - `libcinder.dylib` and `vp-symbols.json` go beside the copy, outside its sealed bundle:
     `builds/phoenix-<ver>/{Discord.app, libcinder.dylib, vp-symbols.json, build.json}`.
   The newest 2 builds are kept.
4. Starts the copy with LaunchServices, so the Dock icon and notifications work:
   `open -n --env DYLD_INSERT_LIBRARIES=<build>/libcinder.dylib <build>/Discord.app --args -ApplePersistenceIgnoreState YES`.
   It first clears `~/Library/Saved Application State/com.hnc.Discord.savedState`, unless a
   patched copy is already running. Then it exits.

If the map lacks what the runtime needs to run safely (`crash_reports_gate_branch`, which turns
Phoenix's crash reporter off, and the gateway parsers), the copy is not started. A dialog
offers to start stock Discord instead. Details are in `~/Library/Application Support/Cinder/launcher.log`.

The launcher's dialogs and its progress window come from `CinderUI`, which is the installer
binary shipped inside Cinder.app.

## macOS privacy permission

On macOS 27 (seen on the test Mac), Discord's folder `~/Library/Application Support/discord` is
protected by the "app data" privacy control (`kTCCServiceSystemPolicyAppDataDetailed`; the
folder carries a `com.apple.macl` attribute naming Discord). Any other app started from Finder,
the Dock or `open` gets "Operation not permitted" when it lists or reads files in there
(`stat` still works). tccd logged "does not allow prompting; recording denied", so macOS did
not ask; it refused. Programs started from an ssh session are not affected, which is why
command-line tests pass without it.

Cinder has to read that folder to copy Phoenix, so it handles this instead of failing
silently:

- The launcher turns the error into a clear message ("blocked", in `build-result.txt` and
  `launcher.log`) with a button that opens System Settings > Privacy & Security > Full Disk
  Access. Turning Cinder on there should let it read the folder (not verified yet, see below). It never says "Discord is not
  installed" in this case.
- The installer runs the first build through LaunchServices (`open -W -n Cinder.app --args
  --build-only`), so the permission is attributed to Cinder.app, not to the
  installer (whether macOS then prompts is not verified yet). When the build is blocked it shows the same advice.

Not verified yet: whether a normal, logged-in (foreground) user gets a prompt or sees Cinder
listed in Full Disk Access, and whether Full Disk Access is the narrowest switch that works.
The test user was a background session, where macOS never prompts. Cinder is ad-hoc signed, so
its identity changes with each new Cinder build; the permission may have to be granted again
after updating Cinder. A Developer ID signature would fix that.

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
  updates when stock Discord runs; Cinder picks the new build up on its next start. Windows
  works the same way (its sign-in watcher only patches sooner, it does not download).

## Building

On the Mac, from the repo:

    export PATH=$HOME/.local/node/bin:$PATH
    bash runtime/platform/mac/build.sh                              # runtime/out/mac/libcinder.dylib
    PYTHON=~/cinder-test/venv/bin/python bash installer/mac/build.sh  # needs numpy, capstone, pyinstaller

Output in `installer/out/mac/`: `CinderInstaller.dmg`, `CinderInstaller.zip` (both hold
`Cinder Installer.app`), and `Cinder.app`, `CinderUI` and the icon. Everything is ad-hoc
signed. `launcher/tests/test_cinder_mac.py` covers the launcher's decisions and runs anywhere.

### Testing without clicking

`Cinder Installer.app/Contents/MacOS/CinderInstaller` has a command line for tests:

    --status                         what is installed, Dock entry, running patched pids
    --install [--yes] [--dock] [--direct]
                                     Install / Repair (--yes: quit a running Cinder Discord unasked;
                                     --direct: run the build as a child process instead of
                                     through LaunchServices, for ssh sessions)
    --uninstall [--yes] [--purge]    Uninstall (--purge: also settings)
    --launch                         Start Cinder

Variables named `CINDER_*` in the environment pass through `--launch` and the launcher to
Discord (e.g. `CINDER_REST_GET_ONLY=1` for test accounts). Nothing sets them by default. The
launcher can also be run directly: `~/Applications/Cinder.app/Contents/MacOS/Cinder [--force] [--build-only]`.
