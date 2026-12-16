# Mod detection counter

Every client-side mod / tamper detection found so far. Re-check each Phoenix build.

**Total found: 7** (Phoenix: 5, Electron only: 2). Phoenix ones neutralized or inert: 5/5.

| # | Where | What it does | Status for Cinder |
|---|---|---|---|
| 1 | Phoenix `crash/injected.rs` | Scans loaded modules for mod DLL names (frida, redink, sunbird, libphoenix, gumicord, `*phoenix*.dll`, discribe, windhawk, phoenixmod.dll, chaincord, rekindle, bennu, nyx, betterdiscord, snowcord) and tags Sentry crash reports "injected" | Only runs while building a crash report. Neutralized: `crash-reports-off` patch. Our DLL name avoids the list anyway |
| 2 | Phoenix `crash/injected.rs` | "dll-proxy" check: system DLL names loaded from outside System32 | Same path as #1, neutralized. We don't proxy DLLs |
| 3 | Phoenix discord_clips.exe | Own copy of injected.rs + own Sentry DSN | Neutralized: `crash-reports-off` applied to clips too |
| 4 | Phoenix SuperProperties `has_client_mods` | Sent with every request | Hardcoded `false` on 2.0.101321 (ctor 0xf7ef79d) and 2.0.101652 (ctor 0x11170070). The patcher checks every build (`client_mods_false` in phxpatch.py) and update.py prints a WARNING if it is no longer a constant. Watch: Electron fills it from a real check, Phoenix may too later |
| 5 | Phoenix discord_media_core.dll (Krisp) | Verifies the host exe's Authenticode signature against Discord's key; a patched exe fails it | Patched: `krisp-host-check`. Side effect only (Krisp off), not reported anywhere we found |
| 6 | Electron `launch_signature` (libdiscore wasm) | Random-looking UUIDv4 with hidden bits set per mod global found on `window` (BetterDiscord, Vencord, replugged, shelter, moonlight, ...) | Not in Phoenix (no probe names in Discord.exe). Recheck per build: XOR-0x73 hex of the names |
| 7 | Electron `has_client_mods` | Real check in JS `(0,ei.b)()` | Electron only |

Not detection, but hardening we hit: Discord.exe `DependentLoadFlags = SYSTEM32` (blocks DLL sideloading) and CFG on the entry point.

Unknowns: server-side heuristics; where Phoenix generates its `launch_signature` string (no mod probe found, likely plain random).
