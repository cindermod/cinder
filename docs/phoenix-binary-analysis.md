# Discord Phoenix binary analysis (Windows x64, 2.0.101321 stable) - 2026-12-14

Source: copy of `%LOCALAPPDATA%\Discord\phoenix-2.0.101321` in `_ref/phoenix-2.0.101321` (installed by Discord's updater 2026-12-12, never launched: no Phoenix data dir yet).
Tools: `tools/pe_info.py`, `tools/strings.py`; outputs in `analysis/` (discord_strings.txt, crates.txt, firstparty_files.txt).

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
- Data dir names: Linux `discord-phoenix`, macOS `DiscordPhoenix`; Windows TBD (not created yet).

## Mod detection (crash-reporter/src/injected.rs)
- Classifies loaded modules: "dll-proxy" = any of cryptbase, d3d10/11/9, dbghelp, dinput8, dsound, dwmapi, dxgi, iphlpapi, msimg32, opengl32, userenv, uxtheme, version, winhttp, wininet, winmm, xinput1_3/1_4 loaded from outside system dirs.
- Named mods: frida / gum-js-loop, redink, sunbird, libphoenix, gumicord, `*phoenix*.dll`, discribe, windhawk, phoenixmod.dll, chaincord, rekindle (rekindle_phoenix_host-*.dll), bennu (bennu_core.dll), nyx, betterdiscord, snowcord.
- Super properties include `has_client_mods`; crash payloads include `modded_client`. Super properties are sent with API requests, so Discord can see modded clients server-side.

## Ways in (assessment)
A. Network layer (local proxy + user root CA; rustls-platform-verifier trusts the OS store unless pinned: to test). Read/modify REST + gateway JSON. No binary touching, survives updates, invisible to the module scan. No custom UI.
B. In-process native (launcher injects a DLL; inline hooks found by string-reference signatures, the native analogue of Vencord's find-by-code). Full power (actions, dispatch, tokens/themes, UI), but breaks every build and is detected (module scan + has_client_mods) unless that path is neutralised. GPUI UI injection is the hardest part (monomorphized generics).
C. Static binary patch (Vendicated/DiscordPhoenixPatcher style) for toggles: experiments, devtools gate, feature flags. Cheap, re-run per update.
D. Hybrid: C for unlocks + A for logic plugins first, then B incrementally with a Vencord-like plugin API (TS via embedded QuickJS, or Rust/WASM) and a reporter that re-finds signatures per build.

## Next (needs a live run)
Launch the copy with Inimi's OK: find the Windows data dir, test the proxy + CA path, see what the DevTools gate is, list the experiments.

## Detection deep dive (static, 2026-12-14)
Tooling: `tools/xref.py` (RIP-relative + pointer + direct-call xref index, .pdata function bounds, capstone disasm), plus one-off query scripts against 2.0.101321 (`tools/q*.py`, since removed; in git history).
- Signature table: rdata 0x1661f088, 0x60-byte entries (name, module globs/prefixes, install-path hints for sunbird/discribe). Users: 0xee76ccd/0xee76e8e/0xee7722b.
- Module scanner 0xee45ce3 (EnumProcessModules + GetModuleFileNameEx, system-dir check 0xee76a30, "dll-proxy" fallback), siblings 0xee45bcf/0xee45c59 (closure vtable 0x1661d190).
- Every caller chain ends in crash reporting: panic report 0xf7a5530 -> 0xf7ab91b ("injected" thread tag), WER crash fold 0x1023fdfb, crash-reporter process 0x10251750 (kinds: crash/native/injected/test_crash/devtools). No pointer/lea refs outside these. => the scan runs only when a crash/panic is reported, to tag the report.
- Desktop `SuperProperties` ctor 0xf7ef79d: `mov byte [rsi+0x214], 0` => has_client_mods always false. (Serializer 0xf7ed75f; field offsets: has_client_mods 0x214, os_version_is_release 0x215, design_id 0x210=4, launch_signature 0x118 copied from caller input.)
- Analytics error event also has has_client_mods (+0x130) and a literal tag `modded_client:false`.
- Crash uploads: Sentry `o64374.ingest.us.sentry.io` (project 4512273212899328, "discord-desktop-phoenix") and `o64374.ingest.sentry.io` (hook). No user opt-out found; "turned off" only for local stack/debug/no-DSN.
- Mitigation: block those Sentry hosts (hosts file / firewall) so injected-tagged crash reports never leave; optionally neutralise the scanner in-process.
- Open: where launch_signature is generated (passed into the ctor as a String).

### Crash-report kill switch (patch target)
- Gate fn 0xee764d8 (called from 0xf7a98c7, which logs "crash reports on/off/forced on"). Logic: CRASH_REPORTS value ("0" => turned off, "1" => forced on) -> else DSN None => "no DSN in this build" -> debug flag [cfg+0x78] => "debug build" -> local flag [cfg+0x79] => "local stack" -> else enabled (tag 0x8000000000000000).
- Patch: at RVA 0xee765a6 write `E9 AD 00 00 00` (jmp 0xee76658, the "no DSN in this build" branch). Result: status Disabled, app logs "crash reports off".
- Game-hook minidump uploader 0xf7aa41d (DSN a6d1...@o64374.ingest.sentry.io/4505053715759104) honours the same switch ("hook minidump kept: crash reports off").
- Build-info blob 0x1090 also carries `{"ingest":{"desktop-linux":true,"desktop-macos":true,"desktop-windows":true}}` (not patched; different length true/false).
- Caveat: breaks Authenticode signature; confirm on first offline run.

## First offline run (2026-12-14, Windows Sandbox, networking disabled, no account)
- Patched copy built by `patcher/update.py` (crash-reports-off only). Boots to QR login.
- Log: `crash reports off {"why":"no DSN in this build"}` -> patch confirmed.
- Authenticode break is tolerated by the app, except Krisp: `krisp::host_check` -> "host not verified as signed by Discord, Krisp is not enabled" (WinVerifyTrust 0x80096010). Falls back to Standard noise suppression. Candidate patch later.
- Clips module: `RustClips::set_clips_sentry_config(release=discord_clips@687742)` -> separate Sentry setup in modules/discord_clips; TODO check what it can send.
- Logs live in `%LOCALAPPDATA%\DiscordPhoenix\logs\` (libdiscord.log, discord-desktop.log, JSON lines).
- Sandbox needs ~3.5 GB; host was at 0.3 GB free on first try, so close apps first. Files: sandbox/phoenix-offline.wsb, sandbox/run.ps1, output in sandbox-out/.

## Patch set (patcher/phxpatch.py, all anchor-based)
| patch | binary | anchor | effect |
|---|---|---|---|
| crash-reports-off | Discord.exe, modules/.../discord_clips.exe | fn referencing "no DSN in this build" + "debug build" + "local stack (LIBDISCORD_ENV=local)"; both `movabs rax, 0x800000000000000{0,1}` | enable returns -> jmp no-DSN branch |
| krisp-host-check | discord_media_core.dll | lea of "krisp: host not verified as signed by Discord" / "krisp: host is signed by Discord"; preceding `cmp qword [rcx],-1; je` | je -> jmp (Ok path) |

- discord_clips.exe embeds its own crash-reporter crate (own DSN 5509...@o64374.ingest.us.sentry.io/4511620489478144, own injected.rs). Same patch matched unchanged.
- "Discord Helper (Crash Handler).exe" has no DSN of its own (gets SENTRY_DSN/CRASH_REPORTS via env from parent); it was never spawned in the offline run with crash reports off.
- Run 2 (sandbox): log shows `krisp: host is signed by Discord`. SDK load at boot races the async host check ("host_check_pending"); Krisp loads lazily on voice, needs an online voice test.
- Experiments: panel ids Experiments=22, Build Overrides=23, Developer Options=24 (title fn 0x83260a5, table 0x14d85ee8, 32 panels). Upstream visibility-dispatch locator fails; gate not found yet.

## Runtime loading (2026-12-14)
- Discord.exe load config: `DependentLoadFlags = 0x800` (LOAD_LIBRARY_SEARCH_SYSTEM32). Static imports resolve from System32 only, so an import-table-added DLL is never found and the process dies at load. Deliberate anti-sideloading; kept.
- Moving AddressOfEntryPoint to a stub -> fast-fail 0xC0000409 / code 0xa (FAST_FAIL_GUARD_ICALL_CHECK_FAILURE): ntdll calls the entry via CFG (GuardFlags 0x10500).
- Working: entry is MSVC `sub rsp,28h; call cookie_init; add rsp,28h; jmp __scrt_common_main_seh`. The tail `jmp` is redirected to a stub in new section `.vpload` that calls `LoadLibraryExW(L"vpcore.dll", 0, LOAD_LIBRARY_SEARCH_APPLICATION_DIR)` via the existing IAT slot, then jumps on. Missing DLL -> app starts unmodded. Authenticode cert stripped (already invalid).
- Variant test (sandbox): patched / no-cert / +section all run; only moved-entry crashed.
- Run 5: `vpcore loaded` + `symbol map: 166 bytes` inside Phoenix; app boots normally.
- Symbol `gateway_peek` = 0xd4e1c70 (gateway/src/compression.rs): fn(out, ptr, len) peeking raw JSON of each inbound gateway text frame; anchor = only fn referencing literal `"READY"`, with `mov ..., 0x7b` ('{') check at start.

## launch_signature
- Electron client (cached JS): `S = xd() ? xy(globalThis) : null; extendSuperProperties({launch_signature: S})` where `xy = e => libdiscore().generateLaunchSignature(e)` (Rust core compiled to WASM). It receives the whole JS global object: very likely the Electron-side mod detection (globals like Vencord/BdApi), encoded into a super property sent with every request.
- Phoenix: SuperProperties ctor 0xf7ef79d copies launch_signature (+0x118) from its input; caller 0xf7f1912 takes it from config at r14+0x120/0x128. Generator not found yet; no string "generate_launch_signature" in the binary. No JS globals exist natively, and no link to the crash-reporter DLL scan was found.

### launch_signature decoded (Electron / libdiscore wasm)
Source: `https://discord.com/assets/840134059e9c10c9.module.wasm` (export `generateLaunchSignature(globalThis)`), read with wabt.
- Builds a random UUIDv4 (getRandomValues, version nibble 4, RFC variant), then overwrites single bits with mod-detection flags. Looks random unless you know the bit positions.
- Probe names are stored hex-encoded and XOR 0x73. For each group, `Reflect.get(globalThis, name)`; any defined -> set bit, else clear bit:

| bit | globals probed |
|---|---|
| 8 (byte 1, MSB) | jQuery check (`jQuery` / `$` / `fn` / `jquery`) |
| 19 | BetterDiscord, BetterDiscordPreload, BdApi |
| 27 | rambox |
| 36 | revenge, vendetta, bunny, kettu |
| 43 | Vencord, VencordNative, VesktopNative, VencordMobile |
| 52 | replugged, RepluggedNative |
| 66 | legcord, LegcordRPC |
| 72 | Dorion, __DORION_CONFIG__, __DORION_INIT__ |
| 79 | GCDP |
| 89 | openasar |
| 103 | shelter |
| 116 | moonlight, moonlightNode |

  (bit n = byte n>>3, mask 0x80 >> (n&7); bits 48-51 version and 64-65 variant are avoided)
- Sent as super property `launch_signature` (X-Super-Properties on every request + gateway IDENTIFY), and in client telemetry. So Electron mods that leave these globals are flagged server-side on every request.
- Phoenix: Discord.exe contains none of these names (plain or XOR-hex), so it has no equivalent probe table. Its launch_signature arrives as a ready string from startup config; most likely a plain random UUID. Implication for Cinder: never expose JS globals with these names if we ever host a JS runtime that Discord code can see (we won't: our runtime is separate), and re-run this check each build (search for the XOR-0x73 hex of the names).
