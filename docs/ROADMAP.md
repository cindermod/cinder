# Road to Cinder v1

Proposal, 2026-12-18 (Cinder 0.17); status updated 2026-12-22, for Linux 2026-12-25. Based on three read-only studies: Cinder's own feature × platform
audit, Vencord's API and product against Cinder's, and Sunbird, another mod for Phoenix (facts and ideas
only, EUPL). The studies aren't in the repo.
Numbers marked ≈ are their estimates and can't be recounted from the tree. M1.4's health report
replaces them with measured counts. Every other number here can be recounted: symbol counts with
`patcher/cinder_symbols.py` (`declared(platform)`, `group_of(name)`), plugin counts from
PROGRESS.md (`node tools/progress-counts.mjs`). For live status, PROGRESS.md and `install/compat.json`
are the source; this file only links to them.

## What v1 means

Cinder is the client mod people pick for Phoenix, and the one plugin developers pick to write for.
v1 is all three OSes: Windows, macOS and Linux together. It ships when these gates hold, measured, on
each of them:

| Gate | Today | v1 |
|---|---|---|
| Core capabilities working (the 52 rows of the platform audit: network, settings, UI elements, menus, composer, input) | ≈ Windows 48, macOS 29, Linux 23 (estimates). Measured: symbols declared, Windows 239, macOS 132, Linux 229 | ≥ 48 on every OS; any row still off says why, in the app |
| A new Phoenix build, from download to "every locator checked" | one command per OS: `tools/fetch_phoenix.py`, then `cinder-scan check` (Linux) or `patcher/check.py` (Windows, macOS) with `--baseline` (M1.1); porting what it finds missing is still manual. 40–56% of symbols were unresolved on each of the last two updates before fixes. Linux 2.0.101989 is pinned in `compat.json` (#121) as 2.0.102170 is, and the scan finds 227 of the 229 Linux symbols on both (the other two are optional). | one command per OS, run against every supported build; a supported build is pinned within days |
| What a user sees when something is off | log lines; a plugin's page says what it lacks; `--doctor` on all three (#303) for the install; `cinder --status` on Linux only: functions not found, hooks that failed and parts that are off, but not which plugins that touches | every off feature and affected plugin listed in the app and in `--status` on all OSes |
| A Vencord plugin, unedited, loads in Cinder | 173 of 188, 70 of them with a part Cinder calls (`runtime/test/vencordcompat_test.mjs`) | ≥ 130 of 188, with a warning for each part Phoenix can't do |
| A developer writes a TypeScript plugin outside the repo | `cinder-plugin new`, `dev`, `check` and `build` ([writing-plugins.md](writing-plugins.md)): type-checked, built into a running Discord at each save, given to others as one file | type-checked, hot-reloaded, published as a file or link |
| Updating Cinder | Windows and Linux: the Updater page, with rollback (#108, #130, #206, #207). macOS: from outside the app | in-app updater with release notes; Discord pins follow it |
| Getting Cinder | Linux: one-line `install.sh`, a `.deb` and an `.rpm`, from a release built by hand. Windows and macOS: GUI installers and `install.ps1`, built by hand. `tools/release.py` drafts a GitHub release from collected builds; `before-release.yml` builds Windows' and Linux' files in CI and tries them, but keeps them for one day only | a GitHub release per version for Linux, macOS and Windows, built by CI, each artifact with LICENSE and THIRD_PARTY_NOTICES; the installers on all three OSes take Phoenix from Discord's pinned, hash-checked builds and handle Discord's update gate |

### Linux, gate by gate

Checked on 2026-12-25 against 2.0.102170 and 2.0.101989. "Seen" is on the [live rig](../runtime/test/live/README.md): a made-up
account, not a real one.

| Gate | Linux | Why |
|---|---|---|
| Core capabilities | not shown | The audit with the 52 rows isn't in the repo, so 48 of 52 can't be counted. What can be: the scan finds 227 of 229 functions, both missing ones optional; of the 70 features Cinder reports at a start, 69 are there, and oneko's says in the app why it isn't; [112 of 136 plugins work](linux-status.md), 15 partly, 1 is off, 8 couldn't be tested |
| A new Phoenix build | met, but the maps are old | `tools/fetch_phoenix.py`, then `cinder-scan check`: 17 of 17 required on both. 2.0.102170 was pinned within days of Discord asking for it. The published patch map for 2.0.102170 is from before most of the Linux functions: with it Cinder has 87 of 227. `tools/release.py` stops a draft over that, so the maps have to be made again and signed first |
| What is off is said | not met | `cinder --status` names functions, hooks and parts, and a plugin's page what it lacks. Neither lists the plugins that a missing part touches, and the app has no list of what is off |
| Vencord plugins load unedited | met | 173 of 188 (`runtime/test/vencordcompat_test.mjs`), with a note for the parts Phoenix can't do |
| A TypeScript plugin outside the repo | met | `cinder-plugin`; seen: made, allowed, changed while Discord ran |
| Updating Cinder | met | The Updater page with the notes; seen with a made-up release. `cinder --update-discord` for a Discord that Cinder downloaded |
| Getting Cinder | not met | There is no release. `install.sh`, the `.deb` and the `.rpm` are ready and have LICENSE and THIRD_PARTY_NOTICES (the packages carry `install.sh`, which downloads Cinder), and CI builds them when started by hand. Missing: the first signed release, its GitHub release, and one try of each on a real desktop with a real account |

v1 stays GPL-3.0-or-later, keeps the Vencord credit, and ships LICENSE and THIRD_PARTY_NOTICES.md in
every artifact (zip, tarball, .deb, .rpm, installers).

## Principles

1. **Parity before plugins.** A plugin ported onto a capability that works on one OS is one third
   done. Build capabilities once for all three platforms, then the plugins come cheap.
2. **One code path.** Linux already compiles the Windows runtime behind a Win32 shim, so Windows
   fixes reach it for free. macOS rewrites features in 10 per-feature twin files, so each fix there
   is done twice and drifts. As we touch code, put OS-specific layouts behind fields and adapters
   (`cinder_field`, `LineView`-style views), not behind copies.
3. **Measure, don't assume.** Every locator is checked on every supported build. Every hook reports
   whether it landed and what it costs (`health.json`, `CINDER_DIAG`).
4. **Never make Discord worse.** Nothing on Phoenix's UI or gateway threads that isn't measured. A
   failed hook turns its feature off; it never guesses.

## Milestones

Milestones overlap; within each, items are in priority order.

### M1. Survive Discord updates (first, because builds expire every few weeks)

1. **`cinder-scan check <binary>`**: one CLI over the patcher's existing index for PE, ELF and Mach-O.
   It runs every locator for that OS, checks struct layouts, prints one report, and exits non-zero
   on a required miss. It also has `strings`, `refs`, `callers` and `dis` subcommands. Sunbird's
   `sigscan check` is the model.
   *Status:* `cinder-scan check <binary>` (Linux, Rust) and `patcher/check.py <binary>` (Windows
   and macOS, from the Python finders) print the same report, text or JSON: every symbol by
   `cinder_symbols` group, required or optional, every field, `N of M required found, K optional
   missing`, exit 1 on a required miss; `--baseline` lists what moved, appeared or vanished since
   an earlier map. `cinder-scan strings | refs | callers | dis` replace the 54 one-off
   `tools/q*.py` (gone since #110). `tools/fetch_phoenix.py` fetches a build `compat.json` pins.
   Workflow and schema: docs/discord-updates.md, "Checking a build". Run on Linux 2.0.101989 and
   2.0.101686 (17 of 17 required), Windows 2.0.101989 (22 of 22 required, 70 optional missing) and
   macOS 2.0.101652 (4 of 4 required, 9 optional missing). The Linux scan itself is the Rust
   `cinder-scan` (#113: 9× faster, 3.4× less memory, output byte-identical to the Python scan;
   #125 multithreaded: 1.34 s on 4 threads); the launcher uses it since #117.
2. **Reference builds**: a manifest of supported builds per OS, with their hashes and Discord's
   public URLs, so anyone can fetch one and run `check`. `install/compat.json` already holds the
   pins (all three OSes now have one). Each Phoenix port is "green" only when `check` passes for
   that OS.
3. **No fixed offsets that can misbehave**: move the remaining constants to patcher-read fields or
   layout checks. The two macOS constants that 2.0.101989 already broke come first
   (`gateway_mac.cpp` message tag 26, `rest_mac.cpp` RequestOpts 0x2a0). Retire the baseline gate:
   one call is left, and it only adds a permanent "off" to every report.
4. **Complete health report**: also record optional misses and every feature-level "off" decision,
   with the same log text; a macro at the ≈38 log sites. Compare against the declared set
   per OS, so "Linux lacks 159 of Windows' symbols by design" is visible. Add what is off to
   `--doctor` on Windows and macOS.
5. **CI**: `run_all`, `qjs_smoke`, `test_symbol_decls` and later `tsc` on every PR.
   `check` runs on stored builds where licensing and size allow.
   *Status:* every pull request gets type checks, linters and the tests its files can affect; every test
   runs at night, also under ASan and UBSan. `before-release.yml`, started by hand, builds the files of a release and tries
   them on a fresh Windows and in Linux containers. See docs/building.md.
6. **Safe mode**: two quick crashes in a row start Discord with plugins off, and say so; also
   `cinder --safe`.
   *Status:* #93 (merged) falls back to plain Discord after a crash loop or a known-failed build;
   `cinder --safe` on Linux sets `CINDER_SAFE=1` for one start. Plugins off after a crash loop is still to do.

### M2. Platform parity (the largest block)

- **Linux**: Linux declares 229 symbols; 47 of Windows' 239 have no Linux twin. Most of those
  aren't needed there: the function is inlined and Cinder hooks another place, or another build of
  Phoenix has it. What is still missing for users:
  icons on names whose effect runs (`display_name_*`, `paint_glyph*`). The DM list's category headers are off on
  Windows too.
- **macOS**: first settle on one model: keep the twin files, or move the arm64 differences (sret thunks,
  pre-hooks) under the shared files, the way Linux moved Win32 under them. Then port what is off:
  modals, themes, the user, channel and server menus, drafts, slash commands, clicks, keybinds and
  native plugins. About 22 found mac symbols have no consumer yet.
- **Windows**: toasts show nothing on 2.0.101652 (PROGRESS.md). The 2.0.101989 port (#95) was
  live-tested there with 98 plugins loading. It's listed as partial in `compat.json`, whose note says
  what is off.
- **Native plugins on every OS**: 31 plugins have a `native.cpp`, and most of those run on Windows only. Making that
  pipeline cross-platform is the shared capability behind 17 blocked per-plugin hooks.

### M3. Developer experience (Cinder should be the easiest place to write a Phoenix plugin)

1. **Typings**: `.d.ts` for `runtime/js/**` plus a `tsconfig` with Vencord's path aliases. Editors
   then resolve every import, and `tsc --noEmit` runs in CI.
2. **Vencord modules resolve**: done for 173 of 188 plugins. `runtime/test/vencordcompat_test.mjs`
   checks a list of what they import against `runtime/js`; `runtime/tools/vencord_imports.mjs` makes the
   list again from a newer Vencord. Still missing: `@debug/*`, `@utils/apng`, `@api/Themes`, two npm
   libraries, and `Intl` in the engine. Fix the constants that lie (`IS_WINDOWS` is hardcoded true).
3. **Say what Phoenix can't do**: when a plugin uses `patches`, `managedStyle`, `startAt`,
   `toolboxActions` or similar fields, log one warning at load and mark the plugin in the list,
   instead of dropping them silently.
4. **Out-of-tree plugins**: a small `cinder-plugin` CLI builds a TypeScript plugin folder into user
   plugins, with `--watch`. User plugins join the hot reload, which already works for built-ins
   (#78). Plugins are shared as files and links; a registry with hashes, like Sunbird's, is an option
   to look at.
5. **Live console**: evaluate JS in the running client and tap events (gateway types, REST routes,
   menu nav ids). It belongs on the Cinder settings page or a user-only local socket; never a
   network port, since it runs with the user's session.
6. **Docs**: an API reference with a per-OS column generated from `cinder_symbols.py` groups and
   health, a porting guide ("your patch did X; on Cinder use Y"), a template repo, and a repo
   `AGENTS.md` with the hard-won facts (ABI per OS, gdb impossible, build and test commands) so
   every session doesn't relearn them.

### M4. Plugin reach (shared native capabilities, ranked by blocked plugins)

Build on `docs/render-hooks-plan.md` and #16 (element trees); don't restart:

1. Element sites v2: insert, wrap, replace and hide by view type, with input. 9 blocked plugins,
   improves 9.
2. Scoped paint: the element id path, then recolour, swap or hide. 6 blocked, improves 4.
3. Picker and autocomplete hooks (GIF, sticker, emoji, search). 5 blocked.
4. Phoenix actions: open settings or the image viewer. Navigate and jump to message are done
   (#98, through Phoenix's discord:// handler).
5. Overlays with hit regions (tooltips).
6. Hover-bar buttons (`@api/MessagePopover`) and Cinder commands in Phoenix's command picker.

Plugin ports continue alongside as each capability lands. A port that only
works on one OS is marked so in PROGRESS.md.

### M5. User trust and polish

- GitHub releases for Linux, macOS and Windows, built by CI from one commit, with LICENSE and
  THIRD_PARTY_NOTICES in each artifact. #108's self-update reads them, so they come first.
  *Status:* `tools/release.py` makes a draft from builds collected by hand
  (docs/install.md, Releasing); the CI build of the assets is still to do.
- Installers on all three OSes:
  - the GUI installers (Windows, macOS);
  - the one-line installs (`install.sh`, `install.ps1`) and the Linux `.deb` and `.rpm`;
  - the prompt when Discord's update gate blocks a build.
  Each takes Phoenix only from Discord's URLs as pinned and hash-checked in `compat.json`.
- In-app updater: check, notes, update on restart, Discord pin alongside.
  *Status:* done on Windows (#90, #108, #130). On Linux too (#206, #207); macOS is still to do.
- Health in the UI: the Cinder page shows what's off on this build, and the plugin list marks
  plugins that can't work here, with the reason.
- Plugin list: search on tags and search terms, New, User plugins and Favourites filters, more info.
- Themes: watch the folder instead of Reload, load from a URL, a simple colour editor.
- PROGRESS.md, README and `compat.json` kept true per OS (generated where possible).

## Not in v1

- Downloading Phoenix from anywhere but Discord's own URLs, pinned and hash-checked in
  `compat.json`.
- Mobile (Android, iOS): the desktop must be solid first. Sunbird has mobile support.
- A second plugin language (Sunbird has Rust and Wasm). Cinder stays with JS and Vencord's API.
- Code from Sunbird (EUPL). Facts and ideas only, and the docs name it as the source.

## What to keep

Vencord-compatible API with 125 bundled plugins (`runtime/plugins/`); enable and disable without restart; in-place hot
reload; node tests against the real runtime plus a QuickJS smoke test; data-level gateway and HTTP
hooks that don't break on every UI change; Vencord backup import.
