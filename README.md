# Cinder

Client mod runtime for Discord's native desktop client (Phoenix, the Rust/GPUI rewrite).

Private, work in progress.

## Layout
- `launcher/` – `cinder.py` day-to-day launcher: picks the current Phoenix install, rebuilds the patched copy when it is missing, failed or stale, starts it. `Cinder.cmd` runs it without a console.
- `patcher/` – anchor-based patcher. `update.py` finds the newest installed Phoenix build, copies it to `build/<version>/`, applies patches located by string anchors (not fixed offsets, so they survive updates), adds the runtime loader and writes `vp-symbols.json`. The official install is never modified. How addresses are found and what to do on a new Discord build: `docs/discord-updates.md`.
- `runtime/` – `vpcore.dll` (C++/MSVC + MinHook). Loaded at startup, reads the symbol map, verifies function bytes against the build and installs hooks. Build with `runtime\build.cmd`. The "Cinder" row in Phoenix's User Settings (or Ctrl+Shift+F10) opens the Cinder Settings window (saved to `%LOCALAPPDATA%\Cinder\settings.json`). The Cinder page's Backup & Restore section exports them to a file and imports a Cinder or Vencord settings backup.
  - `core/` – loader and hook setup (`vpcore.cpp`), settings, plugin registry (`plugins.cpp`), probes
  - `ui/` – the Cinder Settings window
  - `plugins/<name>/` – one folder per plugin, like Vencord's `src/plugins/<name>/`: `index.ts(x)` holds the plugin (definition, settings, logic), `native.cpp` its native hooks when it needs any, plus its `test/`. New folders are picked up by `build.cmd` (see `docs/writing-plugins.md`).
- `sandbox/` – Windows Sandbox configs for fully offline test runs.
- `tools/` – reverse-engineering helpers (`xref.py` + query scripts).
- `docs/` – binary analysis, detection notes, design.

## Not in git
Discord binaries, patched builds, string dumps, sandbox outputs and reference repos (`_ref/`, `analysis/`, `build/`, `sandbox-out*/`).

## Quick start
One-time setup (needs Python 3.9+ with `numpy pefile capstone`, and MSVC for the runtime):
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
