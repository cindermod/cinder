# Discord Phoenix binary analysis (Windows x64, 2.0.101321 stable) - 2026-12-14

Source: Phoenix 2.0.101321 as Discord's updater installs it.
Tools: `tools/pe_info.py`, `tools/strings.py`.

## Shape
- `Discord.exe` 502 MB, single static Rust binary (rustc 739adecd...), .text 291 MB, .pdata 22 MB (full function table via unwind info), Authenticode-signed, PDB `discord-desktop.pdb` (not shipped), no exports.
- Side files: discord_media.exe + discord_media_core.dll (media engine), DiscordHook(64).dll + helpers (game overlay/capture injection, signed), DiscordSystemHelper.exe, crash handler, krisp models, modules/discord_clips-0 (onnxruntime).
- Imports only system DLLs (d3d11/d3d12/dxgi/dcomp, dwrite, winhttp, crypt32, version.dll, ...). No JS/WASM/Lua engine anywhere.
- WebView2 is used (CoreWebView2*) for payment card entry and Conjure (embedded apps/activities), with a native CDP bridge for those webviews only.

## First-party code map (from embedded panic/log paths; ~5,700 .rs files, NOT source)
Root `ld_desktop_src/misc/incubator/libdiscord/`:
- `crates/`: client, http, api, net, dispatch (+ dispatch_batch), state-core, voice, media, markup, intl, conjure-model, ops-* (conjure, voice, quests, shop, premium, surfaces), crash-reporter, types-foundation.
- `desktop/`: discord-desktop (+ -chat, -voice, -platform, -workspace, -devtools, -conjure, -app-api, -premium, -kit, -apps, -profile, -guild-settings, -user-settings, -safety, -quests, -expressions, -shop, -overlay, -updater, -auth, ...), mana-gpui / mana-gpui-tokens / mana-foundation (design system), leyline, discord-gpui-support, vendor/gpui-pre* (Discord's GPUI fork).
- `media_engine/`, `third_party/discord-markdown`, `discord_common/rust/discord_webp`, design tokens from `discord_common/js/packages/tokens`.
- 259 third-party crates: tokio, hyper/h2, reqwest, quinn (QUIC), tokio-tungstenite (gateway WS), rustls + rustls-platform-verifier + rustls-native-certs (OS trust store), aws-lc-rs/ring, rusqlite (local DB), rusty-leveldb (reads Electron's Local Storage), salsa (incremental computation), taffy (layout), resvg/usvg, harfrust, accesskit, tray-icon, muda, sentry, iced-x86 (disassembler, used by hook/injection code), bipatch (delta updates).

## Built-in surfaces worth knowing
- Built-in DevTools (discord-desktop-devtools): network requests, gateway in/out by op, HTTP by route, DB tables and stored messages, perf, media, analytics events, modals panel. Gate unknown (likely staff/experiment).
- Action system: ~250 actions like `chat::SelectTab`, `voice::StartDmCall`, `nav::SwitchToAccount` with "cannot be built from JSON" errors: actions are named and (mostly) constructible from JSON.
- Test control (`discord-desktop/src/platform/test_control/*`): UI tree reads, press/type, selectors, screenshots, REST routing. Env `DISCORD_DESKTOP_CDP_SOCKET`, `DISCORD_DESKTOP_TEST_SIGN_IN`. Production log string: "test control: ignored, this build reads no debug env knobs".
- Env overrides `LIBDISCORD_API_BASE`, `LIBDISCORD_GATEWAY_URL`, `LIBDISCORD_CDN_HOST`, `LIBDISCORD_WEB_ORIGIN`, ... exist but production ignores them: "...this build ignores developer env knobs (built without libdiscord-dev's `dev` feature)".
- Settings keys `desktop.appearance.theme/custom_theme/gradient_preset/zoom`, `desktop.devtools.fps`, `desktop.phoenix.update_channel`, etc. "electron sync": Phoenix reuses/revokes sessions in sync with the Electron client.
- Data dir names: Linux `discord-phoenix`, macOS `DiscordPhoenix`, Windows `%LOCALAPPDATA%\DiscordPhoenix`.

## Ways in (assessment)
A. Network layer (local proxy + user root CA; rustls-platform-verifier trusts the OS store unless pinned: to test). Read/modify REST + gateway JSON. No binary touching, survives updates. No custom UI.
B. In-process native (launcher injects a DLL; inline hooks found by string-reference signatures, the native analogue of Vencord's find-by-code). Full power (actions, dispatch, tokens/themes, UI), but breaks every build. GPUI UI injection is the hardest part (monomorphized generics).
C. Static binary patch (Vendicated/DiscordPhoenixPatcher style) for toggles: experiments, devtools gate, feature flags. Cheap, re-run per update.
D. Hybrid: C for unlocks + A for logic plugins first, then B incrementally with a Vencord-like plugin API (TS via embedded QuickJS, or Rust/WASM) and a reporter that re-finds signatures per build.

## Next (needs a live run)
Launch the copy: find the Windows data dir, test the proxy + CA path, see what the DevTools gate is, list the experiments.

## First offline run (2026-12-14, Windows Sandbox, networking disabled, no account)
- Patched copy built by `patcher/update.py` (crash-reports-off only). Boots to QR login.
- Log: `crash reports off {"why":"no DSN in this build"}` -> patch confirmed.
- Authenticode break is tolerated by the app, except Krisp: `krisp::host_check` -> "host not verified as signed by Discord, Krisp is not enabled" (WinVerifyTrust 0x80096010). It then falls back to Standard noise suppression; the krisp-host-check patch below covers it.
- Clips module: `RustClips::set_clips_sentry_config(release=discord_clips@687742)` -> separate Sentry setup in modules/discord_clips.
- Logs live in `%LOCALAPPDATA%\DiscordPhoenix\logs\` (libdiscord.log, discord-desktop.log, JSON lines).
- The sandbox needs ~3.5 GB. Files: sandbox/phoenix-offline.wsb, sandbox/run.ps1, output in sandbox-out/.

## Patch set (patcher/phxpatch.py, all anchor-based)
| patch | binary | anchor | effect |
|---|---|---|---|
| crash-reports-off | Discord.exe, modules/.../discord_clips.exe | fn referencing "no DSN in this build" + "debug build" + "local stack (LIBDISCORD_ENV=local)"; both `movabs rax, 0x800000000000000{0,1}` | enable returns -> jmp no-DSN branch |
| krisp-host-check | discord_media_core.dll | lea of "krisp: host not verified as signed by Discord" / "krisp: host is signed by Discord"; the branch before it | je -> jmp (Ok path) |

- discord_clips.exe embeds its own crash-reporter crate. Same patch matched unchanged.
- "Discord Helper (Crash Handler).exe" has no DSN of its own (gets SENTRY_DSN/CRASH_REPORTS via env from parent); it was never spawned in the offline run with crash reports off.
- With krisp-host-check, the log shows `krisp: host is signed by Discord`. Krisp loads when a voice call needs it.
- Experiments: panel ids Experiments=22, Build Overrides=23, Developer Options=24 (title fn 0x83260a5, table 0x14d85ee8, 32 panels). Upstream visibility-dispatch locator fails; gate not found yet.

## Runtime loading (2026-12-14)
- Discord.exe load config: `DependentLoadFlags = 0x800` (LOAD_LIBRARY_SEARCH_SYSTEM32). Static imports resolve from System32 only, so a DLL added to the import table is never found, and the process ends at load. Cinder leaves this setting as it is.
- Moving AddressOfEntryPoint to a stub -> fast-fail 0xC0000409 / code 0xa (FAST_FAIL_GUARD_ICALL_CHECK_FAILURE): ntdll calls the entry via CFG (GuardFlags 0x10500).
- Working: the entry is the usual MSVC start: cookie_init, then a jump to `__scrt_common_main_seh`. The tail `jmp` is redirected to a stub in new section `.vpload` that calls `LoadLibraryExW(L"cindercore.dll", 0, LOAD_LIBRARY_SEARCH_APPLICATION_DIR)` via the existing IAT slot, then jumps on. Missing DLL -> app starts unmodded. Authenticode cert stripped (already invalid).
- Variant test (sandbox): patched / no-cert / +section all run; only moved-entry crashed.
- Run 5: `vpcore loaded` + `symbol map: 166 bytes` inside Phoenix; app boots normally.
- Symbol `gateway_peek` = 0xd4e1c70 (gateway/src/compression.rs): fn(out, ptr, len) peeking raw JSON of each inbound gateway text frame; anchor = only fn referencing literal `"READY"`, with `mov ..., 0x7b` ('{') check at start.
