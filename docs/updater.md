# Staying alive across updates

Cinder has to survive two kinds of update: Discord's (a new Phoenix build, every week or two) and
its own (a new Cinder release). Neither may leave the user with a Cinder that no longer starts,
or worse, with no Discord at all. This is the design for both, shared by the three platforms.
The platform-neutral parts (manifest, channels, checks, state files, rollback, fallback, UI
states) come first; Windows, Linux and macOS specifics follow in their own sections.

The rule everything below follows: **when Cinder cannot run, Discord still starts, without
Cinder, and the user is told why and when Cinder will try again.** A failure is never silent and
never a dead shortcut.

See [Startup recovery on Windows and Linux](startup-recovery.md) for what happens when the log,
network or settings file is unavailable, including what the user sees and how to recover.

## Where things stand (25 December 2026)

What works on main:

- A new Phoenix build is noticed (Windows: the watcher, every 2 minutes while Discord is open, and the launcher
  on every start; Linux: the launcher's stamp; macOS: the launcher) and patched or rescanned
  before it is used. Cinder's copies never update themselves ("updater: selected none") and
  Discord's own install is never written to (`docs/discord-updates.md`).
- For an unlisted Discord build, the installer follows the platform’s compatibility policy.
  It can try the build or offer [three choices](install.md#after-a-discord-update) when the
  build is unsupported. You can pause Cinder, skip the Discord update or uninstall Cinder.
  On Windows a signed patch map that fits the build is enough, and you can also try it without one.
- A build the patcher cannot finish is not started: Windows asks whether to start stock Discord;
  Linux (#86) starts Discord without Cinder and says so with a notification; macOS asks.
- On a build Cinder has not checked, subsystems whose struct offsets are not verified stay off
  and say so in `health.json` instead of crashing.
- `install.ps1 -Update` / `install.sh --update` download a release, check size and SHA-256
  against the manifest, and swap the app folder in (`app.new`, then `app` -> `app.old` -> `app`).
- Windows, the launcher (#93, `launcher/cinder.py`): a patched Discord that exits within 90 s
  twice in a row falls back to stock Discord (asked once, `launcher-state.json`), and a build
  that failed to patch is remembered, not patched again at every start. Stock Discord the
  launcher started itself (`stock_started`) does not keep `discord://`.
- Windows, the patcher (#94, `patcher/update.py`): a rebuild that fails writes
  `build.failed.json` beside the last good build and leaves that build in use.
- Windows, Cinder's own updates (#108, #149, `launcher/updater.py`): the watcher checks every
  6 hours, stages the release in `updates/<version>/`, installs it once no Cinder Discord runs,
  keeps `app.prev` until the new release has started once and rolls back to it when the release
  cannot patch Discord. Modes auto (the default), notify and off; `update-request.json` for "check
  now". The watcher's `install.ps1 -CheckUpdate -Gui` no longer installs (and closes Discord):
  it leaves a newer release to the updater, with a request when the new Discord build needs it.
  Before offering a newer Windows build, the watcher compares the installed runtime, install script,
  launcher and libraries with the signed manifest. If only the ZIP timestamps, version stamps or
  standalone installer changed, the page says Cinder is up to date and keeps the installed version.
  Older manifests lack the optional list and content fingerprints, so they follow the usual update path.
- The runtime's Updater page and notices (#130): `updateInfo` / `updateRequest` / `updateQuit`,
  on Windows and Linux.
- Linux: Cinder's own updates with the way back, and a new Discord in place of the downloaded one: see [Linux](#linux).
- Distribution (#126): `https://cinder.inimi.dev/dl` (`manifest.json`, `<version>/<asset>`), and
  `https://cinder.inimi.dev/dl/linux` for Linux, built by `tools/release.py`.
- The release layout for GitHub and release notes (#102): `make_manifest.py --flat`, `notes` and
  `notes_url` in the manifest, and `install.ps1` putting back an app swap cut short between its
  two renames.

What is still missing (see "Work plan"): on **macOS** there is no crash-loop fallback, self-update or Updater page yet
(paused; `updater_native.cpp` says `supported: false` there).

## The release manifest and channels

The installers' `manifest.json` (`install/make_manifest.py`, `docs/install.md`) is also the
updater's. Changes are additive (schema stays 1), so every installer and launcher already out
keeps working:

| field | meaning |
|---|---|
| `version`, `build` | release version (`0.15.0`) and build (`0.15.0+abc1234`). The updater compares `version` as numbers (major.minor.patch) and never installs a lower or equal one. |
| `released` | UTC time the release was made |
| `urgent` (optional) | `--urgent` marks a release in the signed manifest. The Updater page labels it as urgent without changing the update mode or restarting Discord. |
| `files[]` | `{name, os, arch, role, size, sha256, url}`; `url` relative to the manifest's own location, or absolute `https://` |
| `discord` | compat, as today |
| `notes` (new, optional) | a short plain-text changelog for this release (a few lines; shown in the update notice and page) |
| `notes_url` (new, optional) | where the full changelog is (the GitHub release page) |
| `min_updater` (new, optional) | oldest Cinder that can update itself to this release; older ones say "update by running the installer" instead of trying |

**Locations.** A channel is a base URL that serves `manifest.json` and the files under
`<version>/<name>` (the `/dl` tree `install/make_manifest.py` writes):

- `stable`: `https://cinder.inimi.dev/dl` (#126), the installers' default and the launcher's
  `DEFAULT_BASE`. Linux has releases of its own at `https://cinder.inimi.dev/dl/linux` ([why](maintaining.md#two-addresses)):
  `install.sh` takes that address there, and `linux_update.py` also uses it when `/dl` is saved, or nothing.
- `beta` (later): another base URL with the same layout.
- A mirror or a test server: any base URL with the same layout. `CINDER_BASE_URL` stays the
  installer's per-run override; `install.json` `base_url` / `channel` keep what the install chose,
  and `launcher.json` `update_base` overrides it for the launcher's own checks (testing). There is
  no environment variable for the launcher: shortcuts and Discord start it, where none would be set.
- Without a saved base (installs by `CinderInstaller.exe`, which saves none, or an
  install that saved the old placeholder `https://cinder.example/dl`) the Windows launcher uses
  `DEFAULT_BASE`. Only a build made with no default at all (`DEFAULT_BASE = None`) checks nothing.
  The installed version is `app\version.txt` (both installers write it), else the Apps & Features
  `DisplayVersion`; `CinderInstaller.exe`'s own copy in `app\` (its uninstaller) is kept across
  updates.

Files are fetched relative to the manifest's URL. If the host redirects the manifest (to storage
or a CDN, possibly under a URL without the file name), the last URL of the redirect chain that
still ends in `/manifest.json` is used, so the other files never resolve against a CDN URL. The
updater does not use GitHub's `releases/latest/download` layout (flat assets) or its API.

**CinderInstaller.exe** looks for a newer release on GitHub each time it opens to install (`installer/newest.h`,
`launcher/newest.py`), because somebody may open one that is months old:

1. A thread reads the first lines of `releases/latest/download/manifest.txt`. It takes the version from it and
   nothing else, and only as plain `a.b.c`. That list isn't checked yet, so the version only decides what the
   button says. No answer within 4 seconds, no internet or no release: the window stays as it is and says nothing.
2. Is that version above the installer's own and not below the installed Cinder? Then the button says
   **Get Cinder 0.33.0**. It also repairs an installed 0.33.0: an update leaves the older installer in `Cinder\app`.
   **Install this one**, next to the installer's own version, installs what it brought along.
3. After the click the installer unpacks its own Cinder.exe into a new temp folder and runs `--fetch-installer`.
   That checks the signature of the release's `manifest.json`, that its version is the one on the button and passes
   the same two comparisons, and the new installer's size and SHA-256. Without a pinned key it takes nothing.
4. The installer opens the download so that nobody else can write to it, checks the SHA-256 once more, and starts
   it while it is still held open. It keeps the chosen channel. Then it closes its window, waits for the new installer
   to end, and deletes what it downloaded. The copy in `Cinder\app` doesn't wait, because the new installer replaces
   that folder. Then the download stays in the temp folder.

It never installs a Cinder that is older than the installed one, and says so. To go back, uninstall Cinder first.
The installed version is the one in `app\version.txt`, as for the updater. It is compared on the click, and once more
after the watcher and an update in progress were stopped, right before `app` is replaced: closing Discord is just what
a waiting update waits for.
If anything goes wrong, one line says why and the button is back to the version in the file, unless that is older than the
installed Cinder. Uninstalling never goes online.

GitHub has the same signed list as `/dl`. Its `url`s are those of the `/dl` tree, so the installer asks for its
file by name, from the same release. `make_manifest.py --flat` would make a second list with other `url`s, which
needs its own signature, so releases don't use it.

## Checks

1. HTTPS only, redirects only to HTTPS. Every request goes through `patcher/net.py`: on Windows the system
   itself checks the server's certificate (truststore), because Python's own check fails on a new PC, where
   the root certificate isn't in the Windows store yet. The check is never switched off. (`file:` and local folders only with
   `CINDER_ALLOW_LOCAL=1`, which the launcher reads as the installers do; the installers also
   allow them in a dry run).
2. The manifest must be schema 1, name `cinder`, and newer than what is installed. A signature never runs
   out, so an old release that is offered again still has a good one: only the version keeps it out. The
   launcher compares when it checks and once more before it installs. The installers refuse an older release
   too, with `-Update` and `-CheckUpdate` (they change nothing) as well as by hand (they stop). To go back,
   uninstall Cinder, then install the older release; the settings stay. On Linux the manifest's `systems` must also name
   `linux`: the same key signs the releases of every system, and Linux has its own address.
3. Every file: size and SHA-256 from the manifest, checked after the download and before
   anything is unpacked. A mismatch deletes the file, and the check runs again at the next
   interval.
4. Builds with a pinned release key authenticate remote manifests before parsing. The launcher and
   `install.ps1` check the signature of `manifest.json`, `install.sh` that of `manifest.txt`. The
   launcher does it itself, the two scripts leave it to OpenSSH's `ssh-keygen` (8.1 or newer). Without that,
   `install.ps1` checks it with .NET's own numbers, and `install.sh` with python3 on Linux. When there is
   nothing to check it with, they stop. A release that was downloaded with another key, or before there was one, is downloaded
   again. "What a signature proves" below has the limits.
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
  "state": "staged",
  "current": "0.14.0+abc1234",
  "latest": "0.15.0",
  "latest_build": "0.15.0+def5678",
  "notes": "...",
  "notes_url": "https://github.com/cindermod/cinder/releases/tag/v0.15.0",
  "checked": "2026-12-19T10:00:00Z",
  "checked_at": 1797645600,
  "error": null,
  "wanted": true,
  "restart": true,
  "attempts": {"version": "0.15.0", "count": 1},
  "retry_after": 1797650000,
  "applying": {"version": "0.15.0", "from": "0.14.0+abc1234", "at": "...", "swapped": true},
  "rollback_tries": 1,
  "rollback_after": 1797645660,
  "confirm": true,
  "last": {"version": "0.15.0", "discord": "2.0.7", "result": "ok|retry|rolled-back|not-installed", "why": "...", "at": "..."}
}
```

- `checked_at`: the last check as a Unix time (the interval and the page's "stale" test use it).
- `wanted`: the user asked for this release (the Updater page, or the watcher's question while
  Cinder is paused); in `notify` mode nothing is downloaded or installed without it.
- `wanted_for`: what a yes was for: `{"version", "build"}` from the Updater page and its notices
  (the release they showed), `{"version", "build", "discord"}` from the watcher's question. In
  notify mode `wanted` counts only while this matches the release `update.json` names, exactly
  its build (and the Discord build when it names one; while Cinder is paused for the installed
  Discord build, a yes must name it). It is tested after every check, and a yes from this round's
  request after that round's check (the first one, too). A wish without it (left by an older
  Cinder) or for another release or build is dropped: the page shows the new offer and the user
  asks again (or is asked again, while paused). A stage counts only for the exact build `latest_build` names (at the check, the
  ready test and the hand-off); a stage of another build of the same version is staged again.
- `asked`: what the watcher last asked about while paused, in the same shape (one question per
  release, build and Discord build, also when the answer was no).
- `restart`: the user chose Restart; the watcher installs as soon as Discord closes and starts
  it again. Dropped when nothing is staged or updates are `off`.
- `attempts`, `retry_after`: tries of one release, and when the next may start.
- `applying`: what the applier is doing (kept until it finishes); `rollback_tries` /
  `rollback_after`: the backoff for finishing a cut-short install.
- `confirm`: set by a successful install; the next good start of Discord (90 s) deletes
  `app.prev`, only if `last` is that install and no install is under way.

| state | meaning | what the user sees |
|---|---|---|
| `idle` | up to date (or never checked) | Updater page: "Cinder 0.14.0 is up to date (checked 10:00)" |
| `checking` | reading the manifest | spinner on the page |
| `available` | a newer release exists; mode `notify`, or not downloaded yet | in `notify` a notice: "Cinder 0.15.0 is available" with Update now |
| `downloading` | files are being fetched and checked | page shows progress |
| `staged` | downloaded and verified into `updates/<version>/`; waits until Discord with Cinder is closed, or for Restart | notice, once for each release: "Cinder 0.15.0 is ready. You don't need to do anything: it installs when you close Discord." with Restart now |
| `applying` | the applier holds `update.lock` and swaps and patches | nothing (Discord is closed). When Discord opens after it, or somebody opens Discord meanwhile, a small window says "Cinder is putting in its update", and Discord opens with Cinder when it is done. While an installer is at work instead, Discord starts without Cinder this once, with a note saying why |
| `rollback-pending` | a failed install could not put the previous release back yet (a file in use) | a watcher round starts the staged copy to finish it (after 1 minute, again after 1 minute, then every 30 minutes); checks and installs wait meanwhile; `app` is never missing |
| `failed` | a check or download failed; `error` says why; tried again after 30 minutes, unless updates are `off` | page shows the error |

`last` records the result of the most recent install. A failed patch always rolls back; what
happens next depends on why it failed:

- The new launcher's `--build-only` exits 2: the patcher itself recorded these inputs (Discord,
  runtime, patcher, settings) as failed. `last.result` is `rolled-back` with `last.discord` the
  Discord build, and that release is not offered again for that Discord build. A new Discord
  build (or a newer release) offers it again.
- Exit 8: Discord was opened meanwhile and runs from the old build, or Windows refused to have
  `launcher.json` read, so nothing was built. `last.result` is `retry` and the
  release stays staged, but this is not one of the 3 tries below. It goes in when Discord closes. When
  Discord isn't running any more by then, or something else uses the old build, it is tried again after
  30 minutes, and after 5 such results in a row every 6 hours. Every time is in `launcher.log`.
- Any other failure (exit 1: other files in use, out of memory; a patch over 30 minutes is killed):
  `last.result` is `retry`, the release stays staged and is tried again after 30 minutes. After 3
  tries it is given up like the case above.
- The applier copy dying at once (antivirus, a broken download): the watcher keeps running (it
  exits only if the copy is still alive after 10 s) and tries again after 30 minutes, also after a
  Restart (Discord is started again at once, the update goes in at a later close). After 3 tries
  the release is given up for that Discord build with `last.result` `not-installed` (it never got
  in, so the page does not say it could not patch Discord).

**Windows update settings** (`updates` in `launcher.json`)

- **Automatically update** (`auto`) is the default. It looks for a release about every six hours, downloads it in the
  background and installs it when Discord with Cinder is closed. A notice says once that it is ready. **Restart now** in it
  installs at once; nothing needs to be done otherwise.
- **Notify** (`notify`) looks as often, but downloads nothing by itself. In **Plugins → Updater**,
  **Check for Updates** looks for a release. **Update now** approves the displayed version
  and build for download. Once ready, close Discord with Cinder or choose **Restart** to install.
  A valid signature doesn't change that. While Cinder is paused, regular Discord has no Updater page. A separate window asks
  **Install Cinder [version] now?** A **Yes** applies only to the displayed release, its build
  and the Discord build shown. **No** leaves Cinder paused. Run the installer to update later.
- **Off** (`off`) stops automatic checks for new versions and blocks installation through the Updater page. The watcher
  still reads the release's list every 6 hours, to see whether this Discord build is known not to work (`stop_when_bad`).
  Manual checks and PowerShell’s `-Update` still work.

What counts when nobody chose:

- Without `updates` in the file it is automatic (`mode_now` in `launcher/updater.py`). Nothing but the switch on the Updater page
  and an editor writes it there, so a `notify` or `off` is somebody's choice and stays.
- While Cinder is paused for the installed Discord build, the default asks in the separate window, as Notify does. Only an `auto` that
  is in the file installs then without a question.
- A value nobody knows counts as `notify`, and so does a `launcher.json` that is damaged: it may have said that, or `off`. The
  installers write `notify` into the new file when they replace a damaged one. Settings that can't be read right now mean that
  nothing is installed.
- Whoever had Cinder before this was the default is told once: "Cinder now updates by itself. You can change that in Plugins → Updater."

Automatic only means that nobody is asked. The signature, the hashes, the versions of Discord a release lists, the wait after a try that
failed and the limit of 3 tries are the same in every mode. Cinder doesn't look at whether the connection is metered or the PC runs
on battery.

**Requests**: the runtime cannot install anything itself (it runs inside Discord). The Updater
page writes `<data dir>/update-request.json` (`{"action": "check" | "install" | "restart", "at": ...}`,
with `"version"` and `"build"` of the release shown for install and restart), which the watcher
reads within a few seconds: it renames the file to a name of its own first (atomic), so a request
written meanwhile is kept for the next round. In notify mode an install or restart that names no
release installs nothing and only starts a check. `restart` means: install now, Discord is about to
close; the runtime then closes Discord, and the launcher starts it again when the update is done.
A `restart` or `install` left over when nothing newer is available or staged is dropped at the
next check, so it cannot keep the watcher busy.

## Applying an update, and rolling back

The order is fixed, and each step can fail without leaving the user without Discord:

1. **Stage** while Discord is running. The Windows watcher checks the downloads in
   `updates/.new-<version>/`, unpacks them and records every app file and `install.ps1`
   in `staged.json`. When the installed launcher, its libraries, file list and script match the
   signed manifest, the watcher downloads only the runtime DLL. It copies the matching files
   into a fresh stage and checks the complete result against the signed hashes and build stamp.
   A changed launcher (including a rebuilt version resource), changed script or older manifest
   still needs the full download. Both paths use the same swap and rollback.
   It saves the receipt's SHA-256 in `update.json` and publishes the folder as
   `updates/<version>/`. The stage lock keeps cleanup away until publication finishes. If that is
   cut short, the next start first puts the folder the receipt names (or a complete one, when that
   one is gone) in its place, and only then deletes the others. While `update.json` is there but
   can't be read (a scanner holds it), nothing is deleted, installed or written over: the next round
   reads it again. A broken one counts as a failed check, and a new check writes it again.
   These local checks detect changes after download. They do not authenticate the publisher.
2. **Wait** for Discord to close. When that never happened before Windows was shut down, the next start of Cinder puts the
   release in first, as Restart does, and Discord opens after it, also when it fails (`install_before_start`, one try for a
   release in 30 minutes). A small window says so while it takes longer. Before launching the staged app and again before installing,
   Windows checks the receipt, the installed files to be copied and that the update is newer.
   It checks the copy before moving the existing app. An interrupted manifest check can resume
   an eligible download with its original approval. A damaged or older-format download needs
   a fresh check and download. If the installed watcher predates these checks, run the latest
   Cinder installer once. Set `min_updater` on releases that require this format so earlier
   watchers offer that installer up front.
3. **Swap**: the new app goes in as `app.new` and is renamed into place; the old one is kept as
   `app.prev` (not deleted). A swap cut short (power loss) is finished or undone at the next start
   of the installer or the applier: `app` missing and `app.prev` present means put `app.prev` back.
   `install.ps1` does that first thing on every run (`App-Leftovers`, before it reads the installed
   version), also for its own swap's `app.old`, which it prefers (it is the newer one); not while
   the applier holds `update.lock`. Between the two renames there is no `app`, and the
   shortcuts and `discord://` point into it. For that moment, and only then, the
   applier keeps a `RunOnce` entry of the current user (`CinderUpdate`, `CinderUpdate-ptb`,
   `CinderUpdate-canary`; no admin rights) that starts the downloaded copy with `--if-missing`. See
   "Cut short between the renames" below.
   Right before the renames, here and when a release goes back, the applier waits up to 30 seconds for a
   `Cinder.exe` that is still starting from the folder, as it reads its code from there while it starts (right after
   Windows started that can take 10 seconds). With `app` missing it is 10, as a click then waits for `app`.
4. **Patch**: the new launcher builds the current Discord (`launcher.json` `paused` is lifted
   first when the release lists that build, and put back on a rollback). The patcher (#94, not the
   updater) builds into `phoenix-<ver>.partial` and swaps it in only when it is complete, so a
   failed build does not overwrite the good one (its record goes to
   `phoenix-<ver>/build.failed.json`).
5. **Confirm**: the build is usable (`check_build`). The next start of Discord is the second
   check: it must survive its first 90 seconds (crash detection, below).
6. **Roll back** when 4 or 5 fails: `app.prev` back into place, its build is still there and
   still current for it, the watcher of the old release is started again, `last.result` is
   `rolled-back` or `retry` (above), and the user is told once (notice or window). When `app.prev`
   cannot be renamed back, the new `app` is put back in place (state `rollback-pending`, finished
   by a later round), and as a last resort `app.prev` is copied: `app` is never left missing, and a
   watcher is always started at the end, whatever failed.
7. **Interrupted**: the applier holds `update.lock` and records `applying` (with whether the swap
   happened) before it swaps. When the next start of Discord finds the new release in `app` and it
   opens Discord, the update is recorded as finished; when it cannot prepare Discord, the previous release is put
   back at once and opens Discord. Otherwise a watcher that finds `applying` or `rollback-pending` with nobody
   holding the lock (the applier was killed, the power went) starts the staged copy with
   `--roll-back`, which puts the previous release back and keeps the update staged. That never happens while
   Discord with Cinder is open. When `app`
   already holds the release the install started from (`applying.from`: killed after the
   rollback, before it was recorded), it is recorded as rolled back without another try; a swap
   not yet recorded as such (`app.prev` there, `app` not the old release) is rolled back. While
   either state is recorded, nothing is checked, staged or installed, and requests are dropped. If
   the stage was deleted meanwhile, the state stays `rollback-pending` with an error saying to run
   the installer (the watcher runs from `app` and cannot put `app.prev` back itself).

**Cut short between the renames** (the power went, or the applier was killed). At the next sign-in
Windows removes the `RunOnce` entry and runs its command once. The downloaded copy puts `app.prev`
back under `update.lock` and records the install as cut short: it is tried again when Discord closes, 30 minutes
later or more, without another question. Discord is not opened, and the watcher ends again while Discord is closed.

- The entry only ever names a download that has just matched its receipt. If it cannot be written
  (a policy, an antivirus, a path that makes the command longer than Windows' 260 characters), the
  update goes on without it, as it did before there was one.
- With `app` there, `--if-missing` touches nothing. So an entry that stayed behind cannot bring an
  old release back, whatever was installed since. The next watcher from `app` and both uninstallers
  also remove it. If the download is gone, Windows finds nothing to start.
- The entry is flushed to the disk before the first rename, and the copied files before both; it is
  removed once the renames are on the disk. Otherwise a power cut could keep the renames and lose
  what they rely on.
- Before the next sign-in (only possible when the applier was killed and Windows runs on): Windows
  follows the rename, so a shortcut to `app\Cinder.exe` starts `app.prev\Cinder.exe`. That one starts
  the downloaded copy, which puts `app` back and starts Discord. Where Windows does not find it
  (another file system, a `discord://` link), the shortcut or link does nothing useful until the next
  sign-in; stock Discord's own `Discord.exe` works, and so does running the installer again.
  Windows can also write `app.prev` into the shortcut that was clicked. `shortcut.open_app_again`
  makes such a shortcut open `app\Cinder.exe` again. In Replace mode this includes renamed shortcuts
  and existing shortcuts in Startup that the installer recorded and backed up. Their arguments stay
  the same. If one cannot be read or changed, Cinder names it and keeps the previous copy.
- Why not a small starter outside `app` that everything points at: it would move every registered
  path of every install, be one more unsigned program, and need an update of its own. The entry
  exists for a moment during an update and changes nothing else.

`app.prev` and the previous build are deleted only after the new release has started Discord
successfully once.

Files in `app` that aren't Cinder's (not in `cinder-files.txt`, which comes with every release) are never deleted. They
stay in `app.prev` as long as a rollback may need it. Then Cinder's own files in it go, and the folder with the rest is
renamed to `kept-files\<date>`, beside `app`. Without such files nothing is kept and no `kept-files` is made, however often
Cinder updates. (When somebody deleted or damaged the list, Cinder keeps what it can't tell apart.) The Updater page and `launcher.log` name the folder. The installers do the same with the `app` they replace, and
name it at the end. Nothing of Cinder's deletes `kept-files`, an uninstall neither. When a program has a file in there open,
the folder stays where it is, the page and the installers say so, and the next update or install tries again.

## When Cinder cannot run a Discord build

On Windows, **Open Discord without Cinder** starts Discord's own new desktop app.
If it shows **No Access**, open [Discord in your browser](https://discord.com/app).
You can also use the classic Discord app if you already have it. Cinder does not
open the browser or start a second app for you.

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
not a crash: a second start of the same Discord hands its link to the first one and exits. (On Windows the regular
Discord doesn't take over a start of the one with Cinder: with Replace, Cinder asks first, else both are open.) A kill from outside
(Windows: Task Manager / Stop-Process `0xFFFFFFFF`, Ctrl+C `0xC000013A`) is neither a crash nor a
good run. Still running after 90 seconds, or any other non-crash exit, clears the count. At two
crashes in a row the user is asked: Yes starts stock Discord now and on later starts until
Discord or Cinder updates; No clears the count and starts Cinder again.
Discord on Windows sometimes closes right after its start; Cinder opens it again. That is when it ends
with `0xC0000409` within 90 seconds and no other Discord of that build is open. It happens up to three times per start and isn't counted;
when it closes after that too, that counts as above, and at the first such count a window says that Discord stays closed
(`STAYS_CLOSED` in `launcher/cinder.py`).

**Failed builds.** Only a failure the patcher itself recorded (`build.json`, or
`build.failed.json` next to a kept good build, with status failed and the current Discord,
runtime, patcher and settings) is remembered, so the next start does not rescan for minutes to
fail the same way. Files in use, an exception (out of memory, disk full, antivirus locks),
missing dependencies or an unfinished run leave no record and are simply retried.

**The previous build** (Windows). When Cinder changed, Discord didn't and the new build fails, the build
made before is usually still there, with the runtime it was made for. The question then has three answers:
Discord with that build, Discord without Cinder, or nothing. It is offered only when it is whole, was made
from exactly this Discord and with the same access setting, and did not crash at start twice. If it is only
left in a `phoenix-<ver>.old-*` backup, it gets its name back first. For a recorded failure the answer is
kept (`failed`, `previous` or `stock`) until Discord or Cinder changes. A start with it says nothing about
the installed release: `app.prev` stays.

**A way back.** While Discord falls back, each fallback start says "Discord started without
Cinder: <why>" once a session (at most once a day), and there is a "Cinder (try again)" entry
(Windows: Start Menu, `Cinder.exe --retry`) that forgets the failures and crashes and starts with
Cinder; it goes away once Cinder runs again. The record lives in `launcher-state.json`
(`crashes`, `failed`, `told`), written under a lock and atomically; a broken file is read as
empty, never as a reason not to start Discord.

**Entry points while falling back.** When Cinder itself starts stock Discord (paused build,
fallback), stock re-registers `discord://` to itself. Cinder notes that it started stock
(`launcher-state.json` `stock_started`: its process id and start time), and 90 seconds later it takes
the handler back from stock too (not only from a Cinder build), so links keep going through Cinder,
which knows to start stock while it has to. Once that Discord has ended the note goes, and a stock
Discord the user starts keeps the handler.

## Windows

- **Launcher** (`launcher/cinder.py`, frozen as `Cinder.exe`): crash detection and the failed-build
  memo; fallback as above. The progress window has an "Open Discord without Cinder now" button
  (patching goes on in the background and is used at the next start). The check of a new Discord version
  that a start does itself when no watcher runs has the same window. So has the download of a newer Discord, when the
  one Cinder downloaded is too old to work: the new one is opened then, and there is no such button, as it would open the old one. A second start that finds
  another one busy says at once that Cinder is already getting Discord ready, in one waiting window
  with the same button; further starts bring that window to the front, leave their link with it and
  end. Every start of Discord goes through `open_discord`: one at a time (`open.lock`), and none when
  Discord already runs because another start opened it. A start that fails counts for nothing, so the
  next one opens Discord. Windows can hold the first start of a new `Discord.exe` for minutes while it checks the file.
  After 3 seconds a window says so, until Discord shows its own window or ends. When the look at the build before it takes
  longer than 2 seconds, as right after Windows started, the same window comes then and stays. A click meanwhile brings that window to
  the front, leaves its link and ends. Closing the window only hides it, and a click brings it back. A start that hangs longer than 5 minutes
  (`starting_at` in `launcher-state.json`) holds nobody up any more: the next click has the waiting window with its button.
- **Watcher** (`Cinder.exe --watch`, starts with Discord, ends about 2 minutes after it closed): every 2 minutes (new Discord
  builds), plus updates: a check every 6 hours (and on request), stage, apply when no Cinder Discord runs (a few seconds after it closed).
  The launcher and the runtime start it. In Replace mode it also looks at each `Discord.lnk` that Cinder took over
  (`install.json` `takeover`), and at the one in the Start menu's Programs folder: Discord makes that one when it starts and there is none,
  also after the install, or writes over the one that Cinder made (`takeover\start-menu.lnk` is Discord's then).
  That one only when it starts the Discord in `%LOCALAPPDATA%\Discord` and the Start menu is in `%APPDATA%`: the uninstall looks nowhere else.
  When the file of one changed (`launcher-state.json` `shortcuts` has the SHA-256) and it starts Discord itself, it
  opens Cinder again and keeps its icon; Discord's file is saved beside the original in `takeover\`, and goes when the icon is given back.
  The new icon is made there too and then put in place whole (when the icon is on another drive than Cinder: from a copy beside it). One that points anywhere else
  stays; one the user pointed at Discord doesn't, as nothing tells it from Discord's (Alongside is for that). A click that finds the regular Discord open does the same, once Discord is in front.
- **Applier**: the app folder cannot be swapped by a process running from it (PyInstaller keeps
  `app\Cinder.exe` and its DLLs open). The watcher unpacks the new release into
  `updates\<version>\app\`, starts that copy as `Cinder.exe --apply-update <version>`, and exits
  if that copy is still running 10 s later.
  The applier waits for the old watcher to end, swaps `app`, runs the new `app\Cinder.exe
  --build-only`, then starts `app\Cinder.exe --watch` (or rolls back and starts the old one). It
  also updates `install.json` `version`, the Apps & Features `DisplayVersion` and the saved
  `install.ps1`.
- **Install script**: `-Update` keeps working by hand (and a fresh install removes `app.prev` and
  `update.json`, so no old rollback state applies to it). Run by the watcher (`-CheckUpdate -Gui`)
  it never installs Cinder. When a release supports the new Discord build: if the installed Cinder
  supports it too, `paused` / the pin are cleared; if only the new release does, Cinder stays
  paused for that build (unless a pin keeps an older build) and `update-request.json` asks the
  launcher's updater to check; it then asks the user (a window) whether to install the release,
  which lifts the pause once it is in (with updates
  `off` nothing installs it, so a window says why Cinder stays paused: the watcher runs the script
  hidden). It records the
  build, and updates a Phoenix that Cinder installed itself (a new folder the watcher then
  patches). Uninstall also closes an applier running from `updates\`. `CinderInstaller.exe`'s install
  resets the self-update's files like `-Update`.
- **Uninstall**: both uninstallers remove the same files (`$CinderFiles` / `$CinderDirs` in
  `install.ps1`, `kOurFiles` / `kOurDirs` in `installer.cpp`; `launcher/tests/test_uninstall_lists.py`
  compares them and checks that every file the launcher keeps is listed). Settings, plugins, themes,
  `launcher.log` and `cindercore.log` stay, `launcher.json` (a pause, the choices about updates and "No Access") doesn't, and the
  uninstall says so; "purge" removes them too, also by name (`$CinderData`,
  `kOurData`). There is no "everything else": what Cinder does not know stays, and the message names it
  (`map-signing`, a developer's signing key from `tools/mapkey.py`, lives there too). A link goes itself,
  never what it points at. `takeover` goes only when it is empty, and a downloaded Phoenix without
  whatever else is in its folder. Without a full `LOCALAPPDATA` nothing is done.
- **Uninstall gives back first, and deletes only then.** For an install made by `install.ps1`,
  `CinderInstaller.exe` runs the saved script's `-Uninstall`: `install.json` knows how Discord's
  shortcuts and `discord://` were. A broken, incomplete or missing record is not "nothing to do": both
  uninstallers also look at Discord's shortcuts and `discord://` themselves, and what still opens Cinder
  starts Discord's own exe again. A shortcut that cannot be read is not known to be Cinder's: it is left
  alone and stays in the record. When something cannot be given back (that, a write-protected shortcut,
  a backup that is no whole shortcut, or no backup and no Discord), nothing is deleted, and the message says what is left to do. The script
  then exits with 3, and the GUI stops at any exit code but 0. A record that cannot be read is kept as `install.json.broken` when an install
  replaces it.
- **Stale stages**: at watcher start, stages no state points at are deleted.
- **Notify**: the runtime shows the update notice in Discord (below). Outside Discord (stock while
  paused or falling back) the launcher's window is the only message, once per cause.

## Linux

Linux never patches Phoenix (LD_PRELOAD plus a per-build scan), so a
Discord update cannot break the install, only change what the scan finds. The launcher sees a new
build by its stamp, runs `install.sh --check-update --gui`, rescans, and starts plain Discord on a
failed scan or an unloadable runtime (#86). The `.deb` "cinder-setup" (#89) runs
`install.sh --window` from its menu entry on first use.

[Discord's own package](install.md#discords-own-linux-package) updates Phoenix itself, into a new folder each time
(`patcher/linux_official.py`). With it the stamp also has the build that `install-state/phoenix.toml` names, with that
binary's `stat`. When they change, `linux.py --scan-only` writes the launcher for the new build and exits with 3
before any scan, and the launcher runs again, so that a pause for the new build counts at once. The Discord that
runs isn't touched. A restart from inside Discord, also one that goes to the new build or through the package's
launcher, is meant to come back through Cinder's launcher (`runtime/platform/linux/relaunch.cpp`; tested with
stand-ins, not seen with a real update yet).

When Discord is gone and only the search finds another one, `linux.py --scan-only` writes nothing and exits with 8: a
notification names the folder and `cinder --phoenix <folder>`, and nothing of it is started
([which Phoenix](install.md#what-each-system-gets-today)).

Crash detection and the failed-scan memo (work plan 2) are in the launcher script
(`patcher/linux.py` `LAUNCHER`): Phoenix runs as the script's child instead of the final `exec`
(its exit status comes back; Ctrl+C becomes a SIGTERM, since a background child ignores SIGINT; a
SIGTERM or SIGHUP to the script goes on to it only when it still runs 3 s later: at a logout Discord
gets the signal itself, and a second one makes it drop a text that was typed last), and how it ended goes to `linux.py --exited STAMP RC SECS` when it
was within 90 s and not 0, or when there is a count to clear. A crash is a crash signal (SIGSEGV,
SIGABRT, SIGBUS, SIGILL, SIGFPE, SIGTRAP, SIGSYS) or a Rust panic's 101; SIGTERM, SIGINT, SIGHUP
and SIGKILL are ended from outside. A second start that only hands its link to the open Discord ends with 0 and changes no
count: it ended within 3 s, or a Discord that was open before it holds Discord's `app.lock`. The key is the launcher's stamp (`stat` of Phoenix and the
runtime), so a Discord or Cinder update starts counting anew. `launcher-state.json` holds `crashes`
and `failed` (a `ScanFailed`: cinder-scan hung, exited with an error or wrote something unreadable;
the scanner killed, missing or not runnable, and a runtime the system cannot load, are not
remembered). What a start that ended leads to is one table, `decide` in `patcher/linux_crash.py`:

- 2 crashes in a row: Discord starts again at once with `CINDER_SAFE_MODE=crashed`, which is safe mode: the
  runtime loads, but no user plugin, no theme, and of the built-in plugins only those Cinder needs
  (`cinder_broken_needed_plugin`: Settings, Updater, NoTrack). `cinder --safe` asks for the same (`CINDER_SAFE_MODE=asked`). Nothing is
  written to the settings. A start in safe mode that lasts leaves the count one below the limit.
- a crash in safe mode: `linux.py` writes `runtime/stock` (the stamp and why), which
  the script reads without Python: Discord starts without Cinder, with one notification a day
  (`runtime/told`), until the stamp changes or `cinder --retry` deletes both. A new Discord that crashes at its start with no
  way back (`"crashed"` in `discord.json`) may not open without Cinder either. So the script stays there and looks: after
  10 seconds it says that Discord started without Cinder, and after an error `linux.py --exited-without` says that this Discord
  doesn't work, and the look for another one begins at once.
- 2 crashes in a row while something new is on trial (`launcher-state.json` "trial"): it is undone
  instead, once. That is a Cinder release (`linux_update.take_back`, below) or a patch map that came in
  without an update (`linux_maps.drop`, [patch-maps.md](patch-maps.md#stale-maps)). The trial ends with the first start, plugins and
  all, that lasts 90 seconds. If it can't be undone, the first two points apply.

There is no question
as on Windows (notify-send cannot ask); `cinder --status` shows it. Each start without Cinder
(paused, a failed scan, the fallback) also runs `linux.py --relink` in the background, which for
2 minutes puts Cinder's `discord://` handler entry back whenever stock Discord rewrites it.
It stops when Cinder is uninstalled, and waits while an uninstall runs (a lock on the data folder).
Nothing of Cinder's stays beside such a Discord, as the script becomes Discord (`exec`). So a release that helps is looked for
at the next start, not while this Discord runs, and goes in at the start after that.

Cinder's own updates (`patcher/linux_update.py`, for a release install only: the one-line
installer's, `install.sh` saved in the data folder, no checkout in `linux.json`). The same
`update.json`, `update-request.json`, `launcher.json` "updates"/"update_base", modes, manifest
fields and give-up rules as Windows: the generic half is `launcher/updater.py`, which the bundle
carries as `patcher/updater.py`. There is no watcher, so the launcher script does both halves:

- Checks, downloads, installs and recovery share `update.lock`. A restart uses the selected
  build even if the next check is overdue. A busy `cinder --update-now` reports a queued
  request and exits with status 1. It can only report a current version after checking.
- The bundle's `VERSION` must match the complete build ID. Before install, Cinder rechecks
  every unpacked file and `install.sh` against the inventory in `staged.json`. Its digest
  lives in `update.json`. Missing or changed files clear Ready and trigger a fresh check.
  This detects local damage. Release authenticity still depends on the manifest.
- If a crash left `app/` missing, the launcher uses the previous copy of the CLI to restore
  the app under the same lock before running any checks.
- check and stage: `linux.py --update-check` in the background (Discord is not held up) when
  `update.json` is older than 6 hours or a request is waiting. After a check that failed or was cut short it is 25 minutes (the
  updater sets the file's time back): the launcher looks at each start and every 30 minutes while Discord runs. A downloaded release stays `staged` during a check
  (`"looking": true`), so the next start installs it also when the check was cut short. Mode "auto" (or an "install"
  request, or `cinder --update-now`) downloads `cinder-linux-x86_64.tar.gz` and `install.sh` into
  `updates/<version>/`, checks size and SHA-256, unpacks the bundle there (refusing links and
  paths outside), `staged.json` last. Mode "notify" says a new release once with
  notify-send (once per build). `cinder --updates auto|notify|off` sets the mode, and `cinder --updates` alone says which one it is.
- `cinder --update-now` with updates off: that release is downloaded and goes in at the next start all the same (`update.json`
  "wanted" is `"off"` then), and updates stay off. A yes from before they were turned off doesn't count. The command ends with 1
  when it got no release and Cinder isn't up to date.
- **which mode counts** (`mode_now` in `patcher/linux_update.py`, and the same in `updates_mode` of `install.sh` and `update_mode` of
  `runtime/core/updater_native.cpp`): automatic when nobody chose anything, also while Cinder is paused for a Discord build. A
  `notify` or `off` in `launcher.json` stays. A value nobody knows counts as `notify`, and so does a file that is damaged,
  can't be read or is a link to nowhere: it may have said `notify` or `off`. Automatic only means that nobody is asked: the
  signature, the hashes, the build IDs, the versions of Discord a release lists and the limit of 3 tries are the same in every
  mode. Cinder never closes Discord or starts it again for an update nobody clicked on.
- exactly the build: a stage counts only for the release and build `update.json` names
  (`latest`, `latest_build`; `staged.json` "build"), so a release published again under the same
  version with another build is downloaded again, and nothing else is installed. Also with a
  signed release, in mode "notify" a yes (an "install" or "restart" request, `cinder
  --update-now`) is for one release and build only (`update.json` "wanted_for"): the one the
  request names (`version` and `build`: the Updater page and `install.sh --check-update` send the
  ones they showed), or for `cinder --update-now` (no screen; its request says `"newest": true`)
  the one that round's check finds, which it prints. An "install" or "restart" request that names
  no release is a yes to nothing: a check may have changed `update.json` since the page showed it.
  A newer release or another build drops the yes and is said again; nothing goes in until it is
  asked for. The check, the stage and the install each test this.
- apply: `linux.py --apply-staged` in the foreground, before the pause and the scan, while no
  Discord runs (a start that only hands a link to a running Discord leaves it). Under
  `update.lock`, `app` goes aside as `app.prev` and `linux.json` as `linux.json.prev`; the staged
  bundle's own `linux.py --install` puts in its app, launcher and menu entries and scans Discord
  with it. On success install.conf `version` and the saved `install.sh` are the new release's (so
  `install.sh --check-update` does not install it again), a pause the new release lifts goes, and
  the launcher starts again from its new script (exit 6). `app.prev` stays until the next update.
  A notification says that Cinder is updating before anything moves, and another one what came of it. The start waits for this, so
  it has a limit: after 3 minutes the install is stopped with everything it started, and counts as failed. It needs no network.
- a full disk: without room for the release nothing is downloaded, and one that is downloaded waits without costing a try.
  `cinder --status` says how much is missing.
- a release that calls the installed Discord `bad` isn't offered for it, with one exception: when Cinder renews this Discord and the
  release lists another one that needs a newer Cinder than the installed one. Then it goes in first, and that Discord after it.
- a pause (`paused`, for a Discord build) doesn't keep a downloaded release out: a newer Cinder is what ends most pauses. The pause goes
  only when the release that went in lists this Discord build as working, or lets builds run that it doesn't list. A build that the
  release calls `bad` stays paused.
- roll back: an install that fails (its exit status, a scan that fails, the wrong app/VERSION, 3 minutes without an end)
  puts `app.prev`, `linux.json`, the version in `install.conf` and the old launcher and menu entries back; the release is tried
  again after 30 minutes, 3 times, then given up for this Discord build (a notification and `cinder --status` say
  so). `--restart-for VERSION BUILD` (what a Restart button showed) tries at once, but only when
  that is exactly the staged release, looked at under `update.lock`. An install cut short (`update.json` "applying", `update.lock` free) is put back at the
  next start the same way. The app that failed (`app.failed`) goes then too.
- after a power cut: a file is written beside the old one under a name of its own, and takes its place only when it is on the
  disk (`whole` in `patcher/keep.py`). One that never got its place, and the notes that the launcher's helpers leave when they are
  killed, are deleted by the background check a day later.
- take back: a release that goes in over one that ran is on trial. After the first crash one notification says to open Discord
  again and what happens if it crashes once more (`"told"` in the trial, so it comes once for each update). If Discord crashes twice in a
  row, the release before it comes back the same way (`app.prev`, `linux.json`, launcher and menu
  entries; the saved `install.sh` stays the newer one), and Discord starts with it at once. `update.json` `last` is
  `"rolled-back"` with `"crashed": true`, and the release is given up until a newer one or another
  Discord build comes. `cinder --status`, a notification and the Updater page say so. An update installed by a Cinder
  that doesn't have this yet can't be taken back: it leaves no trial.
- the launcher's `install.sh --check-update --gui` (a new Discord build) no longer installs a
  newer release on such an install: a build this Cinder supports lifts a pause and is rescanned,
  the release left to the updater's mode; a build that needs the newer release pauses Cinder and
  writes an "install" request for that release and build (none with updates off), as
  `install.ps1 -Gui` does. When updates are automatic a notification says that the newer Cinder is downloaded now and goes in at
  the next start. In mode "notify" it asks first: only a
  yes writes the request; no, or no window to ask with, leaves Cinder paused and says how to
  update (`cinder --update-now`). By hand
  (`install.sh --check-update`, `--update`) it installs as before.
- a fresh install (`install.sh`, `install-linux.sh`) clears `update.json`, `updates/` and
  `app.prev`; `--uninstall` removes them. A rollback removes `runtime/stamp`, so the next start
  scans with the old release again.

- the Updater page (runtime/core/updater_native.cpp): Check for Updates and Update now write
  `update-request.json` and start one `linux.py --update-check` (one round at a time, under
  `update.lock`); Restart starts a helper (without Cinder's preload) that waits for Discord
  to close, runs `linux.py --apply-staged --after-pid PID --restart-for VERSION BUILD` (the release
  the button showed), then the launcher (`$CINDER_LAUNCHER`), so
  Discord comes back with the new release, or with the old one if the install failed. What both say
  goes into `launcher.log` the way the launcher writes it: cleaned by `buildinfo.py`, never through a
  link. When that log can't be written, the update goes on without it.

### A new Discord

Discord stops every build of its new app 14 days after it was made, and nothing updates a copy that lies outside Discord's
own install. `patcher/linux_discord.py` warns, and renews the copy `install.sh` downloaded (`install.conf` `phoenix_owned`, with its
`.cinder-phoenix` marker, not a link, and the one Cinder starts). Any other Discord only gets the warning.

- **When it ends**: the app compares the clock with a date its build left in the binary, in the string
  `discord-desktop-phoenix@<release><packaged, ms><commit><built, s>`. Cinder reads the same number, else the date in
  `-dev.<YYYYMMDDhhmmss>.g<commit>`. Without either it says nothing, and goes by the day of the download.
- **Discord's own install never ends**: the app doesn't look at the date when its program is in `phoenix-<version>` in a folder
  named `discord`, `discordptb` or `discordcanary`, and Discord updates it there. Cinder then shows no date and no warning.
  Cinder's download never goes into such a folder: it is renewed instead.
- **The look** runs with `linux.py --update-check`: every 6 hours at a start and while Discord runs, and at every start
  once the build has ended (`runtime/discord-end`). `discord.json` is the state, `discord.lock` its lock. After an update from a
  Cinder without this look, the first one also reads the release's list of tested builds, however new the last check is.
- **A wrong clock**: Discord compares with this computer's clock too, so the warning is right even when the clock isn't. Once it is
  set right, times and files from the future don't count: Cinder looks, asks and warns as usual. When the new build has ended by that
  clock too, Cinder says so, and doesn't download it again until the clock says otherwise.
- **Which build**: one a release was tested with (`compat.json` of the newest signed manifest, `cinder` not newer than the
  installed one, more than 3 days left) as soon as there is one; in `auto`, where nobody is asked, once the installed one has 7 days
  or less left, so that a new Cinder release doesn't mean a new Discord each time. Else Discord's newest of the same channel, but only when
  the installed one has 3 days or less left, has ended, is `bad` or crashes at its start. Never one that is `bad`, needs a newer Cinder or was refused
  by this Cinder's scan. One exception: once the installed one has ended, a build is taken although Cinder doesn't find all the functions
  it requires in it (`"less"` in `discord.json`, also when an earlier look refused it for that), as `cinder --update` does. Cinder says
  what is off in it. Before the end such a build is refused. One that is broken, that the scan fails on, that needs something
  this system lacks or that crashed at its start is refused after the end too.
- **The mode** is the one of Cinder's own updates, `cinder --updates`: `auto`, the default, doesn't ask; `notify` asks in a window
  (zenity, kdialog) before the download, once a day; `off` asks Discord nothing and only warns, also after the end, and a Discord that was ready
  doesn't go in any more. The question is about the download: one that is ready still goes in after a change to `notify`. Without a window to ask in, a notification names `cinder --update`.
- **What it says when nobody was asked**: that a new Discord is ready, why Cinder got it, when it goes in and how to be asked
  before the next one; then, at the start that puts it in, which one took the place of which. When the installed one has ended already, it
  also says before the download that a new one is on its way, since that Discord can't connect.
- **Download**: `.<name>.cinder-next*` beside the app, on the same disk. A download that was cut short goes on where it stopped. The
  SHA-256 from Discord's answer has to fit. Then it is unpacked, scanned (everything Cinder requires has to be found, unless the installed one has ended) and marked
  ready. Until then the installed app isn't touched. After a failure the unpacked files go. The package stays for the next try, unless
  the disk is full or the package itself is at fault (wrong SHA-256, can't be read): then it goes, and that build isn't downloaded
  again for 6 hours, also not at a start. Discord's servers see the same `User-Agent` as from `install.sh`'s curl.
- **How much, when and how often**: a package is about 340 MB, and a build lasts 14 days, so this is about 340 MB every one to two
  weeks. The download runs in the background and holds up no start. One that nobody asked for begins when Discord has run for a minute,
  unless the installed one has ended or doesn't open at all. Four times the package's size has to be free on that disk. The same build is never downloaded whole again
  and again: a second time at the next look, a third time after a day, and then every 3 days (`whole` in `discord.json`, written before a
  download begins). The rest of a download that was cut short doesn't count.
- **Metered connections**: Cinder can't tell whether a connection is metered, neither for its own releases nor for Discord. On one,
  `cinder --updates notify` makes it ask before each download.
- **The swap** is `linux.py --discord-start`, before the start's own checks, while no program runs from the app's folder: two renames, the old
  app stays aside as `.<name>.cinder-old`. A start after a power cut between them finishes the swap or puts the old one back, also when
  `discord.json` knows nothing of a swap.
- **Windows** (`tell`): "A new Discord is ready" comes as a window once the installed one has ended, because that one shows only its own page.
  It isn't said at the start that puts the new one in, there is only one at a time, and the swap, an install and an uninstall close it.
- **The old one goes** as the installer deletes one: only what the download put there (`.cinder-phoenix-files`, which a renewal writes
  too) and is still the same. What else is in the folder stays in `<name>.kept` beside the app, and a notification says so.
- **The way back**: until the new one has run for 90 seconds, two errors in a row right after its start put the old one back. After the
  first one a notification says to open Discord again and what happens if it closes once more. This
  Cinder then doesn't take that build again. Both are in `discord.json` before the first rename (`"swapping"` without `"ready"`), so
  the next start finishes a way back that was cut short, also without a network, and the installer doesn't take that build either.
  `install.sh` keeps the old one for as long (`way_back`), also when it can't read `discord.json`. An uninstall deletes it. A quit that got stuck and was ended for it (exit code 142) is no such error. The one that
  crashed goes as an old one does, so files of yours in its folder stay in `<name>.kept`. What can't be moved at that moment waits as
  `.<name>.cinder-failed` (a second one as `-2`) for the next look in the background, or for the uninstall. When that look can't move it
  either, a notification names the folder, once. The first Cinder for Linux called it `.<name>.cinder-next.bad`: that one is treated
  the same.
- **A new one from `cinder --update`** or the installer has the same way back when it takes the place of the app that Cinder downloaded.
  `install.sh` writes the swap into `discord.json` before its renames (`swap_note`), and the next start puts the new one on trial. When the
  one there is still on trial itself, the one before it stays, also when that build is put in again by hand. One that crashes too, has
  ended or has no program any more is no way back, nor is the one there when it is the same build: it goes at once. So the old one's 1 GB stays on the disk until the new one has run for 90 seconds.
- **`cinder --update` and a refused build**: `install.sh` asks the installed Cinder which builds it refuses (`left_out`), keeps the
  Discord that is there and says why. A build that crashed with another Cinder is left to the look in the background, which has the way
  back (with updates off the command takes it). Once the Discord that is there has ended, nothing is left out: one that crashes only with
  Cinder opens without it. When the one that is there crashes, only others that do are left out. The installer's menu always lists a
  refused one, for whoever wants it. As long as `cinder --update` would leave it out, the warning and `cinder --status` don't name that
  command.
- **No way back**: when the old one has ended or is gone, or there was none, and the one there crashes with plugins off too, `discord.json` names it
  (`"crashed"`). The next start looks for another build right away, as for one that is `bad`, and `cinder --update` does as well.
  `cinder --status` says that it closes right after its start. A run of 90 seconds or another Cinder ends that. The
  same goes for a build that crashed before and was put in again by hand. A run of another copy (`cinder --phoenix`) doesn't.

**On Windows** the watcher does this (`launcher/cinder.py` `look_for_discord`, `launcher/discord_end.py`), also with `"updates": "off"`.
Cinder's copy lies in `builds`, so it ends after 14 days for everybody, also when Discord's own app is the one that was copied.

- **When it ends**: the same date in the binary, else the day Discord signed it, counted a day earlier. The file has some 570 MB,
  so the watcher reads it, once for each version. A start only reads it when the signature says that the end may be here.
- **The new one**: whoever has Discord's own app gets it from 5 days before the end, in the background and without a question.
  `install.ps1 -CheckUpdate` downloads it from Discord's server into `Cinder\phoenix`, only when Cinder supports it. Discord's own folder is
  never changed. Once all of it is there, the launcher puts `.cinder-renewed` into that folder and uses it (`renewed_source`). `source`
  in `launcher.json` stays unset, and `own_app` says that the folder only stands in for Discord's own app. That one is used again as
  soon as it is as new. Discord without Cinder is always Discord's own app.
- **A Discord that Cinder downloaded** is renewed as before: in the background, with a question when Cinder doesn't support the new one.
- **It goes in** with the next start of Discord, as the newest version always does. Nothing closes Discord.
- **What the user sees**: `discord-end.json` holds the version that is open, its end, the day and time as Windows writes them for this user, whether
  a newer one is ready and why there is none. The Updater page has a line about it, and from 5 days before the end there is a notice,
  clearer in the last 2 days. **Update now** writes `discord-request.json` with `get`. **Restart now** writes `restart`: the watcher
  answers with `go`, the runtime closes Discord, and the watcher opens the new version.
- **After the end** a start gets the new one first, with a window. When Cinder doesn't support it yet, or it can't be downloaded, Cinder offers
  Discord's own app without Cinder. That answer counts until there is a newer version for Cinder; "Open it anyway" for a day.
- **Tries**: the look is every 6 hours, every hour once it has ended. After the third failed download in a row it is a day, or an hour once it has ended.
  Times from the future don't count. A new version that has ended by a wrong clock as well is not downloaded again.

## macOS

The same state file and modes. `cinder_mac.py` already builds into `.partial` and renames; the
applier is `Cinder Installer.app`'s CLI (`--install --yes`), run by the LaunchAgent while Discord
with Cinder is not running. Crash detection needs the pid from `open -n` (`open -W` in a
background thread, or `pgrep` on the copy's path) and the same 90 second window.

## The Updater page and notices

Vencord's Updater tab has: the current version and repository, "Check for updates", automatic
update and notify toggles, the list of changes, "Update" and "Restart". Cinder's:

- **Page** (**User Settings → Cinder Settings → Plugins → Updater**): the version of Cinder and Discord, the state from
  `update.json` and `last`, how the last update went. The button fits the state: **Check for Updates**, **Update now** when
  a release is available, **Restart** (beside **Check for Updates**) when it is ready to go in. Below are `notes` with a link to `notes_url` (**Full
  changelog**) and the switch **Automatically update**: on is `auto`, off is `notify`. The page can't choose `off`. When
  updates are off, it says so and the switch can't be used.
- **On builds where native settings pages are off**: the same information comes as
  a notice (`@api/Notices`, the bar at the top of the window) when a release is available or
  staged, with "Update now" or "Restart now", and a toast after an update went in or was
  rolled back. Where the bar can't be used it is a system notification. A click on that never closes Discord, and the text says what
  it does instead. The bar has room for one button, so the changelog is on the page, and the notice says so. The notices come where there is
  a page, too, but never during a voice call in this Discord: then one comes at the next look after it, every 10 minutes. `launcher.log` and `update.json` hold the details for bug reports.
- The runtime only reads `update.json` and writes `update-request.json` (atomically) and the mode
  in `launcher.json`: small native functions (`__native.updateInfo()`,
  `__native.updateRequest(action, version?, build?)`, `__native.updateSetMode(mode)`, `__native.updateQuit(version?, build?)`, and for a new Discord `__native.discordRequest(action)` and
  `__native.discordQuit()`), the
  rest is a JS plugin.

## Work plan (one PR each)

1. This document.
2. Launcher: crash-loop fallback, failed-build memo, `discord://` taken back from stock Cinder
   started (Windows).
3. Patcher: a failed rebuild keeps the last good build.
4. Watcher: take back `Discord.lnk` files that the regular Discord rewrote (Replace mode).
5. Release layout for GitHub (`make_manifest.py --flat`, `notes`, `notes_url`) and the
   interrupted-swap recovery in `install.ps1`.
6. Self-update: check, stage, applier with rollback, modes, requests (Windows launcher).
7. Runtime: `updateInfo` / `updateRequest` and the Updater plugin (page where settings pages
   work, notice and toast elsewhere).

Done on Windows: 1-7 (#90, #93, #94, #96, #102, #108, #130). On Linux 2, 6 and 7 are done too, with the
same files and states. macOS is paused.

## Testing

Everything above is tested without touching the system: the launcher's decisions with temp
folders and fake processes (`launcher/tests`), the installers with fixtures and dry runs
(`install/tests`), and a release served from a local folder with `CINDER_ALLOW_LOCAL=1`. What
needs a real machine (in the sandbox or on a spare PC, never on someone's main one): a crash at
start (a runtime built to crash), Discord's own host update rewriting the shortcuts, and an update
applied while Discord with Cinder is open.

## What a signature proves

That whoever holds Cinder's private release key signed exactly this manifest. The manifest has the SHA-256 of
every file that the installers and updates use, so nobody who only controls the download server or the way to it can change a
file unnoticed. It also has the one of the `cinder-setup` package, for whoever compares it by hand: no installer does. This
protects:

- the updates of an installed Cinder: the launcher (and `linux.py`) already has the public key;
- `install.ps1` and `install.sh` from a place you trust: the copy an install saved, the `cinder-setup` package,
  a checkout.

It doesn't protect:

- the first install with the one-line command. `install.ps1` and `install.sh` come from the same server as the
  release. Whoever controls that server can give out a script without the check, or with another key. There,
  HTTPS and the server are all there is. The same goes for `CinderInstaller.exe` from that server. One that you
  already have checks the newer one it downloads.
- against an old release. Its signature stays good. Nothing that is installed goes to a lower version, but a new
  install can't know that there is a newer one, and a server can hide a new release from everybody.
- when the private key is stolen. Then only a new key helps, and people have to install again by hand to get it.
