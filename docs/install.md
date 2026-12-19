# One-line installers

`install/install.sh` (Linux and macOS, POSIX sh) and `install/install.ps1` (Windows PowerShell 5.1 and
PowerShell 7) install Cinder from a release on a web server. They show what they found, ask a few
questions (or take the defaults), then run the install as a live step list.

```
curl -fsSL https://cinder.inimi.dev/dl/install.sh | sh
irm https://cinder.inimi.dev/dl/install.ps1 | iex
```

`https://cinder.inimi.dev/dl` is the release host. The base URL is one variable: `CINDER_BASE_URL` at the
top of each script (also read from the environment). Everything comes from there: `manifest.txt` /
`manifest.json`, the release files and the scripts themselves.

## No terminal: cinder-setup.deb (Debian, Ubuntu)

A browser drops the exec bit on what it downloads, so a script or program needs a terminal before it
can run. A `.deb` doesn't: a double click opens it in the desktop's software app (GNOME Software, App
Center), and Install there asks for the password the usual way. `make_manifest.py --out` writes
`cinder-setup_<version>_all.deb` into every release with a Linux build (`install/linux-pkg/make_deb.py`,
pure Python, the same bytes for the same inputs).

The package holds no Cinder. It adds a "Cinder" app-menu entry (`dev.inimi.Cinder.desktop`, an icon,
`/usr/bin/cinder-setup`) and a copy of `install.sh`. Its Depends bring what the installer needs
(`python3`, `python3-venv`, `curl | wget`, `tar`, `zenity`), so the installer never has to ask for
sudo. It has no maintainer scripts: nothing runs as root besides dpkg unpacking the files.

- **First click on "Cinder":** `install.sh --window` installs Cinder for this user, the same install
  as the one-line installer:
  - a small "Checking for the newest Cinder..." window while the release list is fetched;
  - one question window: "Install Cinder <release>?", what Cinder will do (with the Discord version
    it downloads, if any), the access-gate note, and which Cinder Setup installs which release;
  - a progress window with the whole step list (done ✓, current ▸, still to come ·). Under the current
    step it shows the download progress or the scan's live "Locating <function> (n of N)";
  - the result: the found count, how to open Discord, and an "Open Discord" (or "Open Cinder") button.
  - Any error shows a window with the message and the log's path.
  - One installer at a time: a second click while it runs only says "Cinder is already being
    installed" (a `flock` on `$XDG_RUNTIME_DIR/cinder-setup.lock`).
- **Later clicks:** `~/.local/bin/cinder`, Discord with Cinder.
- In alongside mode the per-user `dev.inimi.Cinder.desktop` takes this entry's place.
- Removing the package removes the entry only. `cinder --uninstall` removes a user's Cinder, and
  the entry goes back to installing it.

`cinder --uninstall` (and `--purge`) of an install made by the script runs the saved
`<data>/install.sh --uninstall [--purge]`, as `cinder --update` runs its `--update`. It removes the
same things as the script, including the Phoenix the script downloaded (asked; the default is to
remove it). `linux.py`'s own uninstall deletes `install.conf`, the only record of that Phoenix. A
checkout install (`install-linux.sh`) still uses `linux.py`'s uninstall, which names a downloaded
Phoenix it leaves behind. install.sh sets `CINDER_INSTALLER=1` when it runs `linux.py --uninstall`
itself, so the handoff does not loop.

zenity refuses non-ASCII arguments under a C/POSIX locale, so outside a UTF-8 locale the windows run
under `C.UTF-8`. `install/linux-pkg/*` is checked out with LF (`.gitattributes`), and `make_deb.py`
refuses a CRLF script or `.desktop`. Fedora (`.rpm`) and Arch (AUR) packages would follow the same pattern; neither
exists yet.

## What each system gets today

