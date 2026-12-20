# Cinder

Client mod runtime for Discord's native desktop client (Phoenix, the Rust/GPUI rewrite).

Cinder is free software under the GNU GPL v3 or later (GPL-3.0-or-later, see [LICENSE](LICENSE)). It is based on [Vencord](https://github.com/Vendicated/Vencord) and ports many of its plugins; third-party code and its licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Where every plugin and part stands: [PROGRESS.md](PROGRESS.md).

## Layout
- `launcher/` – `cinder.py` day-to-day launcher: picks the current Phoenix install, rebuilds the patched copy when it is missing, failed or stale, starts it. `Cinder.cmd` runs it without a console.
- `patcher/` – anchor-based patcher. `update.py` finds the newest installed Phoenix build, copies it to `build/<version>/`, applies patches located by string anchors (not fixed offsets, so they survive updates), adds the runtime loader and writes `vp-symbols.json`. The official install is never modified. How addresses are found and what to do on a new Discord build: `docs/discord-updates.md`.
- `runtime/` – `vpcore.dll` (C++/MSVC + MinHook). Loaded at startup, reads the symbol map, verifies function bytes against the build and installs hooks. Build with `runtime\build.cmd`. The "Cinder" row in Phoenix's User Settings (or Ctrl+Shift+F10) opens the Cinder Settings window (saved to `%LOCALAPPDATA%\Cinder\settings.json`). The Cinder page's Backup & Restore section exports them to a file and imports a Cinder or Vencord settings backup.
  - `core/` – loader and hook setup (`vpcore.cpp`), settings, plugin registry (`plugins.cpp`), probes
  - `ui/` – the Cinder Settings window
  - `plugins/<name>/` – one folder per plugin, like Vencord's `src/plugins/<name>/`: `index.ts(x)` holds the plugin (definition, settings, logic), `native.cpp` its native hooks when it needs any, plus its `test/`. New folders are picked up by `build.cmd` (see `docs/writing-plugins.md`).
- `sandbox/` – Windows Sandbox configs for fully offline test runs.
- `tools/` – reverse-engineering helpers (`xref.py`, `strings.py`, `pe_info.py`), `version.py` and the commit title check.
- `docs/` – binary analysis, detection notes, design.

## Not in git
Discord binaries, patched builds, string dumps, sandbox outputs and reference repos (`_ref/`, `analysis/`, `build/`, `sandbox-out*/`).

## Install
One line, no checkout needed (the first release on https://cinder.inimi.dev/dl is not out yet):
```
curl -fsSL https://cinder.inimi.dev/dl/install.sh | sh                    # Linux (x86-64), macOS (Apple silicon)
irm https://cinder.inimi.dev/dl/install.ps1 | iex                         # Windows (x64), PowerShell 5.1 or 7
```
They show what they found (system, Phoenix install and version, Cinder), ask how Cinder should sit next
to Discord (**Replace Discord**, the default: opening Discord opens Cinder; or **Install alongside**),
download the release and check every file's SHA-256, and install it the way Cinder installs on that
system. With no Phoenix installed they offer Discord's own build (the tested one, or the latest per
channel) from Discord's servers. Options: `--update`, `--repair`, `--uninstall` (with `--purge` to
remove settings too, `--keep-phoenix` to keep a Phoenix it downloaded), `--check-update`,
`--mode replace|alongside`, `--phoenix PATH`, `--channel stable|ptb|canary`, `--dir DIR` (where a
downloaded Phoenix goes), `--yes`, `--verbose`, `--dry-run` (`-Update`, `-Mode Alongside`, ... on
Windows; pass them with `curl ... | sh -s -- --mode alongside` or `& ([scriptblock]::Create((irm .../install.ps1))) -Mode Alongside`).
Details, the release manifest and how to publish one: [docs/install.md](docs/install.md).

