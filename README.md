# Cinder

Client mod runtime for Discord's native desktop client (Phoenix, the Rust/GPUI rewrite).

Private, work in progress.

## Layout
- `patcher/` – anchor-based patcher. `update.py` finds the newest installed Phoenix build, copies it to `build/<version>/`, applies patches located by string anchors (not fixed offsets, so they survive updates), adds the runtime loader and writes `vp-symbols.json`. The official install is never modified.
- `runtime/` – `vpcore.dll` (C++/MSVC + MinHook). Loaded at startup, reads the symbol map, verifies function bytes against the build and installs hooks. Build with `runtime\build.cmd`. Ctrl+Shift+F10 in Phoenix opens the Cinder Settings window (plugins and options from `runtime/plugins.cpp`, saved to `%LOCALAPPDATA%\Cinder\settings.json`).
- `sandbox/` – Windows Sandbox configs for fully offline test runs.
- `tools/` – reverse-engineering helpers (`xref.py` + query scripts).
- `docs/` – binary analysis, detection notes, design.

## Not in git
Discord binaries, patched builds, string dumps, sandbox outputs and reference repos (`_ref/`, `analysis/`, `build/`, `sandbox-out*/`).

## Quick start
```
git submodule update --init
runtime\build.cmd
python patcher\update.py
```
