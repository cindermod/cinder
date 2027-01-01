# One-line installers

`install/install.sh` (Linux and macOS, POSIX sh) and `install/install.ps1` (Windows PowerShell 5.1 and
PowerShell 7) install Cinder from a release on a web server. They show what they found, ask a few
questions (or take the defaults), then run the install as a live step list.

```
curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh     # Linux
curl -fsSL https://cinder.inimi.dev/dl/install.sh | sh           # macOS
irm https://cinder.inimi.dev/dl/install.ps1 | iex                # Windows
```

**The first release is for Windows only**, 64-bit (x64), so for now only the PowerShell command works.
It also downloads Discord's new app if you don't have it. Only if you already have that app and opened it once, you can
use [the installer with a window](https://github.com/cindermod/cinder/releases/latest/download/CinderInstaller-windows-x86_64.exe) instead.

**Linux and macOS come later.** Everything about them on this page is for then. Until then you can
[build Cinder from source](development.md).

The releases for Windows and macOS are at `https://cinder.inimi.dev/dl`, those for Linux at
`https://cinder.inimi.dev/dl/linux`. The base URL is one variable: `CINDER_BASE_URL` at the
top of each script (also read from the environment). Everything comes from there: `manifest.txt` /
`manifest.json`, the release files and the scripts themselves. `install.sh` is the same at both addresses and takes the
one of the system it runs on.

## Which shortcut should I use?

Both modes keep your original Discord installation. Pick the one that matches how you want to open it.

| Mode | Open Discord with Cinder | Open regular Discord |
|---|---|---|
| **Alongside** | Open **Cinder**. | Quit Cinder and use your usual Discord shortcut. |
| **Replace** | Use your usual Discord shortcut. | On Mac, hold **Option** while starting Cinder. To switch back permanently, choose Alongside in the installer or uninstall Cinder. On Linux: `sh ~/.local/share/cinder/install.sh --repair --mode alongside`. |

On Windows, the PowerShell command and the installer window offer the same two modes for Stable. Replace is the default:

- **Replace** looks like the real Discord. Discord's own shortcuts and links open Discord with Cinder, with Discord's name
  and icon, and there is no additional Cinder icon. Without a Discord shortcut on the PC, you get one named **Discord** in the
  Start menu. If something else there has that name already, Cinder gets an icon of its own.
  Cinder makes Discord's icon in the Start menu read-only, so that Discord doesn't change it back when it starts. Alongside and an uninstall undo that.
  Your regular Discord may take the links back, for example after its own update. Opening Discord with Cinder once puts that right.
  If you run Discord's own installer again, its desktop icon and the one under "Discord Inc" in the Start menu open the regular
  Discord, too. `-Repair`, or **Repair / Update** in the window, brings them back. To remove both, uninstall Cinder before Discord.
- **Alongside** gives Cinder its own icon. Discord's shortcuts stay as they are. Choose it in the window, or add `-Mode Alongside` to the PowerShell command.

The PowerShell command can also download Discord's new app. The window needs it on the PC already.
PTB and Canary always install alongside Stable.

In Replace mode, the installer uses Discord's existing Windows startup entry when it recognizes it. If startup is off,
it stays off. Alongside leaves regular Discord startup alone and does not add Cinder at sign-in. Switching back or
uninstalling restores the original command if it still points to this installation.

If you used Replace in 1.0.1 and Cinder updated automatically, open the new Windows installer once,
keep **Replace** selected and choose **Repair / Update** to include startup. An automatic update
leaves the shortcuts and startup command you already had in place.

On Mac, **Open Cinder when Discord opens** is checked by default. Clear it for Alongside.
On Linux, the installer chooses a mode based on the Discord app it finds and names the app to
open at the end. See [Modes](#modes) to override that choice.

## Linux, step by step

**Not yet.** There is no release for Linux, so these steps don't work for now. [Build from source](development.md#linux) instead.

### What you need

- A 64-bit Intel or AMD computer (x86-64) and glibc 2.35 or newer, for example Ubuntu 22.04, Debian 12,
  Fedora 36 or an up-to-date Arch. `ldd --version` shows your glibc.
- About 1.4 GB free in your home folder if Cinder has to download Discord's new app. Afterwards it takes about 1 GB.
- `curl` or `wget`, `tar` and Python 3.9 or newer. The installer looks for Python and `tar` itself. When one is missing, it
  shows the command and asks before it runs it with `sudo`. A very small system can also lack `awk`, `find` or `gzip`: then it
  stops and shows the command for them. To install everything yourself first:

| System | Command |
|---|---|
| Ubuntu, Debian | `sudo apt install curl python3 tar brotli openssh-client` |
| Fedora | `sudo dnf install curl python3 tar brotli openssh` |
| Arch | `sudo pacman -S --needed curl python tar brotli openssh` |
| openSUSE | `sudo zypper install curl python3 tar brotli openssh` |

- What Discord's app itself uses: a Vulkan driver and a few libraries. Most desktops have them all. The installer looks before
  it downloads Discord, says in one message what is missing and which packages have it on Ubuntu, Debian, Fedora, openSUSE and
  Arch, and offers to install them (with `--yes` it only names them). `cinder --doctor` shows the same list later. On Silverblue, Kinoite and Bazzite it names the
  `rpm-ostree` command instead. Where the system's own files are read-only, as on SteamOS, it only names the packages.

Discord's app or Cinder can't run on some systems, whatever you install. The installer then stops before the download and says why:

| System | What you can do |
|---|---|
| Alpine and others that use musl instead of glibc | Nothing: Discord makes no build for them. |
| glibc older than 2.35 | Upgrade to a newer release of your system. |
| openSUSE Leap 15 | Upgrade to Leap 16: the `python3` of Leap 15 is 3.6, too old for Cinder. |
| NixOS | Turn on `programs.nix-ld` with the libraries Discord uses, or use an FHS environment. Not tested. |
| ARM, 32-bit and other processors | Nothing: Discord's Linux app is for x86-64 only. |
| The folder is on a disk mounted `noexec` | Pick another folder with `--dir` (Discord) or `CINDER_DATA_DIR` (Cinder). |

Cinder keeps using Python later. It takes the system's own (`/usr/bin/python3`) when that one is new enough, also when you run
the installer in a virtual environment.

`ssh-keygen` from OpenSSH 8.1 or newer checks that a release is really Cinder's. Most systems have it already. Without it, Python does that. With neither, the
installer offers to install the packages it needs first, Python among them, and then checks the release.

`brotli` unpacks Discord's app. Without it (and without Node.js or Python's `brotli` module) the installer
fetches that module from PyPI for the moment: one version, checked against hashes that Cinder has. It asks for `brotli`
instead when Python is missing too, and on Ubuntu and Debian unless `python3-venv` is there.

### Install

1. Run the command from the top of this page as your normal user, without `sudo`. Without `curl`:
   `wget -qO- https://cinder.inimi.dev/dl/linux/install.sh | sh`. On Ubuntu and Debian you can use
   [the package](#no-terminal-cinder-setupdeb-debian-ubuntu) instead. Both are **not released yet**.
2. Read what it is going to do and answer **Install Cinder?**.
3. Open the app named at the end from your app menu, **Cinder** or **Discord**, and sign in.

Which one it is depends on the Discord you have:

| Your Discord | What the installer does |
|---|---|
| Discord's own package (December 2026 or newer), and Phoenix is what it opens | [Uses that copy](#discords-own-linux-package), which Discord keeps up to date. **Discord** in your app menu opens it with Cinder (Replace). |
| The regular Discord from a `.deb`, your distribution, Flatpak or Snap | Leaves it alone. It downloads Discord's new app to `~/.local/opt/cinder-phoenix` and adds **Cinder** to your app menu (Alongside). |
| Discord's new app (Phoenix), in [a folder it searches](#what-each-system-gets-today), also beside another Discord | Names the folder and asks. Yes: it uses that copy, and **Discord** in your app menu opens it with Cinder (Replace). No, or with `--yes`: it downloads a copy of its own. |
| None | Downloads Discord's new app. **Discord** in your app menu opens it with Cinder (Replace). |

Cinder can't be loaded into the Flatpak or Snap Discord, or into the regular Discord from a package. They
stay as they are, and `discord://` links (invites from your browser, for example) keep opening them. With Alongside the
installer asks once, at the first install, whether Cinder should open these links instead. The answer is no unless you say yes. Change it at any
time with `cinder --links on` or `cinder --links off`, which gives them back to the app that had them.

### If the terminal can't find `cinder`

The command is `~/.local/bin/cinder`. Some systems don't look in `~/.local/bin`, and Ubuntu and Debian only do
after you sign in again if the folder is new. Until then, use the full path, for example `~/.local/bin/cinder --status`.

### Your Discord has moved

Cinder keeps using the Discord it was installed for, wherever that is. If it is gone and Cinder finds another one, it doesn't
start that one by itself. A notification names the folder and the command that takes it, for example
`cinder --phoenix ~/Applications/discord-phoenix`. Run that once: Cinder remembers the folder and opens Discord.
Cinder goes along without a question only with the copy it downloaded itself and with
[Discord's own package](#discords-own-linux-package).

Cinder may have no record of a Discord in `~/.local/opt/cinder-phoenix`: an early test version downloaded it, or you uninstalled Cinder
and kept it. Then you are asked about that copy once, or get the notification above. After that Cinder looks after it as before.
The installer with `--yes` stops there and shows the command to run.

### Update and remove

- **In Discord**, open **User Settings → Cinder Settings → Plugins → Updater**. **Check for Updates** looks for a new Cinder,
  **Update now** downloads it, and **Restart** closes Discord, installs it and opens Discord again.
- **Cinder updates itself.** It looks for a new release every 6 hours when you open or use Discord, downloads it in the background and
  puts it in the next time Discord starts. That takes a few seconds, and a notification says so. Cinder never closes your
  Discord for it. If a new release doesn't work, the one before comes back and Discord opens with that.
- To be asked first, turn **Automatically update** off, or run `cinder --updates notify` in a terminal: Cinder then tells you about a new
  release and waits. `cinder --updates auto` turns it on again. `cinder --updates off` stops looking, and the Updater page then
  can't update either (`cinder --update-now` in a terminal can). `cinder --updates` alone says what is on. What you chose stays, also after an
  update. If Cinder can't read its settings file, it asks.
- `cinder --update` installs the newest Cinder now. If the installer downloaded Discord's app, this also moves it to a
  newer build when the release brings one, or when yours ends within 3 days. A PTB or Canary app moves to the newest
  build of its own channel, if the release supports it. The one from [Discord's own package](#discords-own-linux-package)
  updates itself, and Cinder goes along.
- If Discord is open and its app is to be replaced or removed, Cinder asks first. After a yes it closes Discord, does its work
  and opens Discord again. When nobody can answer (`--yes`, or no terminal), it stops, says so and changes nothing: quit
  Discord, also in the tray, and run it again. When only Cinder gets a new version, Discord stays open, and you have the new
  version once you quit Discord and open it again.
- **Discord stops every version of its new app 14 days after it was made**, unless Discord's own package installed it.
  From 3 days before, Cinder tells you, in a notification or a window. `cinder --status` shows the date.
  In the last 7 days Discord itself shows a red banner about it. That banner comes from Discord, not from Cinder: if Cinder
  downloaded your Discord, it gets the new one by itself in that week, in the last 3 days at the latest, unless you changed
  `cinder --updates` (see below).
  - If Cinder's installer downloaded your Discord, Cinder also gets the new one by itself. It downloads it (about 340 MB) while you go
    on using Discord, tells you, and puts it in the next time you start Discord. You stay signed in. With `cinder --updates notify` it
    asks before the download; Cinder can't tell whether your connection is metered, so choose that if yours is. With
    `cinder --updates off` it only warns: quit Discord and run `cinder --update` yourself. Running the installer
    again also gets a new one when yours is about to end.
  - If you unpacked Discord's new app yourself, Cinder only warns. Get a newer one where you got yours.
  - Cinder checks the new Discord before it goes in. If the download fails, the disk is full or the new version doesn't
    work with Cinder, your Discord stays as it is. Once yours has ended, Cinder also takes a new version in which only some
    of Cinder's parts don't work, and tells you which are off until a Cinder update. If the new one crashes twice at its start, the old one comes back,
    as long as that one still connects. The same goes for a new one that you got with `cinder --update`.
- `cinder --uninstall` removes Cinder and puts your menu entries back. It asks whether the downloaded Discord goes too,
  and whether to close Discord when it is open. It keeps your Cinder settings. `cinder --purge` deletes those as well, with your
  plugins, themes, plugin data and logs ([what goes](#what---purge-deletes)).
- If you used the package, also remove `cinder-setup` in your software app or with `sudo apt remove cinder-setup`.

If something doesn't work, run `cinder --status` and `cinder --doctor`. `cinder --version` prints which Cinder you have. The installer's log is
`~/.local/share/cinder/install.log`.

### Plugins that don't work yet

Some plugins need a way into Discord that Cinder doesn't have on Linux yet. Such a plugin has no switch, and its card says
what is missing. One that lost only a part keeps its switch and says on its page which part. `cinder --status` names both,
those that you switched on first, and [Plugins on Linux](linux-plugins.md) lists them all.

### Discord's own Linux package

Discord's packages from 1:1.0.174 on bring a small launcher that downloads Discord into your home folder. When it opens
Discord's new app (Phoenix), that app is already there, and Cinder uses it instead of downloading a second one:

- **Updates**: Discord downloads each new build into a folder of its own, `~/.config/discord/phoenix-<version>`. Close
  Discord and open it again: Cinder sees the new build, checks it and starts it. `cinder --status` shows when an update waits
  or the old build is still open. A build that is not completely there yet is left alone.
- **Restart**: Ctrl+R, a restart after an update and "Open Discord" at login start Cinder too (at login until
  `cinder --uninstall`). Discord's **Switch Back** opens the regular app, without Cinder. For the login Cinder only changes
  the entry Discord wrote itself, `~/.config/autostart/discord.desktop`. If that file is a link, Cinder leaves it alone, and a
  login opens Discord without Cinder. If you delete Cinder's folders by hand, the entry opens Discord.
- **App menu**: Cinder's **Discord** takes the place of the package's while Cinder is installed, and
  `cinder --uninstall` gives you the package's back. With `--mode alongside` both stay.
- **Discord hasn't finished downloading**: the installer says so. Start Discord once, wait until it opens, then run the
  installer again.
- **Discord is set to the regular app**: Cinder doesn't choose Phoenix for you and does what the table above says. If you
  change that setting later, Cinder keeps using Phoenix, and `cinder --status` says that the copy may no longer be updated.
- **PTB and Canary**: Cinder uses one of them at a time, the first of Discord, PTB and Canary that opens Phoenix. Choose
  another one with `--phoenix ~/.config/discordcanary`. It then stays with that one.
- **No copy is left** (you deleted them): Cinder opens Discord's own launcher, which downloads one. That start is without
  Cinder, the next one has it again.

Cinder only reads those folders, also when you uninstall it.

## First launch

Start Discord through Cinder and sign in. After Discord connects, look for **Welcome to Cinder**.
Open **User Settings → Cinder Settings → Plugins** to choose your plugins. If the build cannot
show a dialog, look for a banner or a desktop notification instead.

On Linux the welcome also gives you something to begin with (from version 1.3.0 on):

- **You used Vencord, Vesktop or Equibop on this computer**: it offers to bring your settings. Choose **Look at Vesktop's
  settings**, and you see which plugins and options would change. Nothing changes until you choose **Import these
  settings**, and your settings from before are kept in a file next to `settings.json`. Until you choose to look, Cinder only
  checks if the settings file is there (`~/.config/Vencord`, `~/.config/vesktop`, `~/.config/equibop` and the same folders of
  their Flatpaks). It doesn't open the file. The other app keeps its settings.
- **Otherwise**: five plugins that work on Linux, each with a switch. All of them are off.
- **Open Plugins** goes to the Plugins page.

On Windows and macOS you can bring the settings with an export: **Cinder Settings → Backup & Restore → Import Settings**.
That works on Linux too, at any time.

Cinder remembers the welcome in the local settings file. Reconnecting, switching Discord accounts
or updating Cinder while keeping those settings won’t show it again. Existing installations see it
once when they first run a build that includes the welcome.

### Why Discord asks you to sign in again

Cinder may run a different copy of Discord than the one you used before. Discord treats a copy outside its own
install folder as a separate app: it doesn't update itself and keeps its own data, including your login.

| System | The copy Cinder runs | Where that copy keeps your login |
|---|---|---|
| Windows | Cinder's build in `%LOCALAPPDATA%\Cinder\builds` | `%LOCALAPPDATA%\DiscordPhoenix` |
| macOS | Cinder's build in `~/Library/Application Support/Cinder/builds` | `~/Library/Application Support/libdiscord` |
| Linux | Discord's new app itself, unchanged | That app's own data, apart from the regular Discord's. If you already used the new app, you stay signed in. |

So you sign in once in Discord with Cinder, and your regular Discord stays signed in as before. Cinder updates and new
Discord builds keep the login. Uninstalling Cinder leaves that data in place. To end the session, log out in
that copy before you uninstall, or remove it under **User Settings → Devices** in any Discord.

## After a Discord update

Setup can take longer the first time you open a new Discord build. Windows and Linux can
use a matching [signed patch map](patch-maps.md) to save time. If no map fits, Cinder can
check the build on your computer. The Mac launcher checks new builds locally.
You can leave setup running without downloading a map yourself.

If the compatibility check offers **Pause Cinder**, **Skip update** or **Uninstall Cinder**,
choose **Pause Cinder** to keep using regular Discord while you wait for support. **Skip update**
can keep a copy managed by the installer on its current build. Discord can still update its
own installation. **Uninstall Cinder** removes Cinder.

On Windows, a copy of Discord that runs from Cinder's folder doesn't update itself, and Discord builds stop
working after about two weeks. If the installer downloaded Discord, Cinder looks for a newer one every 6 hours
and gets it as soon as it can use it. If the download fails, it tries again after 6 hours, and later once a day.
Once your Discord is too old, it tries every hour.
Cinder does this while Discord is open and until about two minutes after you close it. The updater has no separate Windows startup entry.
Turning updates off is only about Cinder's own versions, not about this. Cinder then also still reads its release list
every 6 hours, to see whether your version of Discord is known not to work with it. If there is no newer Discord when yours is
about to stop working, it asks you what to do.

If you have Discord's own app, that one only updates itself while it is open without Cinder. So from 5 days before your version stops
working, Cinder gets the new one from Discord's server into its own folder (`%LOCALAPPDATA%\Cinder\phoenix`) and uses it from the next start
on. A notice in Discord tells you the day, and **Update now** does it at once. If you skipped that version before, or kept an older one,
you still get the new one then, as yours is about to end. Your Discord app stays as it is, and Cinder uses it again as soon as it is as
new. The Updater page shows until when your version works.

If you haven't opened Cinder for a few weeks, your Discord can be too old to work. Cinder then gets the new one before it opens Discord. A
window says so, and it can take a few minutes. If Cinder doesn't support the new version yet, it offers to open Discord's own app
without Cinder until it does.

On Linux the launcher makes this check when the Discord on your computer has changed. A copy the installer
downloaded changes when Cinder [renews it](#update-and-remove), with `cinder --update`, or when you run
`sh ~/.local/share/cinder/install.sh --check-update` and accept a newer build.

When a compatible Cinder release becomes available, the question changes.

- **Windows** asks **Install Cinder [version] now?** while paused, unless you turned on **Automatically update** yourself. **Yes** approves the release and build shown for that Discord build. **No** is the
  default and leaves Cinder paused. Run the installer to update later.
- **Linux** downloads that release by itself and puts it in the next time Discord starts. Until then Discord opens without
  Cinder, and a notification says so. After `cinder --updates notify` it asks **Update Cinder to [release] for Discord [build]?** first.
- **macOS shell installs**, and a check by hand in a terminal, may ask the same question.
  Choose **Update** to proceed or **Not now** to wait. In a terminal, press Enter to wait.
  If Discord needs the newer release, it opens without Cinder until you update.

See [Cinder updates](updater.md) for automatic update settings and
[the compatibility check](#discord-update-gate---check-update) for details.

## No terminal: cinder-setup.deb (Debian, Ubuntu)

**Not released yet.** The package comes with the first release for Linux.

A browser drops the exec bit on what it downloads, so a script or program needs a terminal before it
can run. A `.deb` doesn't: a double click opens it in the desktop's software app (GNOME Software, App
Center), and Install there asks for the password the usual way. If a double click doesn't open it, run
`sudo apt install ./cinder-setup_<version>_all.deb` in the folder it is in. `make_manifest.py --out` writes
`cinder-setup_<version>_all.deb` into every release with a Linux build (`install/linux-pkg/make_deb.py`,
pure Python, the same bytes for the same inputs).

The package holds no Cinder. It adds a "Cinder" app-menu entry (`dev.inimi.Cinder.desktop`, an icon,
`/usr/bin/cinder-setup`) and a copy of `install.sh`. Its Depends bring what the installer needs
(`python3`, `python3-brotli | brotli`, `curl | wget`, `openssh-client`, `tar`, `zenity`) and what Discord's app can't start
or draw without (glibc 2.35, the libraries it is linked with, Vulkan with a driver), so the installer never has to ask for
sudo, and apt itself says when a system is too old. The libraries of single features are Recommends, and so is `libnotify-bin`:
Cinder uses it for the notifications that say why Discord started without it. Cinder works without them, so with
`--no-install-recommends` you can leave them out. The license is in `/usr/share/doc/cinder-setup/copyright`. It has no maintainer scripts: nothing runs as
root besides dpkg unpacking the files.

- **First click on "Cinder":** `install.sh --window` installs Cinder for this user, the same install
  as the one-line installer:
  - a small "Checking for the newest Cinder..." window while the release list is fetched;
  - when Discord's new app was found by searching: a question that names its folder, "Use it" or "Download a copy";
  - one question window: "Install Cinder <release>?", what Cinder will do (with the Discord version
    it downloads, or the folder of the one it found), what Discord's app is missing on this system, the access-gate note, and
    which Cinder Setup installs which release;
  - on the first install, the question about [privacy notes](#the-question-about-privacy-notes);
  - on the first install next to a regular Discord, whether `discord://` links should open in Discord with Cinder (No is
    the default);
  - a progress window with the whole step list (done ✓, current ▸, still to come ·). Under the current
    step it shows the download progress or the scan's live "Locating <function> (n of N)";
  - the result: the found count, how to open Discord, and an "Open Discord" (or "Open Cinder") button.
  - Any error shows a window with the message and the log's path.
  - One installer at a time: a second click while it runs only says "Cinder is already being
    installed" (a `flock` on `$XDG_RUNTIME_DIR/cinder-setup.lock`).
- **Later clicks:** `~/.local/bin/cinder`, Discord with Cinder. After an install that stopped halfway a click runs the installer again.
- In alongside mode the per-user `dev.inimi.Cinder.desktop` takes this entry's place.
- Removing the package removes the entry only. `cinder --uninstall` removes a user's Cinder, and
  the entry goes back to installing it. The uninstall ends with a line that says so, with the command for the package.

`cinder --uninstall` (and `--purge`) of an install made by the script runs the saved
`<data>/install.sh --uninstall [--purge]`, as `cinder --update` runs its `--update`. It removes the
same things as the script, including the Phoenix the script downloaded (asked; the default is to
remove it). A checkout install (`install-linux.sh`), and an install that stopped before the script was saved, still use
`linux.py`'s uninstall. It leaves a downloaded Phoenix, names it with the command that removes it, and keeps its line in
`install.conf`, so that the script still knows of it. install.sh sets `CINDER_INSTALLER=1` when it runs `linux.py --uninstall`
itself, so the handoff does not loop.

Of the files called `cinder`, `linux.py`'s uninstall deletes only the launcher of the install it removes: the file starts as
Cinder's launcher does, and its `data=` line names this data folder. It is where `linux.json` says (`--bindir`). When
`linux.json` is lost, the usual place and the folders on `PATH` are looked through for that one. Any other program with that
name stays, and so does the launcher of a second Cinder with a data folder of its own. A launcher that `linux.json` names
goes too when the folder in it has no Cinder any more, as after moving the data folder.

zenity refuses non-ASCII arguments under a C/POSIX locale, so outside a UTF-8 locale the windows run
under `C.UTF-8`. `install/linux-pkg/*` is checked out with LF (`.gitattributes`), and `make_deb.py`
refuses a CRLF script or `.desktop`. Fedora (`.rpm`) and Arch (AUR) packages would follow the same pattern; neither
exists yet.

## What each system gets today

The first release has the Windows x64 files only. The rows for Linux and macOS show what a release for them will have.

| os-arch          | release files                                                     | how it installs |
|------------------|-------------------------------------------------------------------|-----------------|
| windows-x86_64   | `cinder-windows-x86_64.zip` (Cinder.exe, PyInstaller one-folder, VERSION, LICENSE, THIRD_PARTY_NOTICES.md, licenses/), `cindercore-windows-x86_64.dll`, optional `CinderInstaller-windows-x86_64.exe` | like CinderInstaller.exe: `%LOCALAPPDATA%\Cinder\app`, shortcuts, Apps & Features entry, first patch |
| linux-x86_64     | `cinder-linux-x86_64.tar.gz` (libcinder.so, cinder-scan, the patcher modules Linux uses, VERSION, LICENSE, THIRD_PARTY_NOTICES.md) | `patcher/linux.py --install --runtime ...`; needs python3 3.9+ on the machine; cinder-scan (the scanner) is a static binary |
| macos-arm64      | `CinderInstaller-macos-arm64.zip` (Cinder Installer.app)          | runs the app's CLI: `CinderInstaller --install --yes --takeover/--no-takeover` |
| windows-aarch64, linux-aarch64, macos-x86_64 | none | "Cinder <version> has no build for <os-arch> yet" |

Which Phoenix (Linux): `install.sh` and `linux.py` (which the launcher runs when the Phoenix it knows
is gone) look in this order. 1 to 5 are used as they are, 6 only after a yes:
1. `--phoenix`;
2. `$CINDER_PHOENIX`;
3. the last install: `linux.json`'s `"phoenix"`, then `install.conf`'s, in any folder, also when the program in that folder has
   another name by now. (Without `python3`, `install.sh` can't read a `linux.json` path that JSON escaped, and goes on to
   `install.conf`'s);
4. [Discord's own package](#discords-own-linux-package): the first of `discord`, `discordptb` and `discordcanary` in
   `$XDG_CONFIG_HOME` (`~/.config`) whose `launcher_settings.toml` has `distribution = "phoenix"`. `install.sh` looks into
   `--dir` before that;
5. the folder the script downloads Phoenix to (`--dir`, `install.conf` `phoenix_owned`, then
   `~/.local/opt/cinder-phoenix`). It is Cinder's own copy when `phoenix_owned` names it and the script's `.cinder-phoenix` file
   is in it. The script writes that record right after the app is in its folder. When a first install stops later (an error, Ctrl+C), its
   message says how to finish it or remove what is there: the next run goes on with that copy without a question, and `--uninstall`
   offers to remove it. Such an `install.conf` has no `version=` line, and nothing takes it for an installed Cinder. Without the record the
   folder counts as found by the search;
6. a search of `~/Applications`, `~/.local/share`, `~/.local/opt`, `~/opt`, `~/Downloads`, `/opt`
   and `~`, two folders deep. It takes the newest binary by modification time in whole seconds, and
   on a tie the one whose real path sorts first bytewise. A folder whose real path has a control character (a line
   break, say) is left out. `--phoenix` takes it, and Cinder shows that character as `\x0a`.

One that only the search found:

| | |
|---|---|
| `install.sh` in a terminal, `--window` | names the folder and asks. The plan names it again. No: it downloads a copy of its own. When the one it found is in the folder it would download to, a no changes nothing |
| `install.sh --yes`, or no terminal | downloads a copy of its own, and says which one it found and how to use that. When the one it found is in the folder it would download to, it stops and changes nothing |
| `--update` and `--repair` with `--yes` or without a terminal | stop and change nothing. The message has the command |
| `--channel` | downloads the channel's build, as asked. It stops and changes nothing when an app is in `~/.local/opt/cinder-phoenix` that `phoenix_owned` doesn't name; `--dir` with that folder lets it replace the one it downloaded there |
| the launcher | starts nothing and writes nothing. A notification and `launcher.log` have the folder and `cinder --phoenix <folder>` |
| `install-linux.sh`, `linux.py --install` | stop, before the build, with the command to run |

The answer is asked once: `--phoenix`, `$CINDER_PHOENIX` for an install, and a yes are written down as the last install (3).
`cinder --phoenix PATH` does the same for an installed Cinder and starts Discord. When the folder that was found is a link, the
question, the plan, the messages and the record have the folder that it leads to. A chosen `~/.local/opt/cinder-phoenix` with the script's
file in it is Cinder's own copy from then on (`phoenix_owned`), so an install also renews it when it has ended or is about to. When `linux.json` names that folder and `phoenix_owned` doesn't, Cinder uses it
without a question, and `install.sh` leaves it as it is and says that `--dir` lets Cinder update it.

`discord-packaging.json` names the program in its folder (`runtime_executable`). A path that leaves the folder, also through a
link, is not taken, and neither is one of the usual names (`bin/discord-phoenix`) that is a link to somewhere else.

A path in the package's folder in `$XDG_CONFIG_HOME` or `~/.config`, 1 to 3 too, stands for the build that its next start runs: the one that
`install-state/phoenix.toml` names as `next`, or the newest complete one while that one isn't complete. Complete: it has
`discord-packaging.json`, and `bin/discord-phoenix` is as long as its ELF header says. Only that folder is followed to a newer
build. In a copy of it anywhere else, the recorded build stays.

The tests run both sides on the same layouts: `make_fixtures.py several_phoenix` and `official_phoenix`, used by
`run_sh.sh`, `test_linux_install.py` and `test_linux_official.py`.

On Linux without a prebuilt bundle the script points at the source build (`install-linux.sh` in a
clone). The architecture comes from the Phoenix binary when there is one (ELF `e_machine`, Mach-O via
`file`, PE machine field), else `uname -m` / `PROCESSOR_ARCHITECTURE` (`PROCESSOR_ARCHITEW6432` under
WOW64); on macOS `sysctl hw.optional.arm64` sees through Rosetta.

## Options

| install.sh | install.ps1 | |
|---|---|---|
| (none) | (none) | Review the proposed Discord build and confirm the install. Linux can also offer to install missing prerequisites. See [Modes](#modes) for the shortcut defaults. |
| `--update` | `-Update` | newest release, no questions (install.sh only asks [whether to close an open Discord](#an-open-discord-linux); install.ps1 with `-Channel` asks which Discord build, unless `-Yes`); a Phoenix the script installed moves to a newer build. install.sh: a stable one when the release's tested build is newer than it, a PTB or Canary one whenever its own channel has a newer build the release supports; never to another channel without `--channel`. install.ps1: to the pinned build when that is newer than it, never to a build the release was not tested with; a PTB or Canary app stays in its channel, also when it has to be downloaded again |
| `--repair` | `-Repair` | reinstall the current release (keeps the mode unless `--mode` / `-Mode` switches it). install.ps1 keeps the Phoenix that is there: only `-Update` (to a newer pinned build) or `-Channel` downloads another. With no Phoenix there it downloads the pinned build and says so in one line first. `-Update` does the same when Cinder is up to date and there is no Discord app at all; if it finds no build it may take, it ends with exit code 1 |
| `--uninstall [--purge] [--keep-phoenix]` | `-Uninstall [-Purge] [-KeepPhoenix]` | remove Cinder and put back everything it changed. [`--purge`](#what---purge-deletes) also deletes your settings, plugins, themes, plugin data and logs |
| `--check-update [--gui]` | `-CheckUpdate [-Gui]` | the Discord update gate (below) |
| `--window` | | Linux: install in windows (zenity), no terminal: see "No terminal: cinder-setup.deb" |
| `--mode replace\|alongside` | `-Mode Replace\|Alongside` | see Modes |
| `--links on\|off` | | Linux: do `discord://` links open in Discord with Cinder? Without it: yes in Replace, no in Alongside (asked in a first install, never with `--yes`). A reinstall in the same mode keeps the answer |
| `--phoenix PATH` | `-Phoenix PATH` | this Phoenix install (Linux: stops when PATH holds no Phoenix; no question, and `cinder --phoenix PATH` changes it later) |
| `--channel stable\|ptb\|canary` | `-Channel ...` | offer Discord's latest build of this channel. Without this option a download is the pinned build: the one this release was tested with, even if Discord already has a newer one. With it, the channel's latest build is the default in the menu, but for `stable` install.sh starts with the pinned one. With `--yes` or without a terminal install.sh takes the channel's newest build this release supports, or stops, but never another channel; install.ps1 takes the latest with `-Yes`. Nothing is downloaded when Cinder already installed the chosen build. CinderInstaller.exe has a channel row instead (only the channels whose Discord, or whose Cinder, is installed; stable first): PTB or Canary gets the same separate Cinder as `-Channel ptb` (`%LOCALAPPDATA%\Cinder\ptb`, "Cinder PTB" shortcut and Apps & Features entry `Cinder-ptb`, never Discord's own shortcuts) |
| `--dir DIR` | `-Dir DIR` | where a downloaded Phoenix goes (default `~/.local/opt/cinder-phoenix`, `%LOCALAPPDATA%\Cinder\phoenix`; macOS always `~/Applications`, where Cinder.app looks); later updates keep using the folder. install.ps1 takes no other folder in `%LOCALAPPDATA%\Cinder`, also not through a link: it asks for another one, or uses the default when it can't ask (`-Yes`, `-Update`) |
| | `-Gate Open\|Leave`, `-Desktop` | Windows: the access-gate patch, a desktop shortcut |
| `--yes`, `--verbose`, `--dry-run`, `--no-color` | `-Yes`, `-Verbose`, `-DryRun`, `-NoColor` | no questions / every command / change nothing / plain |
| | `-Detailed` | Windows: the detail on screen (what was found, the plan, the build and mode menus, the scan's missing ids, SHA-256) with the live step list kept; `-Verbose` includes it. It always goes to `install.log` |

Passing flags through a pipe: `curl -fsSL .../install.sh | sh -s -- --mode alongside` and
`& ([scriptblock]::Create((irm .../install.ps1))) -Mode Alongside`. install.ps1 runs in its own module
scope, so `irm | iex` leaves no functions, variables, strict mode or error preference behind and never
closes the PowerShell window (the result is in `$LASTEXITCODE`).

### What `--purge` deletes

An uninstall keeps what is yours in Cinder's folder (`%LOCALAPPDATA%\Cinder`, `~/.local/share/cinder`,
`~/Library/Application Support/Cinder`). `--purge` / `-Purge` deletes it too, and can't be undone:

- **Settings**, with their backup copies.
- **Plugins** you added: the whole `userplugins` folder.
- **Themes:** the whole `themes` folder.
- **Plugin data:** what plugins saved, such as messages MessageLogger wrote to a file and the notification log.
- **Logs** of Cinder and its launcher.

On Linux `--purge` also works after an uninstall that kept them: run `install.sh --uninstall --purge` for that. Without `--purge` it then says
that your settings are still there, and how to delete them.

The scripts don't ask about this again; the installer windows do. Any other file in the folder stays, and so does a downloaded
Discord that you keep, also when it is in there. But don't keep your own files inside Cinder's app, a Discord build it made
or a downloaded release: such a folder can go whole. `install.ps1`, the
Windows installer window and the Mac app name what they left. `install.sh` and `cinder --purge` may not show it, so look
into the folder afterwards. Discord's own login and data stay. On Windows, Cinder for PTB or Canary uses the settings, plugins and themes
of the Stable one: `-Purge` there deletes only its own files.

### Output, log and data folder

- `NO_COLOR` (set to anything), `--no-color` and `-NoColor` only take the colours away. The list of steps still updates
  in place, and questions are still asked.
- When the output is redirected (a file, a pipe, CI), both print plain lines, without colours. That alone doesn't answer the
  questions: add `--yes` / `-Yes` to take the defaults.
- Without a keyboard to ask on (no `/dev/tty`; on Windows, redirected input), both take the defaults as well.

Menus read the keyboard from `/dev/tty` (sh) or `[Console]::ReadKey` (ps1), so they work under
`curl | sh`. Every run's log goes on the end of `install.log` in the Cinder folder, under a header
line with the time, the flags and how it ended (`install.log.1` holds older runs once it passes
1 MB); a failed step also prints where it is. A finished uninstall removes it with the rest. A dry
run keeps only its own log, in the temp folder (`cinder-install-dry-run.log`, or `CINDER_TEST_LOG`).
On Linux only the user can read `install.log` (mode 600), and it isn't written into a data folder that
others can open.

On Linux the data folder is private to the user (mode 700); an install makes an older default folder
private too, also when it is a link to a folder that holds only Cinder's files. The mode of a folder
chosen with `CINDER_DATA_DIR` stays as it is. That folder is refused, with nothing changed, when it is a
relative path, `/`, the home folder or a folder above it, when others can open it, or when it belongs to
someone else. `--purge` doesn't delete through a link: uninstall without `--purge`, then look into the
folder the link leads to, since it can hold other files.

Without `CINDER_DATA_DIR` the installer looks for a Cinder in the default folder first, then in the one that
`~/.local/bin/cinder` is for. So an update or uninstall from a terminal without the variables of the first install finds it.

Some apps from Snap and Flatpak set `XDG_DATA_HOME` to a folder of their own in their built-in terminal. A value under
`~/snap` or `~/.var/app` isn't used, nor is one that isn't a full path: Cinder goes to `~/.local/share` and says so.

The path of the data folder can have spaces and colons in it. `LD_PRELOAD` can't name such a path, so at each start the
launcher makes a link to `<data>/runtime` in `$XDG_RUNTIME_DIR` (else in `/tmp`) and names the library through that.
Letters of any language are fine too, as long as the path is UTF-8, as it is on every current system. An old disk can have
folders with names in another encoding: an install stops there before it changes anything, and Discord starts without Cinder.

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
Discord" (on macOS also how many functions it found), or "Some of Cinder's features are off on this version of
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

- **Replace Discord** opens Cinder from Discord’s usual shortcut.
  - Windows: every `Discord.lnk` in the Start Menu (also `Discord Inc\`), on the desktop and pinned to
    the taskbar that starts stock Discord is backed up to `%LOCALAPPDATA%\Cinder\takeover\` and
    pointed at `Cinder.exe` (keeping Discord's icon); `HKCU\Software\Classes\discord\shell\open\command`
    becomes `"Cinder.exe" -- --url -- "%1"` and its `DefaultIcon` `"Cinder.exe",0`.
    Discord's new app registers discord:// (command and `DefaultIcon`) to its own exe each time it starts, and
    Cinder's build is a `Discord.exe` under `Cinder\builds`, so the handler drifts to that copy. The
    launcher puts Cinder's back 5, 15, 30 and 90 seconds after it started Discord, and the watcher every
    2 minutes while Discord is open (`launcher.json` `url_handler`/`url_icon`). Both write only over a value
    that points into `%LOCALAPPDATA%\Cinder`, and stable's leaves `Cinder\ptb` and `Cinder\canary` alone.
  - Windows, when the regular Discord is open already: Cinder asks whether to close it and open it with Cinder.
  - Linux: `linux.py` writes Discord's own desktop id (menu entry and `discord://` via xdg-mime, old
    entries backed up and restored by linux.py; with Discord's own package the menu entry has the package's
    name, `discord.desktop`, so that it covers that one), and the script adds a `~/.local/bin/discord` command
    (an existing one is moved to `backup/bin/` and put back). The command runs the launcher by its
    path in single quotes, so a home folder with a quote, `$` or backtick in it works.
    With **Open Discord** at login turned on, that entry in `~/.config/autostart` starts Cinder's launcher too: from the
    install on, and again when Discord writes it anew. Cinder never makes one, and an uninstall puts Discord's line back.
  - macOS: `--takeover`, the existing "Open Cinder when Discord opens" (Dock tile, links, login item).
- **Install alongside**: Cinder is its own app (Windows: "Cinder" in the Start Menu; Linux:
  `dev.inimi.Cinder.desktop`; macOS: Cinder.app in the Dock), stock Discord stays as it is.
  On Linux `discord://` links stay with it too, unless the user says yes (`--links on`): then `linux.py` writes the hidden entry
  `dev.inimi.Cinder.url-handler.desktop` and makes it the default for them.

On Linux both modes use Cinder's icon, `dev.inimi.Cinder.svg` in `~/.local/share/icons/hicolor/scalable/apps`: Discord's package for
Linux has no icon. In Replace mode the entries keep Discord's icon when an icon theme has a `com.discord.libdiscord`. The entries name
Discord's window (`StartupWMClass=com.discord.libdiscord`), so that a dock shows it under them. `linux.json` keeps who opened
`discord://` links before Cinder (`links_before`). They get them back when Cinder gives the links up or is uninstalled, unless another app was
chosen since, and Cinder's lines in `mimeapps.list` are taken out.

With Discord's own package, Cinder's entry in Replace mode has the name, the icon and the window class of the package's entry. That one
opened `discord://` links too, and Cinder's covers it. So with `--links off` the hidden entry `discord.url-handler.desktop` opens them
with the package's own command, without Cinder.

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
is at the target, and a link there (dangling or not) counts as something. In an uninstall, something
at the target or a missing backup is a line that failed (an install goes on with what is there). A
`remove` that fails
also fails the `restore` lines for the same path. `linux_mode` writes the restore of the user's own
`discord` before the remove of Cinder's, and undo runs last line first. Without this rule, the
restore would see Cinder's file still there, drop its line, and leave the user's command only in
`backup/`. When a line fails, the summary says why and what to do, naming `installer-undo` and
`backup/`, and `install.sh` and `install.conf` stay too: run its `--uninstall` again afterwards. The list can be missing or cut off:
an uninstall also looks for what `linux_mode` makes (its `discord`, the user's own in `backup/`, the
"Cinder" menu entry), and without a readable `linux.json` for saved menu entries of any desktop id. A menu
entry that cannot be put back stops `linux.py --uninstall` before it deletes anything. A `--purge`
that cannot delete a file goes on with the rest and names what it kept.

On Linux an install or an update replaces Cinder's `app` folder. A file in it that isn't Cinder's is kept in
`app.kept` in the data folder, which Cinder never deletes, also not with `--purge`. An `app` folder that
isn't Cinder's at all stops the install and stays as it is. Before a folder is deleted whole, the scripts look
whether another disk is mounted in it. If one is, or if that cannot be found out, the folder stays. When Discord's app
is inside such a folder (`userplugins`, `themes`, an old `venv`), the file or folder in it that holds the app stays too,
and the uninstall names it. The app itself goes only when you say so.

On Linux an install, `--uninstall` and `--purge` touch a data folder with files in it only when something proves that
it is Cinder's. Without a proof they stop before the first change. That holds for the default folder too, because
another program can be called cinder. These are proofs:
- `.cinder-folder`. An install writes it. An uninstall, also with `--purge`, leaves it there as long as a file is left in
  the folder (your settings, or a file that isn't Cinder's), so that a second uninstall or a new install isn't refused.
- `installer-undo`, `install.conf` with `discord_build=`, or an `app` or `runtime` with Cinder's own files.
- a downloaded release in `updates`, in a folder called like its version. Links do not count.
- `linux.json` with the fields an install writes, and about this folder. The name alone counts for nothing.
- a `cinder` command in `~/.local/bin` that is for this folder.
- only in the default folder, for what an older Cinder left: its `install.sh`, its `vpcore.log` or `cindercore.log`, the self-update's
  `update.json` with the fields a check writes, or a `settings.json` with Cinder's own settings (written when the welcome
  window is closed). A new `settings.json` is only `{"plugins": {}}`, which could be another program's.

Some of these are only in the content of a file, and `install.sh` needs python3 to read it. Without python3 it says so.

The message gives the `touch` command that adds `.cinder-folder`, for a folder that is Cinder's all the same. After
that `--purge` deletes `settings.json`, `themes` and `userplugins` there. The other way out is `CINDER_DATA_DIR` with
a new or empty folder. `cinder --update` starts the `install.sh` in the data folder only with such a proof too.

With two installs in two folders, the `cinder` command and the menu entries belong to the last one. An uninstall of
the other one leaves the command alone, and names the Cinder it is for. When a menu entry it would remove belongs to the last one, it stops
before the first change, with the commands for both. It goes on when the last one's folder holds no Cinder any
more, but not when its disk may only be away. An install with sudo is refused, and so is `cinder` with sudo. Root in its own login, as in a
container, can install for itself. `--uninstall` as root works only in root's own
home. A data folder of root's in your home needs `sudo chown -R` first, and the message gives the command (not for a link, which can lead to a whole disk).

On Windows discord:// is handled in both modes: `install.json` `protocol_before` keeps the
handler from before the first install (command, icon, whether there was one), and on a switch, a
repair and `--uninstall` both values go back to it wherever they point into `%LOCALAPPDATA%\Cinder`,
the handler Replace set or the one Cinder's build registered (also in Alongside mode). With no
handler before Cinder the `discord` key is removed.

## Downloading Phoenix

`DOWNLOAD_PHOENIX_ALLOWED=1` (`$DownloadPhoenixAllowed` in install.ps1, both at the top). When no Phoenix is installed, with `--channel`, or
when a Phoenix the script installed is older than the tested pin, the script offers:

1. the tested pin from our manifest (`discord.<os-arch>.pin` with url, size, SHA-256). On Linux it comes last when it ends within
   3 days, and not at all once it has ended (`built` plus 14 days), so a new install then gets Discord's latest stable build. And
2. Discord's latest build per channel from
   `https://discord.com/api/updates/distributions/phoenix/manifests/latest?channel=..&platform=win|linux|osx&arch=x64|arm64`
   (`full.url`, `full.package_sha256`, `full.host_version`; size from a HEAD request).

Only `https://<host>.dl2.discordapp.net/distro/phoenix/...` and `https://dl.discordapp.net/distro/phoenix/...` URLs are
accepted: Discord names either server for the same package. A build with another address is left out, and the installer
says so. The download is its own
step with a progress bar, then size and SHA-256 are checked. A `.distro` is a brotli-compressed tar
whose app is under `files/`, unpacked with `tar --strip-components=1 files` (`tar.exe` on Windows)
after a brotli decoder:
- Linux/macOS: `brotli`, else node's zlib; on Linux (python3 is required there anyway) else Python's
  `brotli` module, python3's own or pip-installed into a venv (internet; removed afterwards). The
  venv is a new `.cinder-brotli.XXXXXX` folder beside the folder Discord's app goes into, not in the
  temp folder: on a `/tmp` mounted `noexec` its C extension would not load. pip takes only the wheels of one
  version, by their SHA-256, and builds nothing. When Python can't make a venv (Debian and Ubuntu without `python3-venv`), the
  Linux preflight asks for `brotli`, also before `--check-update` downloads a Discord update. A dry run fetches no module: it says that
  a real run would, and leaves Discord's package packed.
  A bare macOS has none of them: `brew install brotli`.
- Windows: .NET BrotliStream (PowerShell 7), else a pwsh that starts, `brotli` or node, else the release's own
  `Cinder.exe --expand-brotli IN OUT` (the pip `brotli` module, frozen in). A stock Windows has only
  Windows PowerShell 5.1, so that last one is what most people get: install.ps1 downloads and
  SHA-checks the Cinder zip *before* the step "Set up Discord's new app" (and `-CheckUpdate`'s Phoenix
  update downloads it too, as its own step, when there is no other decoder), unpacks it into the temp
  folder, runs Cinder.exe from there and checks its exit code (stderr goes into the error message).

It goes into a Cinder-owned folder with a `.cinder-phoenix` marker
(version, channel) and, on Linux, a list of its files with their checksums (`.cinder-phoenix-files`); the scripts replace or remove only folders with that marker and never touch
Discord's own install. Discord's program for Linux doesn't say its version: the line "Phoenix 2.0.102204" in User Settings comes from
these two files (`runtime/platform/linux/phoenix_folder.h`), and there is no such line when they don't fit the running program.
On Linux, nothing of Phoenix goes through the temp folder, which is often RAM
(tmpfs), small, and on another filesystem, where the swap would be a copy that a stopped run leaves
half done:
- The package (337 MB for 2.0.102204) is downloaded to a hidden file next to that folder,
  `.<name>.cinder-part-<start of the SHA-256>`.
- When the connection breaks, the download goes on where it stopped (`fetch_on`): up to 5 times in a row without getting
  further, after 3, 6, 12 and 24 seconds. A connection on which nothing comes for a minute counts as broken. The screen says so. A server that can't
  go on in the middle, and a file that isn't the right one once its parts are together, mean the whole package again. Size and SHA-256 are
  checked as before.
- However the run ends (no connection, Ctrl-C, a closed terminal, a full disk, a failed unpack, a kill), what was downloaded stays there
  for the next run. Where the script can still say something, it says so (after a kill or in a closed terminal it can't). The next run goes on from it, or uses the whole package without asking the server. It is safe
  to keep, because only the SHA-256 of the whole package decides, and a package that fails that check is deleted. A finished install, a
  download of another package and an uninstall delete it, and so does any run once it is 14 days old. Next to a `--dir` of your own it is
  found again by `part_of=` in `install.conf`, which names one such folder: a download next to another one deletes what waits there. When another
  program has the part open, as a second run at the same time does, the script stops and leaves it alone. A dry run keeps nothing.
- It is unpacked into a hidden folder next to it, `.<name>.cinder-new`, then swapped in by renames
  (the folder to `.<name>.cinder-old`, the new one in its place). Each rename is checked. When the first fails
  (the folder is a mount point: busy), the step fails, the unpack folder goes, and the old app stays
  as it was. So does an old app left from before that cannot be deleted: the rename would move the
  folder inside it. A stop between the two renames puts the old app back before the unpack folder
  is deleted. After a kill (`kill -9`, no cleanup), the next real run does it, and it does so
  before it looks for a Phoenix. The next start of Discord does it too. After the swap the old app stays aside until the new one has run
  for 90 seconds, so that Cinder can go back to it ([updater.md](updater.md#linux)). Only a folder with Cinder's `.cinder-phoenix` marker is moved back. A `<name>.old` is
  yours and stays, also a copy of the app (older installers used that name for the swap: it is moved back only
  when the app is missing and their finished unpack folder is there). An app with the marker counts as Cinder's only in
  `--dir`, the recorded folder or the default one. Anywhere else (you copied or moved it) Cinder uses it and says so, but
  doesn't update or remove it until `--dir` names it. A package counts as a Phoenix when its binary is found as for an installed one
  (`discord-packaging.json`'s `runtime_executable`, `bin/discord-phoenix`, `bin/DiscordDevelopment`, ...).
- The package is deleted once unpacked. Both are deleted when a step fails (but for the part above) or the run is stopped
  (Ctrl-C, or the terminal is closed), and a run that was killed outright leaves them for the next real run to delete. The same goes for
  `.cinder-brotli.<6 characters>` beside them, the folder with Python's `brotli` module.
- A dry run downloads and unpacks in its temp folder only, and leaves such leftovers alone.

#### An open Discord (Linux)

`install.sh` never replaces or deletes the folder of a Discord that is open: Discord loads files from there as long as it runs.
It looks through `/proc/*/exe` for programs of this user that run from the folder, or from the one the app before was moved to, also when
their file is deleted by now (`programs_in`). Cinder's own [renewal](updater.md#a-new-discord) has the same rule.

- It looks before it downloads or changes anything, once more after the download, and once more right before the two renames.
- In a terminal or a window it asks whether to close Discord. The answer is No unless you choose Yes, and a no changes nothing.
  With `--yes` and no window, or with nobody to ask, it stops with "Quit Discord completely (also in the tray), then run this again. Nothing was changed."
- It closes Discord with SIGTERM to its main program, which Discord takes like its own Quit: Discord and Cinder save first. If
  Discord is still open after 15 seconds, it asks once more before it ends it by force. It never does that by itself.
- At the end, and also when a later step fails, it opens Discord again, with Cinder when that is installed. It can't without a desktop
  (over ssh, say), and doesn't promise it then. The check that runs at a start leaves the opening to the launcher.
- When only Cinder is replaced, Discord stays open. An uninstall that keeps the app asks too, as the Cinder in that Discord would go on
  taking `discord://` links. With nobody to ask it stops there as before.

Before the download, `install.sh` checks the free space on that folder's filesystem (`df -Pk` on the
nearest folder that exists). It needs room for the package plus the app, about 4 times the package
(the app is about 3 times its size: `PHOENIX_UNPACKED`). With less, it stops before downloading
anything and says how much is needed and free ("Free some space, or pick another folder with
`--dir`"). A dry run says the same as a warning and goes on. It unpacks in its temp folder, so on Linux it looks there too, and leaves
Discord's package out when that has no room. The check is skipped when the size is
unknown (no size in the manifest and no `curl` for the HEAD request) or `df` gives nothing.
A step or a download that fails on a full disk says so in one sentence on Linux (`full_disk`), instead of the end of the log.

`--uninstall` asks whether to remove the folder, with any leftovers next to it; Remove is the
default. When no `install.conf` names it any more, `~/.local/opt/cinder-phoenix` counts as Cinder's when Cinder's mark is in it and there is no
Cinder with another data folder. Without a terminal to ask on (`--yes`, or `cinder --uninstall` from a menu entry or a
script, which with `--force` may run while that Discord does) it keeps the folder, because deleting
it cannot be undone. `--keep-phoenix` always keeps it. When it stays, the last line says where it is.

On Linux only what is in that list, and still the same, is deleted. A file that you put there or changed stays in the
folder after an uninstall. After an update it is in `<name>.kept` next to the app (`.kept-2` and so on when there is one
already). Both say so. In Cinder's data folder it also gets a `.cinder-keep`, so that a later `--purge` leaves it alone. A download from before there was a list goes only when nothing in it was added or changed since:
otherwise all of it stays, because nobody can tell what was yours. That is also the case after you copied your home folder
back from a backup.

**CinderInstaller.exe** downloads nothing and uses the Phoenix the installed launcher uses: the folder
`launcher.json` names (`source`) while a Phoenix is in it, else Discord's own, else the copy
install.ps1 downloaded into Cinder's folder (it has the marker). Its window says which: "installed by
Discord", "Cinder's own copy" or "in <folder>". Only finished builds count: exactly `phoenix-<a.b.c>` with Discord's
exe in it, the one `install-state\phoenix.toml` names first. When the launcher would look elsewhere (the
folder `launcher.json` names is gone), the installer changes that one value.

A broken `launcher.json` (cut off, or anything the launcher cannot read) is never edited. It is kept as
`launcher.json.broken` (`.broken-1` and so on, never over an earlier copy), and a complete new one takes its
place in one step, before anything else is changed. For an install.ps1 install,
also when the file is missing, that has everything `Register-Cinder` wrote, by `install.json`; the update
mode is the default again (ask first). When it cannot be saved, nothing is installed and the window says so.

On Windows, deleting Cinder's local data (`-Purge`, or "Delete local data on uninstall" in the installer
window) never deletes a downloaded Discord that the question before it didn't name. Any folder of a downloaded Discord
stays, wherever it is in Cinder's folder and whatever `install.json` says; each one that stays is named once at the end.
`install.ps1` asks about the downloaded Discord on its own, and keeps it when there is nobody to ask. The window's
question names it when it goes too, which is only the one in Cinder's own `phoenix` folder, or says that it stays.
(`installer/kept.h`; its test is `installer/tests/kept_test.cmd`.)

install.ps1 changes what opens Cinder last: Discord's shortcuts, `discord://` and the line in Windows' list of apps
only after `Cinder.exe --build-only` worked (3, paused, and 8, Discord is open, are not failures). The app from before stays
as `app.old` until then. When a step fails, the changes of that run go back (`Undo-Install`): the app and settings from
before return, and the shortcuts and links open what they opened before. A first install leaves its files in Cinder's folder, but nothing that opens
them; a second try or `-Uninstall` goes on from there.

When a Discord shortcut that Cinder took over is gone from its place (another program deleted it), Repair and Uninstall put it back
from its copy in `takeover`, if what it opened is still there. Nothing that is in that place by then is replaced. What can't come back
is named at the end, with where its copy is; that doesn't stop an uninstall. Update leaves such a shortcut gone and keeps the copy.
When the shortcut is there, but its copy opened a Discord that Discord's own update has removed since, the shortcut starts Discord's
exe of today. The one in the Start menu that Discord made itself after the install (`takeover\start-menu.lnk`) goes back the same way.
When Discord is gone from the computer, an uninstall removes the shortcuts and `discord://` links that open Cinder: Discord's
would open nothing. When Discord's folder is a link or can't be looked into, Discord doesn't count as gone. Without a regular Discord,
`install.ps1 -Uninstall` also removes ones that opened the copy that Cinder downloaded, when you choose there to remove that copy too.

Both installers get Discord ready (`Cinder.exe --build-only`) and wait for it as long as it takes; only the
exit code of a setup that has ended says that it failed. The window stops waiting after 20 minutes without any sign of
progress, says that the setup goes on in the background, and can be closed then. If Discord was open during
the setup, the watcher starts when that setup has ended (or when Discord opens the next time, when the window was closed before). Repair / Update and Uninstall end a setup that still
runs, so they ask first. (`installer/wait.h`; its test is `installer/tests/wait_test.cmd`.)

Neither installs Cinder for Discord's ARM64 build: they stop before anything is changed. Discord's program decides, not
the PC, so the x64 Discord on an ARM PC is fine. (`installer/pe.h`; its test is `installer/tests/pe_test.cmd`.)

## Discord's access gate

Phoenix shows "No Access" to accounts Discord has not let in.

- Windows: `patcher/phxpatch.py patch_app_access` changes one answer, 3 bytes: the short function that
  asks "does this user have access?" says yes. The experiments' evaluator stays as it is, so what Discord
  logs about them stays true. The place is found from that log, and anything that doesn't fit exactly is
  refused: no change then. `python patcher/phxpatch.py access-check <Discord.exe>` says whether a build
  can be changed. With the choice off, a program opened that way gets Discord's own bytes back. A program
  whose evaluator an older patch changed is refused, too: its own bytes aren't known, so Discord has to
  be installed again. Cinder still starts with it and the log says why. The scripts
  write `"app_access": true` to `launcher.json` when the gate choice is Open; the launcher then
  builds with `app_access="auto"`: where the patch is refused the build still works and
  `build.json` says `"gate_open": false`. The access-gate-only mode (as Sunbird has one):
  `Cinder.exe --gate-only`, without a shortcut of its own, builds into `builds\gate\` with no
  runtime. Status per build is the manifest's `gate` flag: `true` once the change was tested in a VM,
  `false` where it can't work, left out while nobody knows (2.0.101652 today). Before anything is
  installed, install.ps1 and CinderInstaller.exe say in plain words ("Good to know") that Discord's new app is
  open to some accounts only and shows "No Access" otherwise. install.ps1 adds "On this version of
  Discord, Cinder can't change that" only where it is true (the manifest's `gate` flag for the Phoenix
  build it will run is false), and says what happens to the regular Discord only when there is one (its
  shortcuts or `%LOCALAPPDATA%\Discord\Update.exe` / `Discord.exe`). CinderInstaller.exe says Cinder "may
  not be able to change that".
  The choice is Open unless the user says otherwise:
  - install.ps1 asks "If Discord shows "No Access", should Cinder let you in?" (Yes is the default) on a
    new install, except where the manifest's `gate` flag is false: there the answer would change nothing on
    this Discord, so it only says "can't change that". `-Gate Open|Leave` answers it; `-Yes`, `-Update` and
    `-Repair` don't ask and keep the last choice.
  - CinderInstaller.exe has the checkbox "Let me in where Discord shows "No Access"", ticked unless the
    last choice was no. It isn't there for a Discord version with `gate: false` in `install/compat.json`
    (`installer/build.py` puts that list into the program); the last choice, or yes, still counts then.
    It hands the choice to `Cinder.exe --build-only --set-app-access on|off`, which saves it in
    `launcher.json` and, after an install.ps1 install, in `install.json`. If the build's `gate_open` is
    false, the window says that Cinder can't change that on this version of Discord.
  - The flag is only a hint for these questions, which come before Cinder or Discord is on the PC. The
    patcher never reads it: it asks `patch_app_access` itself. A build without the flag, or not listed at all
    (every PTB and Canary today), may work or not, so both installers ask and then say if it didn't work.
  - Any other error while the patcher looks for the place leaves the gate alone, too, and is in the log. Only
    `--app-access` makes such a build fail.
  - A signed patch map is made without this patch and is used all the same: the patcher looks for this one
    patch in Discord's program itself, which takes seconds (see [patch-maps.md](patch-maps.md)).
- Linux: the same answer, changed in memory (`runtime/core/app_access.h`, `app_access_open` in `runtime/core/vpcore.cpp`).
  The runtime writes the 3 bytes before Discord's `main()` runs, so Discord's file on disk stays as it is.
  - `cinder-scan` finds the place the same way (`scanner/src/finders/gate.rs`, symbol `app_access_answer`), and refuses
    anything that doesn't fit exactly. The map is made without it then, and Discord's page stays.
  - The choice is `app_access` in `launcher.json`, as on Windows: on unless the user said no. `cinder --app-access off` leaves
    Discord's page as it is, `on` opens it, both from Discord's next start on.
  - `cinder --status` says whether it is open, and the runtime's log says why when it isn't. When `launcher.json` can't be read,
    it may have said no: Discord's page stays.
  - install.sh doesn't ask. Its "Good to know" says it before anything is downloaded, with the command that turns it off.
- macOS: Cinder has no gate code. install.sh says so in plain words before anything is
  downloaded ("Good to know": the new app is open to some accounts only, "No Access" otherwise, and the
  regular Discord keeps working). On both systems it shows for every install, also with a Phoenix the user already
  has or names with `--phoenix`: an official build that was never logged in to is just as gated.

## The question about privacy notes

All four installers ask this once, with the same words:

> **Do you want to see privacy notes on plugins?**
> Each plugin then says if it contacts another service, sends something about you or keeps data on this computer. You can
> change this later in Cinder's settings.

- **When:** only on the first install, with a person there. There is no question on an update or a repair, with `--yes`, `-Yes` or
  `-Gui`, without a terminal, or when a `settings.json` or its `.last-good.json` copy from an earlier Cinder is there.
- **Without an answer** the notes show.
- **What is written:** nothing for a yes, because that is the default. For a no, a new `settings.json` with
  `{"plugins":{"Cinder":{"privacyNotes":false}}}`. An installer never writes over a `settings.json`. A dry run only logs it.
- **Later:** "Show privacy notes" on Cinder's settings page. Security notes always show.
- The app inside the Mac installer doesn't ask on its command line (`--install`): install.sh has asked by then.

`tools/test_notes_question.py` compares the words and tries what install.sh and install.ps1 do with each answer.

## Discord update gate (`--check-update`)

Runs from the launchers when a new Discord build appears (Windows: the watcher runs
`install.ps1 -CheckUpdate -Gui` once per new unbuilt build; Linux: the `cinder` launcher's slow path
runs `install.sh --check-update --gui` once the installed Discord or Cinder has changed, so not
for a build Discord only offers; macOS: `cinder_mac.py` before building a new build), or by
hand. It looks at the installed build, or for a Phoenix the script installed, at what Discord offers (not from the Linux
launcher: there [`linux_discord.py`](updater.md#a-new-discord) looks for new builds).

- Supported (manifest `discord.<os-arch>.builds.<build>` with `cinder <= release`, or `unlisted: try`; on
  Windows also a build that isn't listed when a [signed patch map](patch-maps.md#installing-from-a-map)
  fits it exactly. While Cinder is paused for a build, the watcher looks for such a map every 6 hours).
  On Windows the answer goes into `launcher.json` as `"allowed": {"<build>": "list" | "map" | "try" | "install"}`, and the launcher patches a new build only once it is there (`may_build`), or when Cinder ran on that
  build before. So when the check fails (no connection), Discord starts without Cinder and the watcher tries
  again every round. The installers allow the build they set up (`Cinder.exe --build-only --allow-build`); exit
  code 3 says that Cinder paused itself instead, as the patch map it needs didn't fit, and 8 that Discord was still
  running from the old build: nothing is paused then, and the watcher builds it once Discord is closed. The installers
  say so as a notice, or to open Cinder from the Start Menu when no watcher runs. A
  Discord that the check itself downloaded gets a check of its own in the next round, and a pause for the one before
  it stays until the new one is there. When the user answered the question and the download then failed, the watcher
  checks and asks again after an hour; when a download or the unpacking failed without a question, after 5 minutes,
  then 15, then every hour. A check by hand does it at once. Only one check runs at a time (`check.lock`). It never
  removes a Discord that runs, and keeps the build before the new one until the next update. When it can't tell from which
  folder a Discord runs (one started as administrator, or through a link), all older builds stay. When the check began with a
  click on Discord and the user chooses to uninstall Cinder in its question, the script opens Discord afterwards. When the
  server offers a release older than the installed one, its list doesn't count: a new Discord then needs a map that fits.
  A version that is already paused stays paused as long as the server offers that older release, even when a signed map fits it.
  If the build requires a newer Cinder release, the pause stays in place until the update succeeds.
  On Linux and macOS, `install.sh` asks for confirmation with `[y/N]` in a terminal or **Update**
  and **Not now** in a window. With no way to ask, the check leaves the installation alone.
  When Cinder's launcher on Linux runs the check and updates are automatic, as they are by default, it doesn't ask: it leaves
  the release to [Cinder's updater](updater.md#linux).
  Passing `--yes` without `--gui` confirms the update in advance.
  On Windows, `-Gui` asks the watcher to check. The watcher follows the
  [Windows update setting](updater.md#states). While Cinder is paused, it asks in a
  window, unless the user chose automatic updates. Otherwise updates are automatic by default: they go in when Discord with Cinder closes.
  With updates off, use the installer to update manually.
- Known not to work on Linux (`"status": "bad"`): not supported, also with `unlisted: try`. The background check pauses Cinder for
  a build in use that has become bad, and lifts that pause when the list takes it back. The list names a build by its version. A Discord that Cinder
  didn't download only tells the id in its binary, so an entry needs that too (`release`).
- Known not to work (Windows, `"status": "bad"` in the list): never patched, and that goes before a fitting map, an
  earlier "try it" and an earlier skip. The watcher reads the list every 6 hours for the build in use too: when it
  is bad by now, Cinder is paused for it and says so in a window. No Cinder update ends that pause while its list calls the build bad.
- Not supported: asks (window with `--gui`: osascript, zenity/kdialog, WinForms; default first):
  1. **Update Discord, pause Cinder until it supports it** (default). Windows `launcher.json`
     `"paused": "<build>"`, Linux/macOS the `paused` file in the Cinder data folder (line 1 the
     build; on Linux line 2 the binary's `stat -Lc '%s %Y %i'`). That file is the only record of a
     pause: the launchers read it at every start, and install.sh reads it too. Scripts before it was
     the only record also wrote a `paused=` line to `install.conf`. That line is ignored (without
     the file the launcher never paused) and dropped at the next write. Entry points stay with
     Cinder; the launchers start stock Discord for the paused build. The next check after a release
     supports it clears the pause once the required Cinder release is installed.
  2. **Skip this Discord update for now**: a Phoenix the script installed stays where it is. For
     Discord-managed installs on Windows `launcher.json` `"pin"` keeps the last built folder while
     Discord keeps it; on Linux/macOS it is only remembered (`skipped`), see below.
  3. **Update Discord and uninstall Cinder**.
  4. Windows only: **Update Discord and try it with Cinder**. Cinder scans the build by itself. `install.json`
     `"tried"` remembers the answer, so it asks once. Not offered for a build the manifest calls `bad`: such a
     build is never patched, also when a map fits it.

State: `install.conf` and `paused` (sh) / `install.json` + `launcher.json` (ps1) in the Cinder folder. Running the
check again with the same state does nothing new.

On Linux install.sh checks what Discord's app needs before it downloads it: first the processor, the C library and the
program loader (`discord_can_run`, before anything else), then whether programs can run in the two folders (`discord_folders`) and the
libraries and the Vulkan driver (`discord_needs`). The first two stop a real install and are a warning in a dry run. A missing
library is a warning only, as Discord still starts without most of them. What can't be found out is called "not checked" and stops
nothing. `cinder --doctor` prints the same table (`patcher/linux_needs.py`) and also asks `ldd` about Discord's own files.
The list comes from what Discord's binary is linked with and the libraries it names itself; look at it again when a
new Discord build needs another one.

On Linux the launcher's scan also checks that the system can load the runtime (`ldd` on
`libcinder.so`). A runtime built for a newer glibc or libstdc++ than the system has (release builds
target Phoenix's floor, GLIBC 2.35: `runtime/tools/build_linux_release.sh`) would stop Phoenix from
starting at all. Instead the scan fails, the launcher shows "Cinder could not start" and starts
Discord without Cinder, and `cinder --status` names what is missing. Nothing is stamped, so the next
start checks again and a fixed runtime (`cinder --update`) is picked up.

The scan itself is `cinder-scan`, a static binary in `<data>/app` (`scanner/`, Rust; a few seconds).
How it can fail, and what happens then:
- It does not finish in 120 s (`SCAN_TIMEOUT` in `linux.py`): it is killed and the scan fails as
  above (Discord starts without Cinder; the reason is in `launcher.log`).
- It cannot start, dies on a signal, or writes a map or error list that is cut short or of the wrong
  shape: the scan fails with what went wrong.
- A finder fails in itself ("internal error in cinder-scan", a bug rather than a Discord change):
  Cinder starts with what the rest found, and the scan is never cached. It is not stamped the first
  time, so the next start scans once more; a second scan that fails the same way is stamped, so
  Discord does not wait for a scan at every start until Cinder or Discord changes.
- `cinder-scan` is missing or cannot run: the cached scan of this Discord build is used, if there is
  one (same patcher modules); otherwise the scan fails. `cinder --doctor` shows it.

The release bundle is unpacked in the temp folder, where nothing may run (`/tmp` mounted `noexec`).
So install.sh checks its `cinder-scan` by its ELF header, not its x bit, and `linux.py --install`
copies it into `<data>/app`, makes the copy executable and checks it runs there before it replaces
the app. `$CINDER_SCAN` (a scanner to use instead) is read by the scan, and by `--install` only with
`--dev`.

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
`(cinder|cindercore|CinderInstaller)-(windows|linux|macos)-(x86_64|aarch64|arm64).(zip|dll|exe|tar.gz)`;
an os-arch without files is listed under `missing`. The team
publishes the releases.

`manifest.json`: `{schema: 1, name: "cinder", version, build, released, systems: [windows|linux|macos], files: [{name, os, arch, role,
size, sha256, url}], missing: [os-arch], discord: {<os-arch>: {pin, unlisted, builds: {<a.b.c>:
{status: ok|partial, cinder: <min version>, gate: bool, url?, sha256?, size?, built?, release?}}}}}`. `discord` comes from
`install/compat.json`: add a build there when it is tested (with `url`/`sha256`/`size` from Discord's
API when it should be offered as the pin), set `unlisted` to `try` to let unknown builds run. A Linux build with a `url` also needs `built`, when Discord made it:
`python3 patcher/linux_discord.py <binary>` prints it and the `release` id. tools/release.py makes no draft when the Linux pin
stops connecting in less than 5 days.

`systems` names the systems the release has files for (in `manifest.txt` one line `system<tab>linux` each). On Linux the installer
and the updater take only a release that names `linux`, because one key signs the releases of every system. Releases up to 1.0.1
don't have the field, and Windows and macOS don't ask for it. A mirror or a test server for Linux needs a list made by this version or newer.

## Tests (no system changes)

```
OUT=/path/to/a/new/folder                                  # new or empty
python install/tests/make_fixtures.py "$OUT"               # fake release, fake Discord packages and API, fake homes
(  # both runs need these variables, and the scripts below set their own
export CINDER_BASE_URL="$OUT/release" CINDER_FIXTURES="$OUT/fixtures" CINDER_TEST_OS=linux CINDER_TEST_ARCH=x86_64
export CINDER_TEST_HOME="$OUT/home-linux-empty"
sh install/install.sh --dry-run --yes
python install/tests/record.py "$OUT/run.cast" -- sh install/install.sh --dry-run --yes   # asciicast + screen (--at 28 before the --: also at 28 s)
)
sh install/tests/run_sh.sh "$OUT"                                                       # every sh scenario
pwsh -File install/tests/run_windows.ps1 -Fixtures "$OUT" [-Shell powershell.exe] [-Quiet] # console runs, screens saved
python -m pytest install/tests/test_open_discord.py                                     # an open Discord is never replaced or deleted (Linux)
sh install/tests/test_uninstall_keeps.sh                                                # what stays when something cannot be put back
sh installer/mac/tests/uninstall_keeps.sh                                              # the same for Cinder Installer.app (macOS)
pwsh -File install/tests/test_swap_recovery.ps1                                        # a cut-short app swap is put back
pwsh -File install/tests/test_download_folder.ps1                                      # -Dir never takes one of Cinder's own folders
powershell -File install/tests/test_uninstall_setup.ps1                                      # an uninstall after a setup that was cut off
powershell -File install/tests/test_restore_shortcuts.ps1                               # Discord's shortcuts back, also without a backup
powershell -File install/tests/test_entry_points_last.ps1                               # a failed install leaves the shortcuts, links and entries as they were
powershell -File install/tests/test_uninstall_files.ps1                                 # what -Uninstall removes and keeps
powershell -File install/tests/test_first_build.ps1                                     # what the first build's result says, and whether a watcher runs
powershell -File install/tests/test_map_permission.ps1                                  # a new Discord version: when it asks, and what each answer does
powershell -File install/tests/test_setup_notes.ps1                                     # what it says about "No Access", an older copy of Discord and a scan
powershell -File install/tests/test_failed_download.ps1                                 # a failed download leaves nothing, one that can't fit doesn't start
powershell -File install/tests/test_running_discord.ps1                                 # a check never removes a Discord that runs or can be opened; Discord opens after an uninstall
```

The tests that really install, uninstall or delete refuse to start unless it is one of GitHub's own runners, or a virtual machine made
for this whose user is called `cinder` (the ones under `launcher/tests` also want `CINDER_TEST_VM=1`). So do the ones in `installer\tests`. The other Python tests delete only
in a temporary folder that `tools/testguard.py` makes for the run, and are refused anything else there. The Linux tests find
no Cinder installed on your PC (`docs/building.md`, "Tests").

`irm | iex` takes no flags; for a dry run that way set `CINDER_DRY_RUN=1` (and `CINDER_TEST_HOME`).

`--dry-run` downloads (from the fixtures) and verifies for real and unpacks into a temp folder, which
it says with the size before it starts, and logs every change it would make. `CINDER_TEST_OS`, `CINDER_TEST_ARCH`, `CINDER_TEST_HOME` / `-TestHome`,
`CINDER_TEST_TTY`, `CINDER_TEST_NO_TTY`, `CINDER_TEST_SLOW`, `CINDER_TEST_SCREEN`, `CINDER_TEST_SCREEN_MID` and
`CINDER_TEST_SCAN` (a scan's records to replay in the scan step: `OUT/scan-detail.txt`) and
`CINDER_TEST_WAIT` (seconds of a macOS permission wait in the macOS install step),
`CINDER_TEST_LOG` (where the dry run's log goes), `CINDER_TEST_SYSTEM` (install.sh: a folder that stands in for `/` when it
checks what Discord's app needs), and for install.ps1 `CINDER_TEST_WEB=1` (fixtures
served as file:// URIs through the same web requests a real download makes, not read directly) and
`CINDER_TEST_LNK=1` (shortcuts inside `-TestHome` written for real, so a test reads back their target,
arguments and icon) and `CINDER_TEST_NO_DECODER=1` (no brotli decoder but the last resort:
install.ps1 unpacks with the release's Cinder.exe, which in the fixtures is a small windowed stub
running `launcher/cinder.py --expand-brotli` with the Python that made them; install.sh with Python's
brotli module) only work together with a dry run. `run_windows.ps1` runs both (win-web,
win-lnk): a plain dry run never reaches the https code or a real shortcut, and both broke the first
real install on Windows PowerShell 5.1.
Not covered by them: the arrow-key menus (every test runs with `--yes` or without a terminal), and
real installs on Linux and macOS. On Linux `run_sh.sh` does run install.sh's unpack and install steps
for real once (the real patcher, a stand-in `cinder-scan` built with `cc`, a made-up home), from a
temp folder on a `noexec` tmpfs where unprivileged user namespaces allow one, and through a `tar`
that drops the x bit.

What several files need is kept in one place where they can share code:
- `sha256_file` is `patcher/buildinfo.py`'s; `linux.py` and `install/make_manifest.py` import it.
- `patcher_hash` is one hasher in `buildinfo.py` over two file lists, because each list keys its own
  cache. `linux.py` hashes the modules the Linux app is made of (`app_modules`) for
  `symbols-cache.json`. The Windows and macOS builds hash `buildinfo.PATCHER_FILES` for `build.json`:
  the modules their scan runs, which the frozen `Cinder.exe` ships. One list would make every install rescan or rebuild once for nothing.
  `test_pkg_hints.py` pins both digests.
- Package hints: `linux.py` `PKGS`/`INSTALL_CMD` is the table, and `linux_needs.py` `LIBS`/`PKGS` the one for what Discord's app
  needs (`patcher/tests/test_linux_needs.py` compares it with install.sh's). `install.sh` (`pkg_names`, `pkg_cmd`)
  and `install-linux.sh` (`pkgs_for`) are standalone shell, so they keep their own
  copies, and `patcher/tests/test_pkg_hints.py` runs them with each package manager stubbed and
  compares the results.

CinderInstaller.exe's choice of Phoenix, and what it writes to `launcher.json` and `discord://`:
`installer\tests\phoenix_test.cmd` (Windows with Visual Studio's C++ tools; temp folders and a registry
key of its own).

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

1. **Access gate only, on Linux**: a start that opens the gate and loads nothing else of Cinder, so that install.sh can add a
   "Cinder (access gate only)" entry, as Windows has with `--gate-only`.
2. **Access gate on macOS**: what Linux has, for the arm64 Mach-O (a finder in the mac scanner, the change in the
   mac runtime).
3. **Access gate on Windows 2.0.101652**: run `python patcher/phxpatch.py access-check` on its
   `Discord.exe`. If it says no, `app_access_gate` needs a way to find the question there.
4. **Vetoing a Phoenix self-update** ("skip this update" for Discord-managed installs): Discord's
   updater writes the new `phoenix-<ver>` folder and `install-state/phoenix.toml` (`next = ...`);
   the launcher's `pin` only holds while the old folder exists. A real veto needs a hook in the
   updater path (vpcore on Windows: the function that applies an update / writes `phoenix.toml`,
   skipped while `launcher.json` has a `hold` build; the macOS equivalent in the mac runtime).
5. **Discord re-taking its entry points**: Discord's updater can recreate `Discord.lnk`, and stock
   Discord may register `discord://` to itself. The new app does that when it starts. The older one didn't in a test on Windows
   (not signed in, not after an update of its own). `--repair` takes them over again. Each
   start through Cinder also takes discord:// back, from a Cinder build and from stock Discord that Cinder
   started itself (paused or falling back), not from one the user started. That works after another Discord took it as well, because Cinder's build registers
   itself first, and the launcher then puts `Cinder.exe` there. The watcher takes the shortcuts
   back while Discord with Cinder is open, and so does a click that finds the regular Discord open. That goes for one you
   pointed at Discord yourself too: if you want an icon that opens Discord without Cinder, choose Alongside. On Linux Phoenix rewrites its
   handler entry at every start too: the runtime puts Cinder's back while it runs, and
   `linux.py --relink` for 2 minutes after a start without Cinder.