| os-arch          | release files                                                     | how it installs |
|------------------|-------------------------------------------------------------------|-----------------|
| windows-x86_64   | `cinder-windows-x86_64.zip` (Cinder.exe, PyInstaller one-folder, VERSION), `vpcore-windows-x86_64.dll`, optional `CinderInstaller-windows-x86_64.exe` | like CinderInstaller.exe: `%LOCALAPPDATA%\Cinder\app`, shortcuts, Apps & Features entry, sign-in watcher, first patch |
| linux-x86_64     | `cinder-linux-x86_64.tar.gz` (libcinder.so, patcher/*.py, VERSION) | `patcher/linux.py --install --runtime ...`; needs python3 3.9+ with venv on the machine (the scanner) |
| macos-arm64      | `CinderInstaller-macos-arm64.zip` (Cinder Installer.app)          | runs the app's CLI: `CinderInstaller --install --yes --takeover/--no-takeover` |
| windows-aarch64, linux-aarch64, macos-x86_64 | none | "Cinder <version> has no build for <os-arch> yet" |

Which Phoenix (Linux): `install.sh` and `linux.py` (which the launcher runs when the Phoenix it knows
is gone) take the first of these that holds one:
1. `--phoenix`;
2. `$CINDER_PHOENIX`;
3. the last install: `linux.json`'s `"phoenix"`, then `install.conf`'s. `install.sh` reads a
   `linux.json` path only when JSON did not escape it (a quote, a backslash, not ASCII), so for
   such a path it goes on to `install.conf`'s;
4. the folder the script downloads Phoenix to (`--dir`, `install.conf` `phoenix_owned`, else
   `~/.local/opt/cinder-phoenix`);
5. a search of `~/Applications`, `~/.local/share`, `~/.local/opt`, `~/opt`, `~/Downloads`, `/opt`
   and `~`, two folders deep, and of the official Discord app (below) while it is set to Phoenix. It
   takes the newest binary by modification time in whole seconds, and on a tie the one whose real
   path sorts first bytewise.

Any of these that names a build of the official app is followed to the build its `phoenix.toml`
names for the next start.

The tests run both sides on the same layouts: `make_fixtures.py several_phoenix`, used by `run_sh.sh`
and `test_linux_install.py`. `test_linux_official.py` covers the official app on its own
(`make_fixtures.py official_discord`).

### The official Discord app (Linux)

Discord's own Linux app (Arch's `discord` package 1:1.0.174 and later, seen December 2026) can run
Phoenix. Cinder only reads its files and never edits Discord's config. This is the layout it
expects:

- `/usr/bin/discord` starts `/usr/share/discord/discord`, an ELF launcher (`launcher.conf`:
  `channel = "stable"`, `executable = "Discord"`). The launcher starts Phoenix only when
  `~/.config/discord/launcher_settings.toml` says `distribution = "phoenix"`. Otherwise it starts
  the Electron app (`app-<ver>/Discord`).
- Each Phoenix build gets its own folder, `~/.config/discord/phoenix-<ver>/`. It holds
  `bin/discord-phoenix` (the binary Cinder starts and scans), `lib/discord-phoenix/`, `share/doc/`,
  `discord-packaging.json` (`runtime_executable` names `Discord`) and `Discord`, a sh wrapper that
  runs `bin/discord-phoenix`.
- `~/.config/discord/install-state/phoenix.toml` has `next = "<ver>"`, the build the next start
  runs. `~/.config/discord/phoenix/` is the data folder that every build shares.
- An update unpacks `phoenix-<new>/` next to the old folder, which stays, and then rewrites `next`.

What Cinder does with it:

- **Finding the build.** It takes the build `next` names when that folder holds the binary.
  Otherwise it takes the newest complete `phoenix-<ver>` by version (2.0.101989 comes after
  2.0.99999). A missing `phoenix.toml`, one that is not UTF-8, or one that names a folder outside
  `~/.config/discord` falls back the same way.
- **Electron selected.** When `launcher_settings.toml` does not select Phoenix (or is missing), the
  search skips the official builds. An install on one of them stops with: "the official Discord app
  is set to the Electron client; Cinder needs Phoenix", naming the file to change. With no other
  Phoenix, the search gives the same message instead of "no Phoenix install found".
- **Noticing an update.** The launcher's stamp includes `phoenix.toml` (the launcher script's
  `state=` line). When that file changes, the next start leaves the fast path. `install.sh
  --check-update` follows `next` to the new build, so its question and a pause are about the new
  build, and the `paused` file names the new binary. `linux.py --scan-only` then rewrites the
  launcher for the new build and has it run again before anything is scanned. A paused build
  therefore starts without Cinder and is never scanned. Any other build is scanned once and
  started with Cinder.
- **The update-pending window.** An update applies only when Discord fully restarts. Until then the
  old `phoenix-<old>/bin/discord-phoenix` keeps running, with the Cinder it started with. Starts in
  between go to the new build, which should hand off to the running one through Phoenix's
  single-instance lock. This handoff was seen with Discord's own launcher. Nobody has checked it yet
  for a start through Cinder's launcher, with `LD_PRELOAD` set. During that window:
  - Cinder never touches the old folder.
  - The runtime copy and the symbol map Cinder writes for the new build do not affect the running
    process. The map is read at start, and the runtime is replaced by a rename, so the loaded file
    stays.
  - `cinder --status` shows the new build "(from the next start)" and the running one as "running
    yes, the older build <ver>". Before the next start it also says "update installed: <ver>".
    Phoenix's log comes from the running build, so an "expired" in it is reported for the older
    build. It is not reported for the new one.
  - `cinder --doctor` names the running older build.
  - `cinder --uninstall` asks you to quit Discord while any official build runs.
  - A restart from inside Discord (Ctrl+R) goes through Cinder's launcher, so it should start the
    new build. Nobody has checked that on an official install yet.
- **Desktop entries.** These stay under Phoenix's own id, `com.discord.libdiscord`. That is the
  `<id>.url-handler.desktop` the runtime puts back whenever Phoenix rewrites it. Nobody has yet
  checked on a real install that the official build writes its handler under the same id. The
  official package's own `discord.desktop` menu entry still starts Discord without Cinder.

On Linux without a prebuilt bundle the script points at the source build (`install-linux.sh` in a
clone). The architecture comes from the Phoenix binary when there is one (ELF `e_machine`, Mach-O via
`file`, PE machine field), else `uname -m` / `PROCESSOR_ARCHITECTURE` (`PROCESSOR_ARCHITEW6432` under
WOW64); on macOS `sysctl hw.optional.arm64` sees through Rosetta.

## Options

| install.sh | install.ps1 | |
|---|---|---|
| (none) | (none) | install. install.sh asks one question ("Install Cinder?"), plus an offer to install missing prerequisites on Linux; it picks the tested Phoenix build (a menu only with `--channel` or `--verbose`) and, on Linux, the mode (see Modes). install.ps1 asks one question too: it takes the tested (pinned) Phoenix build if the release supports it, else the newest supported one (a menu only with `-Channel` or `-Detailed`)
 and Replace mode (or the last install's mode; a menu only with `-Detailed`) |
| `--update` | `-Update` | newest release, no questions; a Phoenix the script installed moves to the newest supported build (install.sh), or to the pinned build when that is newer than it (install.ps1: never to a build the release was not tested with) |
| `--repair` | `-Repair` | reinstall the current release (keeps the mode unless `--mode` / `-Mode` switches it). install.ps1 keeps the Phoenix that is there: only `-Update` (to a newer pinned build) or `-Channel` downloads another. With no Phoenix there it downloads the pinned build and says so in one line first |

| `--uninstall [--purge] [--keep-phoenix]` | `-Uninstall [-Purge] [-KeepPhoenix]` | remove Cinder and put back everything it changed |
| `--check-update [--gui]` | `-CheckUpdate [-Gui]` | the Discord update gate (below) |
| `--window` | | Linux: install in windows (zenity), no terminal: see "No terminal: cinder-setup.deb" |
| `--mode replace\|alongside` | `-Mode Replace\|Alongside` | see Modes |
| `--phoenix PATH` | `-Phoenix PATH` | this Phoenix install (Linux: stops when PATH holds no Phoenix) |
| `--channel stable\|ptb\|canary` | `-Channel ...` | offer Discord's latest build of this channel (install.ps1: also the default in its menu and with `-Yes`; nothing is downloaded when that is the build Cinder already installed) |
| `--dir DIR` | `-Dir DIR` | where a downloaded Phoenix goes (default `~/.local/opt/cinder-phoenix`, `%LOCALAPPDATA%\Cinder\phoenix`; macOS always `~/Applications`, where Cinder.app looks); later updates keep using the folder |
| | `-Gate Open\|Leave`, `-Desktop` | Windows: the access-gate patch, a desktop shortcut |
| `--yes`, `--verbose`, `--dry-run`, `--no-color` | `-Yes`, `-Verbose`, `-DryRun`, `-NoColor` | no questions / every command / change nothing / plain |
| | `-Detailed` | Windows: the detail on screen (what was found, the plan, the build and mode menus, the scan's missing ids, SHA-256) with the live step list kept; `-Verbose` includes it. It always goes to `install.log` |

Passing flags through a pipe: `curl -fsSL .../install.sh | sh -s -- --mode alongside` and
`& ([scriptblock]::Create((irm .../install.ps1))) -Mode Alongside`. install.ps1 runs in its own module
scope, so `irm | iex` leaves no functions, variables, strict mode or error preference behind and never
closes the PowerShell window (the result is in `$LASTEXITCODE`).

Without a terminal (`NO_COLOR`, output redirected, CI) both print plain lines and take the defaults.
Menus read the keyboard from `/dev/tty` (sh) or `[Console]::ReadKey` (ps1), so they work under
`curl | sh`. Every run's log goes on the end of `install.log` in the Cinder folder, under a header
line with the time, the flags and how it ended (`install.log.1` holds older runs once it passes
1 MB); a failed step also prints where it is. A finished uninstall removes it with the rest. A dry
run keeps only its own log, in the temp folder (`cinder-install-dry-run.log`, or `CINDER_TEST_LOG`).

The step that scans Discord shows which of Discord's functions Cinder looks for and finds. A
headline names how many and in which parts of Discord ("Looking for 205 Discord functions:
widgets, chat, menus, settings, ..."), the line under the steps names the one being looked for,
and the last 8 found scroll under it, each with its id and address:

```
    Locating the form field's text (78 of 205)
    Looking for 205 Discord functions: widgets, chat, menus, settings, live events, ...
      ✓ the dropdown widget (ui_select_new) at 0x140323d46
      ✓ the form field's text (ui_field_state_text) at 0x1403741cd
```

At the end the list gives way to one line: install.sh says "Cinder works with this version of
Discord (found 203 of 205 functions)", or "Some of Cinder's features are off on this version of
Discord" when a required one is missing (then `cinder --status` has the details). With `--verbose` /
`-Verbose` the summary names the missing ids and every function is printed. Without Unicode the marks are `+` and `x`. The records come from the patcher
(`patcher/progress_text.py`, `ScanReport`), one tab-separated line each in `progress-detail.txt` next
to `progress.txt` (whose single `<percent>\t<text>` line the installer windows read is unchanged):

| record | fields |
|---|---|
| `scan` | total, groups (comma-separated), reused 0/1 |
| `look` | i (from 1), total, id, description |
| `found` | id, address (RVA, hex), description |
| `missing` | id, `optional` or `required`, description, why |
| `done` | found, total, optional ids, required ids |

An empty field is `-` (a shell `read` would merge empty tab-separated fields). Missing functions
are reported at the end of the scan: a finder's miss can still turn up later through its callers.
With `--verbose`, after the scan the list gives way to "found N of M Discord functions" and the
optional and required ones missing, wrapped to the terminal's width over at most 4 lines (then "... and K more"; the full
list is in `install.log`). The same line twice in a row shows once.
install.ps1 shows that summary with `-Detailed` / `-Verbose` only. By default it is one line:
"Cinder works with this version of Discord (found 203 of 205 functions)", or "! Some of Cinder's
features are off on this version of Discord" with the count and where the details are (`install.log`)
when a required one is missing. The live list and the "Locating ..." line are the same either way.
The same list goes to the launcher's log, and `build.json` gets a `scan` entry (counts, each
function's address, every missing one with why).

## Modes

install.sh on Linux picks the mode itself (no question; `--mode` overrides, and a reinstall keeps
the last one): **alongside** when a regular Discord app is installed (a `discord`, `discord-ptb`,
`discord-canary`, Flatpak `com.discordapp.Discord` or Snap menu entry that is not Cinder's), so the
Discord the user has keeps opening as before (it may be the only one Discord lets them into, see the
access gate); **replace** otherwise, and always when the user already runs a Phoenix the script did not
download. macOS still asks ("Open Cinder when you open Discord?").

- **Replace Discord** (default): opening Discord opens Cinder.
  - Windows: every `Discord.lnk` in the Start Menu (also `Discord Inc\`), on the desktop and pinned to
    the taskbar that starts stock Discord is backed up to `%LOCALAPPDATA%\Cinder\takeover\` and
    pointed at `Cinder.exe` (keeping Discord's icon); `HKCU\Software\Classes\discord\shell\open\command`
    becomes `"Cinder.exe" -- --url -- "%1"` and its `DefaultIcon` `"Cinder.exe",0`.
    Discord registers discord:// (command and `DefaultIcon`) to its own exe each time it starts, and
    Cinder's build is a `Discord.exe` under `Cinder\builds`, so the handler drifts to that copy. The
    watcher (`Cinder.exe --watch`, every 2 minutes) puts Cinder's back (`launcher.json`
    `url_handler`/`url_icon`), only over a value that points into `%LOCALAPPDATA%\Cinder`.
  - Linux: `linux.py` writes Discord's own desktop id (menu entry and `discord://` via xdg-mime, old
    entries backed up and restored by linux.py), and the script adds a `~/.local/bin/discord` command
    (an existing one is moved to `backup/bin/` and put back). The command runs the launcher by its
    path in single quotes, so a home folder with a quote, `$` or backtick in it works.
  - macOS: `--takeover`, the existing "Open Cinder when Discord opens" (Dock tile, links, login item).
- **Install alongside**: Cinder is its own app (Windows: "Cinder" in the Start Menu; Linux:
  `dev.inimi.Cinder.desktop`; macOS: Cinder.app in the Dock), stock Discord stays as it is.

Stock Discord files are never modified in either mode. Everything a mode changes is recorded
(Windows `install.json` `takeover`, Linux `installer-undo`) and undone on `--uninstall` and before a
mode switch, each item only while it still points at Cinder (if Discord rewrote it, Discord's version
stays). On Linux a switch undoes the old mode's extras only after `linux.py --install` succeeded, and
every install passes the mode's desktop id (`com.discord.libdiscord` or `none`), so a switch that
failed halfway is put right by running the installer again. A line of `installer-undo` that cannot be
undone (an error, not "Discord rewrote it") stays in the file, and its backup stays in `backup/`, also
with `--purge`; the lines that worked are removed. `install.sh` and `linux.py` undo by the same
rules. A `remove` line deletes a file that still contains its marker, or a link whose own text
contains it (dangling or not). A link to a file with the marker stays: the installer writes files,
never such a link, so someone else made it. A `restore` line moves the backup back only when nothing
is at the target, and a link there (dangling or not) counts as something. A `remove` that fails
also fails the `restore` lines for the same path. `linux_mode` writes the restore of the user's own
`discord` before the remove of Cinder's, and undo runs last line first. Without this rule, the
restore would see Cinder's file still there, drop its line, and leave the user's command only in
`backup/`. When a line fails, the summary says so, naming `installer-undo` and `backup/`. A `--purge`
that cannot delete a file goes on with the rest and names what it kept. On Windows discord:// is handled in both modes: `install.json` `protocol_before` keeps the
handler from before the first install (command, icon, whether there was one), and on a switch, a
repair and `--uninstall` both values go back to it wherever they point into `%LOCALAPPDATA%\Cinder`,
the handler Replace set or the one Cinder's build registered (also in Alongside mode). With no
handler before Cinder the `discord` key is removed.

## Downloading Phoenix

`DOWNLOAD_PHOENIX_ALLOWED=1` (top of each script). When no Phoenix is installed, with `--channel`, or
when a Phoenix the script installed is older than the tested pin, the script offers:

1. the tested pin from our manifest (`discord.<os-arch>.pin` with url, size, SHA-256), and
2. Discord's latest build per channel from
   `https://discord.com/api/updates/distributions/phoenix/manifests/latest?channel=..&platform=win|linux|osx&arch=x64|arm64`
   (`full.url`, `full.package_sha256`, `full.host_version`; size from a HEAD request).

Only `https://<host>.dl2.discordapp.net/distro/phoenix/...` URLs are accepted. The download is its own
step with a progress bar, then size and SHA-256 are checked. A `.distro` is a brotli-compressed tar
whose app is under `files/`, unpacked with `tar --strip-components=1 files` (`tar.exe` on Windows)
after a brotli decoder:
- Linux/macOS: `brotli`, else node's zlib; on Linux (python3 is required there anyway) else Python's
  `brotli` module, python3's own or pip-installed into the scanner's venv (`<data>/venv`; internet once).
  A bare macOS has none of them: `brew install brotli`.
- Windows: .NET BrotliStream (PowerShell 7), else pwsh, `brotli` or node, else the release's own
  `Cinder.exe --expand-brotli IN OUT` (the pip `brotli` module, frozen in). A stock Windows has only
  Windows PowerShell 5.1, so that last one is what most people get: install.ps1 downloads and
  SHA-checks the Cinder zip *before* "Unpack and install Phoenix" (and `-CheckUpdate`'s Phoenix
  update downloads it too, as its own step, when there is no other decoder), unpacks it into the temp
  folder, runs Cinder.exe from there and checks its exit code (stderr goes into the error message).

It goes into a Cinder-owned folder with a `.cinder-phoenix` marker
(version, channel); the scripts replace or remove only folders with that marker and never touch
Discord's own install. On Linux, nothing of Phoenix goes through the temp folder, which is often RAM
(tmpfs), small, and on another filesystem, where the swap would be a copy that a stopped run leaves
half done:
- The package (336 MB for 2.0.101989) is downloaded to a hidden file next to that folder,
  `.<name>.cinder-download`.
- It is unpacked into a hidden folder next to it, `.<name>.cinder-new`, then swapped in by renames
  (the folder to `.old`, the new one in its place). Each rename is checked. When the first fails
  (the folder is a mount point: busy), the step fails, the unpack folder goes, and the old app stays
  as it was. So does a `.old` left from before that cannot be deleted: the rename would move the
  folder inside it. A stop between the two renames puts the old app back before the unpack folder
  is deleted. After a kill (`kill -9`, no cleanup), the next real run does it, and it does so
  before it looks for a Phoenix, which would otherwise find the app at its `.old` path. Only a
  `.old` with Cinder's `.cinder-phoenix` marker is moved back. A package counts as a Phoenix when its binary is found as for an installed one
  (`discord-packaging.json`'s `runtime_executable`, `bin/discord-phoenix`, `bin/DiscordDevelopment`, ...).
- The package is deleted once unpacked. Both are deleted when a step fails or the run is stopped
  (Ctrl-C), and a run that was killed outright leaves them for the next real run to delete.
- A dry run downloads and unpacks in its temp folder only, and leaves such leftovers alone.

Before the download, `install.sh` checks the free space on that folder's filesystem (`df -Pk` on the
nearest folder that exists). It needs room for the package plus the app, about 4 times the package
(the app is about 3 times its size: `PHOENIX_UNPACKED`). With less, it stops before downloading
anything and says how much is needed and free ("Free some space, or pick another folder with
`--dir`"). A dry run says the same as a warning and goes on. The check is skipped when the size is
unknown (no size in the manifest and no `curl` for the HEAD request) or `df` gives nothing.
`--uninstall` asks whether to remove the folder, with any leftovers next to it; Remove is the
default. Without a terminal to ask on (`--yes`, or `cinder --uninstall` from a menu entry or a
script, which with `--force` may run while that Discord does) it keeps the folder, because deleting
it cannot be undone. `--keep-phoenix` always keeps it.

## Discord's access gate

Phoenix shows "No Access" to accounts Discord has not let in.

- Windows: `patcher/phxpatch.py patch_app_access` patches the experiment evaluators. The scripts
  write `"app_access": true` to `launcher.json` when the gate choice is Open; the launcher then
  builds with `app_access="auto"`: where the patch is not ported the build still works and
  `build.json` says `"gate_open": false`. The access-gate-only mode (Sunbird's "access gate only"):
  `Cinder.exe --gate-only`, Start Menu "Cinder (access gate only)", builds into `builds\gate\` with no
  runtime. Status per build is the manifest's `gate` flag; on 2.0.101652 the patch is not ported
  ("read inline on this build"). install.ps1 no longer asks about it or shows it. Before anything is
  installed, it and CinderInstaller.exe say in plain words ("Good to know") that Discord's new app is
  open to some accounts only and shows "No Access" otherwise. install.ps1 adds "On this version of
  Discord, Cinder can't change that" only where it is true (the manifest's `gate` flag for the Phoenix
  build it will run is false, or the gate choice is not Open; otherwise it says nothing either way),
  and says what happens to the regular Discord only when there is one (its

  shortcuts or `%LOCALAPPDATA%\Discord\Update.exe` / `Discord.exe`). CinderInstaller.exe does not look
  the build up and says Cinder "may not be able to change that". `-Gate`, else the last install's
  choice, else Open still decides.
- Linux and macOS: Cinder has no gate code. install.sh says so in plain words before anything is
  downloaded ("Good to know": the new app is open to some accounts only, "No Access" otherwise, and the
  regular Discord keeps working). It shows for every install, also with a Phoenix the user already
  has or names with `--phoenix`: an official build that was never logged in to is just as gated.

## Discord update gate (`--check-update`)

Runs from the launchers when a new Discord build appears (Windows: the sign-in watcher runs
`install.ps1 -CheckUpdate -Gui` once per new unbuilt build; Linux: the `cinder` launcher's slow path
runs `install.sh --check-update --gui`; macOS: `cinder_mac.py` before building a new build), or by
hand. It looks at the installed build, or for a Phoenix the script installed, at what Discord offers.

- Supported (manifest `discord.<os-arch>.builds.<build>` with `cinder <= release`, or `unlisted: try`):
  clears a pause, updates Cinder (and the owned Phoenix) if needed, patches. On Linux/macOS, when
  Cinder needs that update, the pause is cleared only once the update is installed, so a failed
  download leaves it paused.
- Not supported: asks (window with `--gui`: osascript, zenity/kdialog, WinForms; default first):
  1. **Update Discord, pause Cinder until it supports it** (default). Windows `launcher.json`
     `"paused": "<build>"`, Linux/macOS the `paused` file in the Cinder data folder (line 1 the
     build; on Linux line 2 the binary's `stat -Lc '%s %Y %i'`). That file is the only record of a
     pause: the launchers read it at every start, and install.sh reads it too. Scripts before it was
     the only record also wrote a `paused=` line to `install.conf`. That line is ignored (without
     the file the launcher never paused) and dropped at the next write. Entry points stay with
     Cinder; the launchers start stock Discord for the paused build. The next check after a release
     supports it clears the pause and patches.
  2. **Skip this Discord update for now**: a Phoenix the script installed stays where it is. For
     Discord-managed installs on Windows `launcher.json` `"pin"` keeps the last built folder while
     Discord keeps it; on Linux/macOS it is only remembered (`skipped`), see below.
  3. **Update Discord and uninstall Cinder**.

State: `install.conf` and `paused` (sh) / `install.json` + `launcher.json` (ps1) in the Cinder folder. Running the
check again with the same state does nothing new.

On Linux the launcher's scan also checks that the system can load the runtime (`ldd` on
`libcinder.so`). A runtime built for a newer glibc or libstdc++ than the system has (release builds
target Phoenix's floor, GLIBC 2.35: `runtime/tools/build_linux_release.sh`) would stop Phoenix from
starting at all. Instead the scan fails, the launcher shows "Cinder could not start" and starts
Discord without Cinder, and `cinder --status` names what is missing. Nothing is stamped, so the next
start checks again and a fixed runtime (`cinder --update`) is picked up.

How Cinder survives Discord's updates and its own (crash fallback, self-update, rollback) is in
`docs/updater.md`.

## The manifest

`install/make_manifest.py`:

```
python install/make_manifest.py --collect dist/             # gather build outputs under honest names
python install/make_manifest.py --dist dist/ --out out/ [--compat install/compat.json] [--version X] [--build X+sha]
```

`out/` then holds `<version>/<files>`, `install.sh` (LF), `install.ps1` (CRLF, ASCII checked),
`manifest.json`, `manifest.txt` (tab-separated, for sh) and `SHA256SUMS`. Names are
`(cinder|vpcore|CinderInstaller)-(windows|linux|macos)-(x86_64|aarch64|arm64).(zip|dll|exe|tar.gz)`;
an os-arch without files is listed under `missing`.

`manifest.json`: `{schema: 1, name: "cinder", version, build, released, files: [{name, os, arch, role,
size, sha256, url}], missing: [os-arch], discord: {<os-arch>: {pin, unlisted, builds: {<a.b.c>:
{status: ok|partial, cinder: <min version>, gate: bool, url?, sha256?, size?}}}}}`. `discord` comes from
`install/compat.json`: add a build there when it is tested (with `url`/`sha256`/`size` from Discord's
API when it should be offered as the pin), set `unlisted` to `try` to let unknown builds run.

### Publishing a release

See [Releasing](#releasing): `tools/release.py` runs make_manifest.py and makes the GitHub release
assets from the same files.

## Releasing

`tools/release.py` turns the builds into the GitHub release assets and the `/dl` tree that
https://cinder.inimi.dev/dl serves. It publishes nothing: a run makes a DRAFT release at most, and
the draft and the `/dl` upload are published by hand.

1. **Build** every payload from the same commit on main (the version comes from the commit
   titles, so builds of different commits carry different versions). On each machine,
   `python install/make_manifest.py --collect dist/` then gathers the outputs under their asset names.
   - Windows (here): `runtime\build.cmd`, then `python installer\build.py` (needs
     `pip install -r installer/requirements-build.txt`; it stops when a package of it is missing or
     brotli is not frozen into Cinder.exe). Gives `cinder-windows-x86_64.zip`, `vpcore-windows-x86_64.dll` and
     `CinderInstaller-windows-x86_64.exe`.
   - macOS (on a Mac): `bash runtime/platform/mac/build.sh`, then `installer/mac/build.sh`. Gives
     `CinderInstaller-macos-arm64.zip` (the `.zip` build.sh writes next to `CinderInstaller.dmg`; the
     `.dmg` is not a release asset).
   - Linux (from Ray's AI): `sh runtime/tools/build_linux_release.sh` (built for Phoenix's glibc
     floor; `--collect` refuses a `libcinder.so` that needs more). Gives `cinder-linux-x86_64.tar.gz`.
     CI's `linux-runtime` job does the same on every push to main and keeps the bundle as the
     `cinder-linux-x86_64` artifact for 14 days: `gh run download <run id> -n cinder-linux-x86_64`
     (the run of the commit the other builds use).

   Copy the files into one folder outside the checkout on the Windows machine (`../rel/dist` below:
   a draft needs a clean tree). A file can also be added as it is with
   `--asset PATH`, or renamed on the way with `--asset PATH=NAME`
   (`--asset CinderInstaller.zip=CinderInstaller-macos-arm64.zip`). Only the names in the table under
   [What each system gets today](#what-each-system-gets-today) are taken; release.py reads them from
   there.
2. **Compat**: add the Discord builds tested against this release to `install/compat.json`.
   Add `--min-updater X.Y.Z` to the release.py runs below when installed launchers older than
   X.Y.Z must not install this release by themselves (it changes update.json, update-request.json
   or `--apply-update`): they only say a release is out and the user runs the installer
   (docs/updater.md).
3. **Dry run** (the default, no network):

   ```
   python tools/release.py --dist ../rel/dist --out ../rel/dry --dl-out ../rel/dl
   ```

   It prints the plan: version, tag (`v<version>`) and commit; each asset with its size and SHA-256,
   and a MISSING line for each one not given; the `/dl` tree; warnings; the release notes. It writes
   `dry/assets/` (the GitHub assets, the same bytes as in the `/dl` tree, and their `SHA256SUMS`),
   `dry/dl/` (make_manifest.py's release folder), `dry/notes.md` (commit titles since the previous
   `v*` tag, grouped into New, Plugins and Fixed; the first release lists everything) and, with
   `--dl-out`, a copy of the `/dl` tree in `../rel/dl`, ready for rsync. It never rsyncs anything.
4. **Check** before the draft:
   - no MISSING line and no Warnings. Every asset that records its build must say
     `<version>+<this commit>`, not `-dirty`: `VERSION` in the Windows zip (written by `--collect`) and
     in the Linux bundle, `version.txt` (RCDATA 2) in `CinderInstaller-windows-x86_64.exe`, and the
     installer app's `CFBundleShortVersionString` on macOS. A build from another commit or with
     uncommitted changes has to be built again;
   - the notes read well (edit them on the draft if needed);
   - the `/dl` tree installs: `CINDER_BASE_URL=$(cd ../rel/dl && pwd) sh ../rel/dl/install.sh --dry-run`
     (and `..\rel\dl\install.ps1 -DryRun` with `$env:CINDER_BASE_URL`), and on a test machine a real install from
     it with `CINDER_ALLOW_LOCAL=1` (see below).
5. **Draft**, from a clean worktree of main (the everyday checkout has untracked files, which stop a
   draft), into a new out folder:

   ```
   git worktree add ../cinder-release origin/main && cd ../cinder-release
   GITHUB_TOKEN=... python tools/release.py --dist ../rel/dist --out ../rel/draft --draft
   ```

   The token needs Contents read and write on InimicalPart/cinder; it is read from the environment,
   never printed and only sent to api.github.com and uploads.github.com. First it runs
   `git fetch --tags` on origin's default branch, so the notes start at the newest tag. It stops
   before anything is created when:
   - `--version`, `--build`, `CINDER_VERSION` or `CINDER_BUILD_HASH` is given (a draft's version always
     comes from the commit titles), or the version is 0.0.0;
   - `git status` shows changes or untracked files (`--dist`, `--out`, `--dl-out` and the `--asset`
     files excepted) or cannot run;
   - `GITHUB_TOKEN` holds anything but letters, digits and `_`, or `origin` is not exactly
     github.com/InimicalPart/cinder;
   - the commit is not on GitHub or not on the default branch (`origin/main` after the fetch);
   - the tag exists here or on GitHub, or any release or draft (every page) has it;
   - an asset is missing (`--allow-missing` goes ahead without it) or there are warnings.

   Then it creates a DRAFT
   release `v<version>` aimed at the commit, with the notes, uploads every asset and downloads each
   one back to check its size and SHA-256. A mismatch names the file and exits 1: delete the draft on
   GitHub and run it again.
6. **Publish, by hand**:
   - Open the draft on GitHub, look over the files and notes, and publish it. Publishing creates the
     tag `v<version>` on the commit (`git fetch --tags` afterwards, so the next notes start there).
     The website's download buttons use `releases/latest/download/<asset>` and follow it.
   - The one-line installers and Cinder's updater read only the `/dl` tree
     (https://cinder.inimi.dev/dl: `manifest.json` / `manifest.txt` and `<version>/`). Updating from
     GitHub's `releases/latest/download` links is not supported, so a release is not out for
     existing installs until the `/dl` tree is uploaded.
   - Upload the `/dl` tree: `rsync -av ../rel/dl/ <server>:<folder behind https://cinder.inimi.dev/dl>/`
     (the scripts at the root, files under `<version>/`; without `--delete` older version folders stay,
     which is harmless). HTTPS only; the files are not signed and are checked by SHA-256 only.
   - Check it is live: `curl -fsSL https://cinder.inimi.dev/dl/manifest.txt | head -n 3` shows the new
     version, and a one-line install on a test machine goes through.

## Tests (no system changes)

```
python install/tests/make_fixtures.py OUT          # fake release, fake Discord packages and API, fake homes
CINDER_BASE_URL=OUT/release CINDER_FIXTURES=OUT/fixtures CINDER_TEST_OS=linux CINDER_TEST_ARCH=x86_64 \
  CINDER_TEST_HOME=OUT/home-linux-empty sh install/install.sh --dry-run --yes
python install/tests/record.py OUT/run.cast [--at 28] -- sh install/install.sh --dry-run --yes   # asciicast + screen
sh install/tests/run_sh.sh OUT                                                          # every sh scenario
pwsh -File install/tests/run_windows.ps1 -Fixtures OUT [-Shell powershell.exe]          # console runs, screens saved
```

`irm | iex` takes no flags; for a dry run that way set `CINDER_DRY_RUN=1` (and `CINDER_TEST_HOME`).

`--dry-run` downloads (from the fixtures) and verifies for real and unpacks into a temp folder, and
logs every change it would make. `CINDER_TEST_OS`, `CINDER_TEST_ARCH`, `CINDER_TEST_HOME` / `-TestHome`,
`CINDER_TEST_TTY`, `CINDER_TEST_SLOW`, `CINDER_TEST_SCREEN`, `CINDER_TEST_SCREEN_MID` and
`CINDER_TEST_SCAN` (a scan's records to replay in the scan step: `OUT/scan-detail.txt`) and
`CINDER_TEST_WAIT` (seconds of a macOS permission wait in the macOS install step),
`CINDER_TEST_LOG` (where the dry run's log goes), and for install.ps1 `CINDER_TEST_WEB=1` (fixtures
served as file:// URIs through the same web requests a real download makes, not read directly) and
`CINDER_TEST_LNK=1` (shortcuts inside `-TestHome` written for real, so a test reads back their target,
arguments and icon) and `CINDER_TEST_NO_DECODER=1` (no brotli decoder but the last resort:
install.ps1 unpacks with the release's Cinder.exe, which in the fixtures is a small windowed stub
running `launcher/cinder.py --expand-brotli` with the Python that made them; install.sh with Python's
brotli module) only work together with a dry run. `run_windows.ps1` runs both (win-web,
win-lnk): a plain dry run never reaches the https code or a real shortcut, and both broke the first
real install on Windows PowerShell 5.1.
Not covered by them: the arrow-key menus (every test runs with `--yes` or without a terminal), and
real installs on Linux and macOS.

What several files need is kept in one place where they can share code:
- `sha256_file` is `patcher/buildinfo.py`'s; `linux.py` and `install/make_manifest.py` import it.
- `patcher_hash` is one hasher in `buildinfo.py` over two file lists, because each list keys its own
  cache. `linux.py` hashes every patcher module for `symbols-cache.json`. The Windows and macOS
  builds hash `buildinfo.PATCHER_FILES` for `build.json`: the modules their scan runs, which the frozen
  `Cinder.exe` ships. One list would make every install rescan or rebuild once for nothing.
  `test_pkg_hints.py` pins both digests.
- Package hints: `linux.py` `PKGS`/`INSTALL_CMD` is the table. `install.sh` (`pkg_names`, `pkg_cmd`)
  and `install-linux.sh` (`pkgs_for`) are standalone shell, so they keep their own
  copies, and `patcher/tests/test_pkg_hints.py` runs them with each package manager stubbed and
  compares the results.

### A real install from local files (testing only)

`CINDER_ALLOW_LOCAL=1` lets a real (not dry) run take `CINDER_BASE_URL` as a local folder, or a
`file:///` URL, holding a release made by `install/make_manifest.py`. No HTTPS server or
self-signed certificate is needed, and every file is still checked against that folder's
manifest. The installer warns that it is installing from a local folder. This is for testing:
the published scripts never need it.

```
CINDER_ALLOW_LOCAL=1 CINDER_BASE_URL=/path/to/release sh install.sh --yes
$env:CINDER_ALLOW_LOCAL = '1'; $env:CINDER_BASE_URL = 'C:\path\to\release'; .\install.ps1 -Yes
```

A base set by `CINDER_BASE_URL` (a local folder, a test server or a mirror) is used for that run
only. The facts say so ("source: CINDER_BASE_URL, for this run only (not saved)"), and
`install.conf` / `install.json` keep `base_url` empty.

A Cinder installed some other way (the GUI installer on macOS or Windows, `install-linux.sh`) shows
its version with "(not installed by this script)". The version comes from `Cinder.app`'s
Info.plist, `%LOCALAPPDATA%\Cinder\app\version.txt` or `linux.json`.

On Linux the last install wins, by `linux.json`'s `"source"`. `install-linux.sh` from a checkout sets
it and, once its install is saved (a failed one leaves them), deletes the script's saved `install.sh`
and `paused`. Otherwise the launcher would run the
release check at the next Discord or runtime change (with `--dev`, at every rebuild) and install the
release over the checkout. It keeps `install.conf`, the only record of a Phoenix the script
downloaded. The script's install drops `"source"`, so `cinder --update` updates the release and does
not `git pull` an old checkout. While `"source"` is set, the script treats the install as not its
own: `--update` installs the release over it, and `--check-update` leaves it alone.

On macOS the installer's first build goes through Cinder.app. When macOS asks for the
Files & Folders OK, the step's status line says "waiting for macOS permission: click Allow on the
Mac (Files & Folders)" and counts down the 10 minutes Cinder.app waits. Without a terminal it prints
that once. Over ssh someone still has to click Allow on the Mac itself.

## What still needs native work

1. **Access gate on Linux**: hook the app-access experiment evaluators in `libcinder` at startup
   (same experiments as `APP_ACCESS_EXPERIMENTS` in `patcher/phxpatch.py`; locate them in the ELF in
   `patcher/linux.py`'s scan and write their addresses to the symbol map; a runtime hook under
   `runtime/platform/linux/` returns true), plus a gate-only start (load only that hook) so install.sh
   can add a "Cinder (access gate only)" entry.
2. **Access gate on macOS**: the same for the arm64 Mach-O (locator in the mac scanner, hook in the
   mac runtime).
3. **Access gate on Windows 2.0.101652**: `patch_app_access` raises "read inline on this build; not
   ported". It needs a locator for the inlined evaluation in `patcher/phxpatch.py`.
4. **Vetoing a Phoenix self-update** ("skip this update" for Discord-managed installs): Discord's
   updater writes the new `phoenix-<ver>` folder and `install-state/phoenix.toml` (`next = ...`);
   the launcher's `pin` only holds while the old folder exists. A real veto needs a hook in the
   updater path (vpcore on Windows: the function that applies an update / writes `phoenix.toml`,
   skipped while `launcher.json` has a `hold` build; the macOS equivalent in the mac runtime).
5. **CinderInstaller.exe uninstall** (`installer/installer.cpp do_uninstall`) knows nothing about the
   script's takeover. The script points Apps & Features at `install.ps1 -Uninstall`, but running the
   GUI installer afterwards rewrites that entry; `do_uninstall` should run `install.ps1 -Uninstall`
   when `%LOCALAPPDATA%\Cinder\install.json` exists.
6. **Discord re-taking its entry points**: Discord's updater can recreate `Discord.lnk`, and stock
   Discord re-registers `discord://` to itself when it starts. `--repair` takes them over again. The
   watcher only takes discord:// back from a Cinder build (not from stock Discord, which is the user
   starting Discord itself); whether Phoenix on Linux re-registers its xdg handler from Cinder's copy
   is not checked yet.
