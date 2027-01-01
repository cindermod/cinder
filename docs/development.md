# Working on Cinder

Use these instructions to run Cinder from a checkout. For packaged builds, see the
[installer guide](install.md). For plugin work, you can [start with a local test](writing-plugins.md#your-first-plugin)
without a Discord installation.

## Repository tour

| Folder | What lives here |
| --- | --- |
| [launcher](../launcher/) | The everyday launcher. It finds Phoenix, prepares Cinder when needed and starts the client. |
| [patcher](../patcher/) | The tools that identify a Discord build and prepare Cinder’s copy. See [Discord updates](discord-updates.md) for what changes between builds. |
| [runtime](../runtime/) | The native runtime and JavaScript plugin host. On Windows the runtime builds as `cindercore.dll` with C++ and MSVC. |
| [runtime/core](../runtime/core/) | Startup in `vpcore.cpp`, settings, probes and the plugin registry in `plugins.cpp`. |
| [runtime/ui](../runtime/ui/) | The Cinder settings interface. |
| [runtime/plugins](../runtime/plugins/) | One folder per plugin. Start with `index.ts` or `index.tsx`. Some plugins also have `native.cpp` and tests. The build picks up new plugin folders. |
| [scanner](../scanner/) | The Rust scanner used on Linux. |
| [sandbox](../sandbox/) | Windows Sandbox configurations for offline testing. They map `C:\cinder`: change it to your checkout. |
| [tools](../tools/) | Build inspection tools, version management and commit title checks. |
| [docs](./) | Design notes, compatibility information, testing and development guides. |

Keep Discord binaries, generated builds, string dumps, reference checkouts and sandbox
output out of git. This includes `_ref/`, `analysis/`, `build/` and `sandbox-out*/`.

## Get the source

Install Git and clone the repository with its submodules.

```sh
git clone --recursive --branch main https://github.com/cindermod/cinder.git
cd cinder
```

`main` is what gets released. To work on Cinder, leave `--branch main` out: you get `develop`, where new work goes first.

If you already have a checkout, run `git submodule update --init --recursive` at its root.
Start with a working Phoenix installation for your account. Check
[which desktop builds are available](https://cinder.inimi.dev/builds) if you are unsure.

## Windows

Use x64 Windows, Python 3.9 or newer, Node.js with npm and MSVC with the C++ desktop
tools. Check the Visual Studio path in [build.cmd](../runtime/build.cmd) against your installation.
Start in PowerShell at the root of [your checkout](#get-the-source).

If you already installed a packaged build, skip the last command and use
`launcher\Cinder.cmd` directly. Both builds use the same Start menu shortcut name.

```powershell
python -m pip install -r patcher/requirements-scan.txt
.\runtime\build.cmd
python launcher\cinder.py --install-shortcut
```

Open **Cinder** from the Start menu or run `launcher\Cinder.cmd`. The shortcut points into
your checkout. To stop using the source build, quit Cinder and open regular Discord.
Remove the Start menu shortcut only if you created it for this checkout. This leaves your local settings and builds
in place.

### Startup and recovery

1. The launcher checks `install-state\phoenix.toml` for the current build under
   `%LOCALAPPDATA%\Discord\phoenix-<version>`.
2. It prepares a copy in `%LOCALAPPDATA%\Cinder\builds\phoenix-<version>` if the old
   copy is missing or stale. It compares the app, runtime, patcher and access
   settings with `build.json`. It keeps the two most recent builds by default.
3. It starts the prepared copy. The runtime checks the build against its symbol map.
   If preparation fails, the launcher offers regular Discord instead. It remembers
   failed builds until an input changes or you retry with `--retry`.

Look in `%LOCALAPPDATA%\Cinder\launcher.log` if startup fails. Open **Cinder** in User
Settings or press **Ctrl+Shift+F10**. Settings live in `%LOCALAPPDATA%\Cinder\settings.json`.
**Backup & Restore** can export a backup or import one from Cinder or Vencord.

### Launcher options

Run `python launcher\cinder.py --help` for the full list.

| Option | Effect |
| --- | --- |
| `--force` | Rebuild even if the cached build looks current. |
| `--build-only` | Prepare the build without starting Discord or showing dialogs. |
| `--out DIR` | Choose where to keep builds. |
| `--runtime DLL` | Use a particular runtime build. |
| `--keep N` | Set how many builds to retain. |
| `--stock` | Start regular Discord. |
| `--retry` | Forget remembered failures and crashes, then start with Cinder. |
| `--doctor` | Show what is installed and exit. Add `--share` for a report without paths or plugin names. |
| `-- <args>` | Pass the remaining arguments to Discord. |

`--app-access` applies the patch for Discord's access gate and fails where it isn’t ported. A source
build leaves the gate alone without it. `install.ps1` turns the patch on in `launcher.json`
(`"app_access": true`) unless you say no or pass `-Gate Leave`, and so does CinderInstaller.exe unless you clear its checkbox. See [Discord’s access gate](install.md#discords-access-gate).

### Development loop

For a separate build in the checkout’s `build/` directory, use `python patcher\update.py`.
It accepts `--force`, `--out DIR`, `--version 2.0.x` and `--runtime DLL`. The build
includes `vp-symbols.json`. Keep that file with its matching build.

Run the launcher tests from the repository root.

```powershell
python -m pip install -r patcher/requirements-test.txt
python -m pytest launcher\tests
```

For just the launcher checks, run `python launcher\tests\test_launcher.py`.

## Linux

The source installer needs an existing x86-64 Phoenix build, GCC and G++ with C++20,
Node.js 18 or newer, npm, Python 3.9 or newer, Git and Rust 1.85 or newer with Cargo.
The script prints package suggestions for apt, pacman, dnf and zypper.

From [your checkout](#get-the-source), run the installer. The example keeps existing
menu entries and links. Omit `--desktop-id none` to let Cinder manage them instead.
Unless Phoenix comes from Discord's own package, add `--phoenix ~/Applications/discord-phoenix`
with the path to your copy. Cinder remembers it.

```sh
./install-linux.sh --desktop-id none
cinder --status
```

If your shell cannot find `cinder`, try `~/.local/bin/cinder --status`. Use `--bindir`
to choose a different launcher directory. Run `cinder` to start the client.

### Where files go

The script builds the runtime and Rust scanner and runs `python3 patcher/linux.py --install`.
It copies `libcinder.so`, `cinder-scan` and the Python launcher files into
`~/.local/share/cinder/app`. The installed copy can run without the checkout.
Use `--dev` for development to load `runtime/out/libcinder.so` directly from the checkout.

The launcher looks for Phoenix using `--phoenix`, then `CINDER_PHOENIX`, then
[Discord's own package](install.md#discords-own-linux-package), then common
locations under your home folder and `/opt`. These include `~/Applications`,
`~/.local/share`, `~/.local/opt`, `~/opt` and `~/Downloads`. Give it either the directory
containing `discord-packaging.json` or an executable there. A copy that it only found in those
locations is named, not used: add `--phoenix` with its path. The script checks that before it builds.
If your copy moves later, run `cinder --phoenix PATH` once.

The default desktop ID is `com.discord.libdiscord`. The installer saves replaced menu
entries and sets the `discord://` handler. Pass `--desktop-id ID` to use another ID or
`--desktop-id none` to leave the menu alone. `--links on` or `--links off` chooses whether
`discord://` links open in Discord with Cinder; without it they do unless the ID is `none`. Cinder restores its handler while running
if Phoenix changes it.

### Launcher commands

| Command | What it does |
| --- | --- |
| `cinder [ARGS...]` | Start Discord with Cinder. Pass a link or other arguments through to Discord. |
| `cinder --status` | Show paths, versions and the last scan result. |
| `cinder --version` | Print Cinder's version. |
| `cinder --doctor` | Check what Discord's app and Cinder need on this system and get package suggestions. |
| `cinder --doctor --share` | Print a report for a bug report, without paths or raw logs. It says if Discord starts with Cinder, and if not, why. |
| `cinder --phoenix PATH` | Use the Phoenix in that folder from now on, and start it. |
| `cinder --links on` or `off` | Open `discord://` links in Discord with Cinder, or give them back to the app that had them. |
| `cinder --app-access off` or `on` | Leave Discord's "No Access" page as it is, or get past it (the default). From Discord's next start on. |
| `cinder --rescan` | Repeat the automatic scan. |
| `cinder --update` | Update the checkout and reinstall, or run the updater for a release install. |
| `cinder --update-now` | Release install: download the newest Cinder now. It goes in the next time Discord starts. |
| `cinder --updates auto`, `notify` or `off` | Release install: install new releases without asking (the default), say them once and wait, or neither. |
| `cinder --uninstall` | Remove Cinder and keep settings, themes, user plugins and plugin data. Add `--purge` to delete those and all logs too. |
| `cinder --retry` | Clear remembered startup failures and try again. |
| `cinder --safe` | Start Discord with Cinder's plugins and themes off, this once. Quit Discord first. |
| `cinder --stock` | Start Discord without Cinder, this once. Quit Discord first. |

### Startup and recovery

Cinder loads its shared library with `LD_PRELOAD` in the main process only. The launcher
uses `CINDER_TARGET` to leave helper processes alone. It caches the scan by hash in
`~/.local/share/cinder/symbols-cache.json` and scans again when Discord or Cinder changes.

What Discord's session passes through is hooked before Discord's `main()` runs, so no sign-in can come first. (Discord
that is opened again while the last one still ends gets Cinder a moment later, when Discord takes its own `app.lock`:
`runtime/platform/linux/first.cpp`.) The
plugins are loaded and started after that, on a thread of Cinder's. The events that carry the account's data (`READY`,
`INITIAL_GUILD`) wait 10 seconds for them, and on a very busy computer some more until the plugin that is starting then is
done; others that come earlier are kept (up to 64 MB) and handed on in order. When these hooks can't go in, `cindercore.log`
says that Discord's session is `NOT hooked`, the lines above it say why, and `cinder --status` names what is missing.

A scan failure or a two-minute timeout starts regular Discord. After two crashes in a row within 90
seconds of startup, Discord starts with plugins and themes off. If that crashes too, or two scans of the
same build fail, Cinder stays off until an update or `cinder --retry`. Check `cinder --status` and `launcher.log`. A Phoenix build outside
Discord's own install stops connecting 14 days after it was made. `cinder --status` shows when, and
Cinder renews a copy its installer downloaded ([details](updater.md#a-new-discord)). Update any other copy yourself.

A release install looks for a new Cinder in the background every 6 hours. A downloaded one goes in
before Discord starts. The old one is kept, and put back if the install fails or Discord crashes twice in a row with the new one ([details](updater.md#linux)).

Data and `cindercore.log` live under `CINDER_DATA_DIR`, normally `~/.local/share/cinder`.
Set `CINDER_DIAG=1` for event counts, timing and what takes memory (lines that start with `diag:`). `top -H` shows what
each thread of Cinder's core costs: they are named `cinder-js` (timers, events and drawing of the plugins),
`cinder-log`, `cinder-rest` and so on. The Linux compatibility layer in
[runtime/platform/linux](../runtime/platform/linux/) includes the desktop helpers.
The doctor checks notification, dialog, URL and network support. Copying needs no program: it goes
through Phoenix's own clipboard. Notifications and file dialogs are the desktop's own, asked for over D-Bus
(`dbus.cpp`); `zenity` or `kdialog` is only used where the desktop portal has no file dialog.

A call into Discord belongs in `SEH_TRY { ... } SEH_EXCEPT(...) { ... }` ([seh.h](../runtime/core/seh.h)). A bad
memory access, a C++ exception or a panic of Discord's Rust code in it ends that block, not Discord, and
`cindercore.log` has a line that starts with `guard:` for the last two. A panic on Discord's main thread is
different: Discord's own panic hook runs first, opens its crash window and ends Discord (exit code 101). No guard can
stop that, so check what a call needs before you make it. Make no guarded call from inside a `catch` block. After a bad access nothing in the block is
cleaned up: a lock it took stays taken, except the JavaScript one, which is given back and JavaScript stays off
until the next start. So keep the block small and take no lock in it.

Linux supports JavaScript plugins, settings, themes, chat bar buttons, REST requests, toasts, hover tips,
pictures in plugins' windows, cards and pages, clicks on messages, plugin items in right-click menus, plugins' own menus,
Discord links and profiles inside the client, and incoming and outgoing event rewrites. Text
takes plugin colours: deleted messages in red, role colours on mentions, role headers and typing names,
code themes. Message decorations, slash commands, keyboard shortcuts for plugins and some
plugins' own native changes are still missing. A plugin that can do nothing without them has no switch, and its
card says why; one that lost only a part says which on its page. `cinder --status` lists both, and
[Plugins on Linux](linux-plugins.md) has them all.

Nobody keeps that list by hand. `core/features.h` notes for each part which functions its installer asked for and
which hooks went in, so a plugin works by itself once its hook does: wrap a new installer in
`cinder_feature_try("<feature>", install)`. A `native.cpp` needs nothing: its hooks say it, or `cinder_feature_says`
where it makes none at start. On Windows the same record only makes words, on the card, on the page and in
`health.json`: there every plugin keeps its switch and starts. After porting, write the doc again:
`node runtime/test/linux_features_test.mjs --doc 2> docs/linux-plugins.md`, and then
`node tools/progress-counts.mjs --write` for the numbers in the Linux release notes.

For incremental builds, sanitizers and native tests, see [building and testing](building.md).

## macOS

Use an Apple silicon Mac with Xcode command line tools, Node.js, npm and Python 3.
From [your checkout](#get-the-source), build the runtime and package it with the installer.
Use a fresh virtual environment outside the repository.

```sh
python3 -m venv "$HOME/.venvs/cinder-build"
source "$HOME/.venvs/cinder-build/bin/activate"
python -m pip install numpy capstone truststore pyinstaller
bash runtime/platform/mac/build.sh
PYTHON="$(command -v python)" bash installer/mac/build.sh
```

Open `installer/out/mac/CinderInstaller.dmg`. See the [Mac guide](mac-install.md)
for installation, shortcuts, switching back to regular Discord and removal.
The [build notes](mac-install.md#building) describe the other output files.