## Quick start
One-time setup (needs Python 3.9+ with the scanner's packages, `pip install -r patcher/requirements-scan.txt`, and MSVC for the runtime):
```
git submodule update --init
runtime\build.cmd
python launcher\cinder.py --install-shortcut
```
Then start **Cinder** from the Start Menu (or run `launcher\Cinder.cmd`). Each start:
1. finds the current official Phoenix (`%LOCALAPPDATA%\Discord\phoenix-<ver>`, as recorded in `install-state\phoenix.toml`; never modified),
2. rebuilds `%LOCALAPPDATA%\Cinder\builds\phoenix-<ver>` if it is missing, failed or stale (official `Discord.exe`, `vpcore.dll`, the patcher or the app-access setting changed; `build.json` records the hashes) and keeps only the newest 2 builds,
3. starts the patched `Discord.exe` and exits.

If patching fails (e.g. a locator no longer matches a new Discord build) the modded client is not started; a message box offers stock Phoenix instead. Log: `%LOCALAPPDATA%\Cinder\launcher.log`.

Launcher options: `--force` (rebuild), `--build-only` (no start, no dialogs), `--out DIR`, `--runtime DLL`, `--keep N`, `-- <args for Discord>`.
`--app-access` is TEMPORARY and for test accounts only; it is never on by default and the shortcut never sets it. A build made with it is rebuilt without it on the next normal start.

Developer flow (builds into the repo's `build/`):
```
python patcher\update.py [--force] [--out DIR] [--version 2.0.x] [--runtime DLL]
python -m pytest launcher\tests      (or: python launcher\tests\test_launcher.py)
```

## Linux (early)
Cinder runs on the Linux Phoenix build too (x86-64), loaded with `LD_PRELOAD` instead of a patched binary; the Phoenix install is never modified. It expects a Phoenix build from Vendicated's DiscordPhoenixPatcher (https://discord-phoenix-patcher.vendicated.workers.dev/), which already opens the access gate; Cinder does not patch it on Linux. `install-linux.sh` only uses a Phoenix install you already have; the one-line installer above can also download Discord's own build (which keeps the gate as Discord has it). Phoenix builds expire after a few weeks ("This build has expired" in `~/.local/state/discord-phoenix/logs/discord-desktop.log`; `cinder --status` and `--doctor` point it out): get a new one from the patcher and unpack it over the old folder; the next start rescans it.

Install (needs gcc/g++, node/npm 18+, Python 3.9+, Rust 1.85+ with cargo, and git; the script says what is missing and how to install it on apt, pacman, dnf and zypper systems):
```
git clone --recursive https://github.com/InimicalPart/cinder && cd cinder
./install-linux.sh [--phoenix ~/Applications/discord-phoenix]
```
It builds the runtime and the scanner (`scanner/`, Rust) and runs `python3 patcher/linux.py --install`, which:
- copies `libcinder.so`, the scanner (`cinder-scan`) and the patcher into `~/.local/share/cinder/app`, so the install keeps working if the checkout moves or is deleted (`--dev` loads `runtime/out/libcinder.so` from the checkout instead, for development),
- writes the `~/.local/bin/cinder` launcher (`--bindir` for elsewhere) and the Discord menu entry and `discord://` handler under Phoenix's desktop id (`com.discord.libdiscord`; `--desktop-id ID` for another, `--desktop-id none` to leave the menu alone); entries it replaces are kept and put back on uninstall,
- finds Phoenix: `--phoenix`, `$CINDER_PHOENIX`, or a search of `~/Applications`, `~/.local/share`, `~/.local/opt`, `~/opt`, `~/Downloads`, `/opt` and `~` for a folder with `discord-packaging.json` (a folder or any executable in it is accepted). If Phoenix later moves, the launcher finds it again.

Building and testing the runtime (incremental builds, `CINDER_SANITIZE=address` builds, the tests): [docs/building.md](docs/building.md).

The launcher:
```
cinder [ARGS...]      start Discord with Cinder (ARGS, e.g. a discord:// link, go to Discord)
cinder --status       version, paths, Discord build, what the last scan found
cinder --doctor       helper programs Cinder uses (notify-send, wl-copy/xclip, zenity/kdialog, xdg-open, libcurl) and how to install missing ones
cinder --rescan       scan Discord again (normally automatic)
cinder --update       update Cinder: a release install reruns the one-line installer with --update; a checkout install git-pulls the checkout and reinstalls
cinder --update-now   a release install: download the newest Cinder now; it goes in the next time Discord starts
cinder --updates M    a release install: auto (new releases go in by themselves), notify (said once; the default) or off
cinder --uninstall    remove Cinder, keep settings, themes and user plugins (--purge removes those too)
cinder --retry        forget crashes at start and failed scans, then start Discord with Cinder
```
It starts Phoenix straight away while Phoenix and the runtime are unchanged; after either changes it rescans the binary first (about 5 seconds once per Discord build, with a notification; cached by hash in `~/.local/share/cinder/symbols-cache.json`). If the scan fails (or takes over 2 minutes), Discord starts without Cinder and `cinder --status` says why (`launcher.log`); a scan that fails in itself twice in a row for the same Discord build is remembered, so later starts go without Cinder at once. Discord runs as the launcher's child: if it crashes within 90 seconds of starting with Cinder twice in a row, it starts without Cinder (one notification a day) until Discord or Cinder updates, or `cinder --retry`. A release install checks for a new Cinder in the background every 6 hours; a downloaded one goes in before Discord starts, with the old one kept and put back if it fails (docs/updater.md, Linux). Only the main process loads Cinder (`CINDER_TARGET`); helpers stay unmodded. Phoenix points the `discord://` handler back at itself on start; Cinder restores it while it runs. Data and `vpcore.log` go to `$CINDER_DATA_DIR` (default `~/.local/share/cinder`); `CINDER_DIAG=1` logs how often the gateway hooks fire and what they cost.

Working: the runtime, JS plugins, the gateway (incoming events and rewrites, via `from_utf8`'s GOT slot), REST and outgoing gateway hooks (RestAPI, HTTP hooks, gateway-send rewrites), the open channel read from the chat pane, plugin chat-bar buttons, the Cinder settings pages inside Discord's settings (Cinder, Plugins, Themes, plugin settings modals) and themes. Not yet on Linux (`vpcore.log` lists each as off, and `cinder --status` lists them): instant event delivery, message decorations and other rendering hooks, context-menu items, composer hooks (slash commands), toasts. Win32 calls go through `runtime/platform/linux/` (a small `windows.h` shim, a MinHook-compatible hooker and desktop helpers: `notify-send`, `xdg-open`, `zenity`/`kdialog`, `wl-copy`/`xclip`).
