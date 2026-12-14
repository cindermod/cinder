# Vencord Phoenix: in-process design (draft)

Phoenix is a static Rust + GPUI binary: no JS, no webpack, no exports, no symbols. Vencord's model (regex-patch JS modules) cannot carry over. What does carry over is the *idea*: find code by stable anchors, patch/hook it, expose a plugin API on top.

## Pieces

1. **Patcher (exists)**: `patcher/phxpatch.py` + `patcher/update.py`.
   - Copies the newest official `phoenix-*` folder to `build/`, applies anchor-based patches, writes `build.json`.
   - New job: emit `vp-symbols.json` = every function/global the runtime needs, resolved by the same anchors (string literal refs + instruction shape). The DLL never scans at runtime; if an anchor fails, the build fails before launch.
   - New job: add our DLL to Discord.exe's import table (new section + import descriptor). Static, survives the update pipeline, no launcher or injector needed.

2. **Runtime DLL** (Rust, same toolchain family as Phoenix):
   - Loaded via the import table before `main`. Reads `vp-symbols.json`, installs inline hooks (retour / MinHook-style trampolines).
   - Name must avoid the crash reporter's signature globs: nothing containing "phoenix", not a system DLL name (dll-proxy heuristic), not in the known-mod list.
   - Hosts the plugin runtime.

3. **Plugin runtime**: embedded JS engine (QuickJS or boa) so plugins are written like Vencord plugins, with a small, explicit API instead of webpack internals:
   - `onGatewayEvent(name, payload)`: read/modify incoming dispatches (hook the gateway JSON decode). Enables MessageLogger-style plugins.
   - `dispatchAction(json)`: Phoenix already has ~250 JSON-buildable actions (`nav::*`, `voice::*`, ...).
   - `settings`: Phoenix settings keys (e.g. `desktop.appearance.custom_theme`) for theming without touching the renderer.
   - `experiments`: local overrides of client experiment evaluation (DiscordPhoenixPatcher already does this for phoenix-app-access).
   - Later: GPUI render hooks for real UI injection (hardest part; needs per-component anchors).

## Rules
- Nothing that changes what is *sent* to Discord's API in a way an official client would not send. Read-side hooks first.
- Crash reports stay off (patch) so the injected-module scan never leaves the machine.
- Every new build: re-check `has_client_mods` is still hardcoded false in the SuperProperties ctor, and re-read the crash reporter's signature list.
- First runs of anything new: offline Windows Sandbox (`sandbox/phoenix-offline.wsb`).

## Open questions
- Which first plugin to target (drives which hooks get built first).
- Experiments panel gate in 2.0.101321 (upstream locator fails).
- GPUI component anchors for UI injection.
