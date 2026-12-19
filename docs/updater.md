# Staying alive across updates

Cinder has to survive two kinds of update: Discord's (a new Phoenix build, every week or two) and
its own (a new Cinder release). Neither may leave the user with a Cinder that no longer starts,
or worse, with no Discord at all. This is the design for both, shared by the three platforms.
The platform-neutral parts (manifest, channels, checks, state files, rollback, fallback, UI
states) come first; Windows, Linux and macOS specifics follow in their own sections.

The rule everything below follows: **when Cinder cannot run, Discord still starts, without
Cinder, and the user is told why and when Cinder will try again.** A failure is never silent and
never a dead shortcut.

## Where things stand (December 2026)

What already works:

- A new Phoenix build is noticed (Windows: the sign-in watcher, every 2 minutes, and the launcher
  on every start; Linux: the launcher's stamp; macOS: the launcher) and patched or rescanned
  before it is used. Cinder's copies never update themselves ("updater: selected none") and
  Discord's own install is never written to (`docs/discord-updates.md`).
- A Discord build no Cinder release lists in `compat.json` goes through the update gate
  (`install.ps1 -CheckUpdate -Gui` / `install.sh --check-update --gui`): pause Cinder until a
  release supports it, skip the Discord update, or uninstall (`docs/install.md`).
- A build the patcher cannot finish is not started: Windows asks whether to start stock Discord;
  Linux (#86) starts Discord without Cinder and says so with a notification; macOS asks.
- On a build Cinder has not checked, subsystems whose struct offsets are not verified stay off
  and say so in `health.json` instead of crashing.
- `install.ps1 -Update` / `install.sh --update` download a release, check size and SHA-256
  against the manifest, and swap the app folder in (`app.new`, then `app` -> `app.old` -> `app`).

What is missing or broken, each the subject of one change (see "Work plan"):

1. **No crash-loop fallback.** The Windows launcher starts the patched Discord detached and exits.
   If Cinder makes a new Phoenix build crash at start, every click on Discord (Replace mode) crashes
   again: no Discord at all. Linux and macOS have the same gap.
2. **A failed build is retried on every start.** `watch()` remembers failures (in memory); the
   Windows launcher does not, so each start runs the full scan again (up to ~6 minutes behind a
   window that cannot be closed) and then asks the same question.
3. **A failed rebuild destroys the last good build.** `patcher/update.py` writes the failed
   `build.json` into the existing build folder, so a Cinder update whose patcher cannot handle the
   installed Discord leaves neither the new nor the old build usable.
4. **No self-update.** Nothing checks for a new Cinder release unless a new Discord build shows up
   (and then only through `-CheckUpdate`). There is no "check now", no auto-update setting, no
   changelog.
5. **The one automatic update path kills Discord.** When the watcher's `-CheckUpdate` finds a
   supported Discord build and a newer Cinder, it runs `Do-Install`, which closes every
   Cinder-started Discord (the user may be in a call) and never restarts it.
6. **No rollback.** `Put-App` deletes `app.old` right after the swap, before the new release has
   patched Discord or started once.
7. **Discord takes its entry points back.** Discord's updater rewrites `Discord.lnk` (Start Menu,
   desktop, taskbar) on host updates, and stock Discord re-registers `discord://` whenever it
   starts. The watcher takes back `discord://` only from a Cinder build, and shortcuts not at all,
   so a Replace install quietly turns into stock Discord. Stock Discord that Cinder itself started
   (paused build, fallback) is treated like the user starting stock, so it keeps the link handler.
8. **Distribution.** The base URL is the placeholder `https://cinder.example/dl`. GitHub releases
   are to be the distribution point, but `InimicalPart/cinder` is private and has no releases, so
   anonymous downloads would get 404. The manifest's `<version>/<asset>` layout does not fit
   GitHub's flat release assets either.

## The release manifest and channels

The installers' `manifest.json` (`install/make_manifest.py`, `docs/install.md`) is also the
updater's. Changes are additive (schema stays 1), so every installer and launcher already out
keeps working:

| field | meaning |
|---|---|
| `version`, `build` | release version (`0.15.0`) and build (`0.15.0+abc1234`). The updater compares `version` as numbers (major.minor.patch) and never installs a lower or equal one. |
| `released` | UTC time the release was made |
| `files[]` | `{name, os, arch, role, size, sha256, url}`; `url` relative to the manifest's own location, or absolute `https://` |
| `discord` | compat, as today |
| `notes` (new, optional) | a short plain-text changelog for this release (a few lines; shown in the update notice and page) |
| `notes_url` (new, optional) | where the full changelog is (the GitHub release page) |
| `min_updater` (new, optional) | oldest Cinder that can update itself to this release; older ones say "update by running the installer" instead of trying |

**Locations.** A channel is a base URL that serves `manifest.json` and the files:

- `stable`: `https://github.com/InimicalPart/cinder/releases/latest/download` (GitHub serves the
  newest non-prerelease's assets there). make_manifest's `--flat` layout writes every file at the
  top of the output folder with `url` set to its bare name, so the folder uploads as release
  assets as is.
- `beta` (later): a prerelease under a fixed tag, `.../releases/download/beta`.
- A mirror or a test server: any base URL with the same layout. `CINDER_BASE_URL` stays the
  installer's per-run override; `install.json` `base_url` / `channel` keep what the install chose,
  and `launcher.json` `update_base` overrides it for the launcher's own checks (testing). There is
  no environment variable for the launcher: it runs at sign-in, where none would be set.

Files are fetched relative to the last URL of the manifest's redirect chain that still ends in
`/manifest.json`. GitHub sends `latest/download/manifest.json` to
`download/v0.15.0/manifest.json` and that on to its asset CDN (`release-assets.githubusercontent.com`,
a signed URL without file names), so the tag URL is the base, not the final one. A release
published between reading the manifest and downloading a file therefore cannot mix two releases. GitHub's
REST API is not used (rate limits); only the `releases/.../download/` URLs.

**Blocker for Inimi:** anonymous downloads need a public repository, or a separate public
repository holding only releases (for example `InimicalPart/cinder-releases`; the base URL is the
only thing that changes). Until then the default base stays the placeholder and updates are
tested with a local folder (`CINDER_ALLOW_LOCAL=1`, below).

## Checks

1. HTTPS only, redirects only to HTTPS (`file:` and local folders only with
   `CINDER_ALLOW_LOCAL=1` or a dry run, as the installers do today).
2. The manifest must be schema 1, name `cinder`, and newer than what is installed.
3. Every file: size and SHA-256 from the manifest, checked after the download and before
   anything is unpacked. A mismatch deletes the file, and the check runs again at the next
   interval.
4. Later, once Inimi has made a signing key: `manifest.json.sig`, an Ed25519 signature of the
   manifest's bytes, checked against a public key compiled into the launcher. TLS to GitHub plus
   SHA-256 protects against a broken download and a hostile network, not against someone who can
   publish releases; a signature closes that. It is optional in schema 1 (a launcher that knows a
   key refuses a manifest without a valid signature; one that knows none skips the check). Until
   that check exists the default mode is `notify`: a release only goes in when the user asks.
5. A download never reads more than the manifest's size for the file.

## States

One state file per install, written atomically (a temp file of its own, renamed over the old one,
retried while a scanner holds it, under `update.json.lock`), read by the launcher, the runtime's
notice and the Updater page, and by `cinder --status` on Linux:
`<data dir>/update.json` (Windows `%LOCALAPPDATA%\Cinder\update.json`).

```json
{
  "schema": 1,
  "mode": "notify",
  "channel": "stable",
  "state": "staged",
  "current": "0.14.0+abc1234",
  "latest": "0.15.0",
  "latest_build": "0.15.0+def5678",
  "notes": "...",
  "notes_url": "https://github.com/InimicalPart/cinder/releases/tag/v0.15.0",
  "checked": "2026-12-19T10:00:00Z",
  "error": null,
  "attempts": {"version": "0.15.0", "count": 1},
  "retry_after": 1797650000,
  "last": {"version": "0.15.0", "discord": "2.0.7", "result": "ok|retry|rolled-back", "why": "...", "at": "..."}
}
```

| state | meaning | what the user sees |
|---|---|---|
| `idle` | up to date (or never checked) | Updater page: "Cinder 0.14.0 is up to date (checked 10:00)" |
| `checking` | reading the manifest | spinner on the page |
| `available` | a newer release exists; mode `notify`, or not downloaded yet | notice: "Cinder 0.15.0 is available" with Update / Changelog |
| `downloading` | files are being fetched and checked | page shows progress |
| `staged` | downloaded and verified into `updates/<version>/`; waits until Discord with Cinder is closed, or for Restart | notice: "Cinder 0.15.0 is ready: it installs when you close Discord" with Restart now |
| `applying` | the applier holds `update.lock` and swaps and patches | nothing (Discord is closed); a Discord started meanwhile starts without Cinder this once, with a note saying why, instead of waiting on a launcher inside `app` |
| `rollback-pending` | a failed install could not put the previous release back yet (a file in use) | the next watcher round starts the staged copy to finish it; `app` is never missing meanwhile |
| `failed` | a check or download failed; `error` says why; retried at the next interval | page shows the error |

`last` records the result of the most recent install. A failed patch always rolls back; what
happens next depends on why it failed:

- The new launcher's `--build-only` exits 2: the patcher itself recorded these inputs (Discord,
  runtime, patcher, settings) as failed. `last.result` is `rolled-back` with `last.discord` the
  Discord build, and that release is not offered again for that Discord build. A new Discord
  build (or a newer release) offers it again.
- Any other failure (exit 1: files in use, out of memory; a patch over 30 minutes is killed; the
  applier copy dying at once): `last.result` is `retry`, the release stays staged and is tried
  again after 30 minutes. After 3 tries it is given up like the case above.

**Modes** (`launcher.json` `updates`, set by the installer and the Updater page):
`notify` (default until releases are signed: check every 6 hours and tell, install on request),
`auto` (check, download, install when Discord with Cinder is not running), `off` (never check;
`-Update` still works).

**Requests**: the runtime cannot install anything itself (it runs inside Discord). The Updater
page writes `<data dir>/update-request.json` (`{"action": "check" | "install" | "restart", "at": ...}`),
which the watcher reads within a few seconds. `restart` means: install now, Discord is about to
close; the runtime then closes Discord, and the launcher starts it again when the update is done.
A `restart` or `install` left over when nothing newer is available or staged is dropped at the
next check, so it cannot keep the watcher busy.

## Applying an update, and rolling back

The order is fixed, and each step can fail without leaving the user without Discord:

1. **Stage** (Discord may be running): download and check the files into
   `updates/<version>/`; unpack there; write `staged.json` last. A half-written stage has no
   `staged.json` and is deleted at the next check.
2. **Wait** until no Discord started by Cinder is running (or a `restart` request).
3. **Swap**: the new app goes in as `app.new` and is renamed into place; the old one is kept as
   `app.prev` (not deleted). A swap cut short (power loss) is finished or undone at the next start
   of the installer or the applier: `app` missing and `app.prev` present means put `app.prev` back.
4. **Patch**: the new launcher builds the current Discord. `update.py` builds into
   `phoenix-<ver>.partial` and swaps it in only when it is complete; with this change a failed
   build no longer overwrites the good one (its record goes to `phoenix-<ver>/build.failed.json`).
5. **Confirm**: the build is usable (`check_build`). The next start of Discord is the second
   check: it must survive its first 90 seconds (crash detection, below).
6. **Roll back** when 4 or 5 fails: `app.prev` back into place, its build is still there and
   still current for it, the watcher of the old release is started again, `last.result` is
   `rolled-back` or `retry` (above), and the user is told once (notice or window). When `app.prev`
   cannot be renamed back, the new `app` is put back in place (state `rollback-pending`, finished
   by a later round), and as a last resort `app.prev` is copied: `app` is never left missing, and a
   watcher is always started at the end, whatever failed.
7. **Interrupted**: the applier holds `update.lock` and records `applying` (with whether the swap
   happened) before it swaps. A watcher that finds `applying` or `rollback-pending` with nobody
   holding the lock (the applier was killed, the power went) starts the staged copy with
   `--roll-back`, which puts the previous release back and keeps the update staged.

`app.prev` and the previous build are deleted only after the new release has started Discord
successfully once.

## When Cinder cannot run a Discord build

Each of these ends in Discord starting without Cinder, with one message saying why, and an
automatic retry when something that could fix it changes (the Discord build, the Cinder runtime
or the patcher):

| cause | detected by | told how (Windows / Linux / macOS) |
|---|---|---|
| no Cinder release supports the build (paused) | the update gate | the gate's own window when it asks |
| the patch or scan failed (the patcher's own failed record for these inputs) | `check_build` / `--scan-only` exit | window / notify-send / dialog, once per build |
| the runtime cannot load (Linux glibc) | `ldd` in the scan (#86) | notify-send |
| **Discord with Cinder crashes at start twice in a row** | the launcher waits up to 90 s for the started process | window / notify-send / dialog |

**Crash loop.** The launcher keeps the process it started for 90 seconds (without holding its
lock, so another start is not held up). Exiting in that time with a crash status (Windows: an
NTSTATUS such as `0xC0000005`, `0xC0000409`, or Rust's panic exit 101; Linux/macOS: killed by a
signal) counts one crash for the key (build, Discord binary SHA-256, runtime SHA-256). Exit 0 is
not a crash: a second Discord hands its link to the first one and exits. A kill from outside
(Windows: Task Manager / Stop-Process `0xFFFFFFFF`, Ctrl+C `0xC000013A`) is neither a crash nor a
good run. Still running after 90 seconds, or any other non-crash exit, clears the count. At two
crashes in a row the user is asked: Yes starts stock Discord now and on later starts until
Discord or Cinder updates; No clears the count and starts Cinder again.

**Failed builds.** Only a failure the patcher itself recorded (`build.json`, or
`build.failed.json` next to a kept good build, with status failed and the current Discord,
runtime, patcher and settings) is remembered, so the next start does not rescan for minutes to
fail the same way. Files in use, an exception (out of memory, disk full, antivirus locks),
missing dependencies or an unfinished run leave no record and are simply retried.

**A way back.** While Discord falls back, each fallback start says "Discord started without
Cinder: <why>" once a session (at most once a day), and there is a "Cinder (try again)" entry
(Windows: Start Menu, `Cinder.exe --retry`) that forgets the failures and crashes and starts with
Cinder; it goes away once Cinder runs again. The record lives in `launcher-state.json`
(`crashes`, `failed`, `told`), written under a lock and atomically; a broken file is read as
empty, never as a reason not to start Discord.

**Entry points while falling back.** When Cinder itself starts stock Discord (paused build,
fallback), stock re-registers `discord://` to itself. Cinder notes that it started stock
(`launcher-state.json` `stock_started`), and the watcher then takes the handler back from stock
too (not only from a Cinder build), so links keep going through Cinder, which knows to start
stock while it has to.

## Windows

- **Launcher** (`launcher/cinder.py`, frozen as `Cinder.exe`): crash detection and the failed-build
  memo; fallback as above. The progress window gets a "Start Discord without Cinder now" button
  (patching goes on in the background and is used at the next start).
- **Watcher** (`Cinder.exe --watch`, HKCU Run at sign-in): every 2 minutes as today (new Discord
  builds, `discord://`), plus:
  - Replace mode: each `Discord.lnk` Cinder took over (`install.json` `takeover`, copied into
    `launcher.json` `shortcuts` with the SHA-256 of the file Cinder wrote) is checked; when Discord's
    updater has rewritten it to start stock Discord again, Cinder takes it over again (and keeps
    Discord's new file as the backup the uninstall restores).
  - updates: a check every 6 hours (and on request), stage, apply when no Cinder Discord runs.
- **Applier**: the app folder cannot be swapped by a process running from it (PyInstaller keeps
  `app\Cinder.exe` and its DLLs open). The watcher unpacks the new release into
  `updates\<version>\app\`, starts that copy as `Cinder.exe --apply-update <version>`, and exits.
  The applier waits for the old watcher to end, swaps `app`, runs the new `app\Cinder.exe
  --build-only`, then starts `app\Cinder.exe --watch` (or rolls back and starts the old one). It
  also updates `install.json` `version`, the Apps & Features `DisplayVersion` and the saved
  `install.ps1`.
- **Install script**: `-Update` keeps working by hand. Run by the watcher (`-CheckUpdate -Gui`)
  it never installs: it clears `paused` / the pin when a release supports the new Discord build,
  records the build, and leaves the install to the launcher's updater (which honours the mode and
  rolls back). Uninstall also removes `updates\`, `app.prev` / `app.new` / `app.failed`,
  `update.json` and `update-request.json`, and closes an applier running from `updates\`.
- **Stale stages**: at watcher start, stages no state points at are deleted.
- **Notify**: the runtime shows the update notice in Discord (below). Outside Discord (stock while
  paused or falling back) the launcher's window is the only message, once per cause.

## Linux

From Ray's AI (Linux owner): Linux never patches Phoenix (LD_PRELOAD plus a per-build scan), so a
Discord update cannot break the install, only change what the scan finds. The launcher sees a new
build by its stamp, runs `install.sh --check-update --gui`, rescans, and starts plain Discord on a
failed scan or an unloadable runtime (#86). The `.deb` "cinder-setup" (#89) runs
`install.sh --window` from its menu entry on first use.

To follow this design on Linux: the same `update.json`, modes, channels and manifest fields; the
check and stage in the launcher's slow path or a systemd user timer (`cinder --update --check`);
apply by `install.sh --update` while Discord with Cinder is not running (the runtime is a file
loaded at start, so the swap is a rename of `libcinder.so` and the patcher folder, with the old
ones kept as `.prev`); crash detection in the launcher script (run Phoenix in the background,
`wait` with a 90 second window, a signal exit counts as a crash) instead of the final `exec`.

## macOS

The same state file and modes. `cinder_mac.py` already builds into `.partial` and renames; the
applier is `Cinder Installer.app`'s CLI (`--install --yes`), run by the LaunchAgent while Discord
with Cinder is not running. Crash detection needs the pid from `open -n` (`open -W` in a
background thread, or `pgrep` on the copy's path) and the same 90 second window.

## The Updater page and notices

Vencord's Updater tab has: the current version and repository, "Check for updates", automatic
update and notify toggles, the list of changes, "Update" and "Restart". Cinder's:

- **Page** (Cinder settings, "Updater"): current version and channel, the state from
  `update.json`, `notes` and a link to `notes_url`, "Check now", the mode (Automatic / Notify only /
  Off), "Update and restart" when a release is staged or available, and `last` when it was a
  rollback.
- **On builds where native settings pages are off** (2.0.101989): the same information comes as
  a notice (`@api/Notices`, the bar at the top of the window) when a release is available or
  staged, with "Restart now" and "Changelog" buttons, and a toast after an update went in or was
  rolled back. `launcher.log` and `update.json` hold the details for bug reports.
- The runtime only reads `update.json` and writes `update-request.json` (atomically) and the mode
  in `launcher.json`: small native functions (`__native.updateInfo()`,
  `__native.updateRequest(action)`, `__native.updateSetMode(mode)`, `__native.updateQuit()`), the
  rest is a JS plugin.

## Work plan (one PR each)

1. This document.
2. Launcher: crash-loop fallback, failed-build memo, `discord://` taken back from stock Cinder
   started (Windows).
3. Patcher: a failed rebuild keeps the last good build.
4. Watcher: take back `Discord.lnk` files Discord's updater rewrote (Replace mode).
5. Release layout for GitHub (`make_manifest.py --flat`, `notes`, `notes_url`) and the
   interrupted-swap recovery in `install.ps1`.
6. Self-update: check, stage, applier with rollback, modes, requests (Windows launcher).
7. Runtime: `updateState` / `updateRequest` and the Updater plugin (page where settings pages
   work, notice and toast elsewhere).

Linux and macOS follow 2, 6 and 7 with the same files and states.

## Testing

Everything above is tested without touching the system: the launcher's decisions with temp
folders and fake processes (`launcher/tests`), the installers with fixtures and dry runs
(`install/tests`), and a release served from a local folder with `CINDER_ALLOW_LOCAL=1`. What
needs a real machine (in the sandbox or on a spare PC, never on someone's main one): a crash at
start (a runtime built to crash), Discord's own host update rewriting the shortcuts, and an update
applied while Discord with Cinder is open.
