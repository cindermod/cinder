<h1 align="center">
  <img src="docs/readme/lookout.svg" width="100%" alt="Cinder">
</h1>

<p align="center">
  <strong>Plugins and themes for Phoenix, Discord’s native desktop app.</strong><br>
  Pin a chat. Hide your typing indicator. Pick your colors.
</p>

<p align="center">
  <a href="#get-cinder"><strong>Get Cinder</strong></a> &nbsp; · &nbsp;
  <a href="PROGRESS.md">Plugins</a> &nbsp; · &nbsp;
  <a href="docs/writing-plugins.md">Develop</a> &nbsp; · &nbsp;
  <a href="https://cinder.inimi.dev/">Website</a> &nbsp; · &nbsp;
  <a href="https://discord.gg/qjFwxh7JRA">Discord</a> &nbsp; · &nbsp;
  <a href="#contact">Contact</a>
</p>

## Get Cinder

**Cinder is out for Windows and Linux.** The Mac comes later. Until then you can build Cinder there from source,
if you have access to Phoenix.

**[Install on Windows](https://cinder.inimi.dev/install#windows-primary)** · Windows 11, 64-bit (x64) ·
[What’s in it and what doesn’t work yet](https://github.com/cindermod/cinder/releases/latest)

**[Install on Linux](https://cinder.inimi.dev/install#linux-primary)** · 64-bit (x86-64), such as Ubuntu 22.04, Debian 12, Fedora 36 or newer ·
[Which plugins work there](docs/linux-plugins.md)

The guide shows every step. It uses [the PowerShell command](#install-with-powershell) or [the one for Linux](#install-on-linux)
below. Both also get Phoenix, Discord’s new desktop app, if you don’t have it.

| System | Release | What works today |
| --- | --- | --- |
| Windows x64 | [Install](https://cinder.inimi.dev/install#windows-primary) or [build from source](docs/development.md#windows) | The widest plugin support, including custom menus. Themes work. |
| Linux x86-64 | [Install](https://cinder.inimi.dev/install#linux-primary) or [build from source](docs/development.md#linux) | Plugins, themes, toasts and plugin items in right-click menus work. Message decorations and slash commands are missing. |
| Mac · Apple silicon | Not yet. [Build from source](docs/development.md#macos) | Settings, message menus and chat buttons work. Themes are still missing. |

Windows ARM64, iOS and Android have no release and no installable builds yet.

### Install with PowerShell

Open the Start menu, type `PowerShell` and press Enter. Paste this command and press Enter again. You don’t need
administrator rights.

```powershell
irm https://cinder.inimi.dev/dl/install.ps1 | iex
```

The command downloads and runs an installer, and gets Phoenix from Discord if it’s missing. You can read
[the script](install/install.ps1) first. It works in PowerShell 5.1 and 7.

Only if you already have Phoenix and opened it once: there’s also [an installer with a window](https://github.com/cindermod/cinder/releases/latest/download/CinderInstaller-windows-x86_64.exe). It doesn’t
download Phoenix.

### Install on Linux

Open a terminal and run this as your normal user, without `sudo`:

```sh
curl -fsSL https://cinder.inimi.dev/dl/linux/install.sh | sh
```

It asks before it changes anything. You can read [the script](install/install.sh) first. On Ubuntu and Debian there’s also
[a package](https://cinder.inimi.dev/install#linux-other) that needs no terminal.

Discord stops each version of Phoenix 14 days after it was made. If Cinder downloaded yours, it also gets the newer ones by
itself: about 340 MB each, usually every one to two weeks. To be asked first, run `~/.local/bin/cinder --updates notify`.
Discord opens Phoenix to some accounts only. Cinder lets the others in where it can; to leave Discord’s “No Access” page as it
is, run `~/.local/bin/cinder --app-access off`.

Cinder is an independent client mod based on [Vencord](https://github.com/Vendicated/Vencord).
Discord didn’t make or endorse it. Using a modified client is against
[Discord’s Terms of Service](https://discord.com/terms) and can put your account at risk.

## Pick your plugins

When **Welcome to Cinder** appears, open **User Settings → Cinder Settings → Plugins**.
Search for a plugin by name and turn it on. You can change your mind at any time.

![Illustration of the Plugins page with PinDMs, SilentTyping and SendTimestamps on and FavoriteEmojiFirst off](docs/readme/plugins.svg)

*Illustration of the settings page with example choices. Availability varies by platform and Discord build.*

- **PinDMs** groups favorite chats below Discord’s own pins.
- **SilentTyping** lets you write without showing the typing indicator.
- **SendTimestamps** lets you pick a time once. Each reader sees it in their own time zone.
- **FavoriteEmojiFirst** puts your favorites at the top when you type `:`.

On Linux, PinDMs and FavoriteEmojiFirst don’t work yet, and SilentTyping and SendTimestamps work in part.
[What each plugin can do on Linux](docs/linux-plugins.md).

On Windows and Linux, try [a small JSON theme](docs/themes.md). In **Cinder Settings → Themes**, choose
**Open Themes Folder**, put the file there, choose **Reload Themes** and switch it on.

The [progress table](PROGRESS.md) covers 203 plugins and features. It counts 86 as done,
9 built into Cinder and 53 with partial support. These ratings refer to Windows unless a row says otherwise.
Some plugins haven’t been checked in a real Discord yet. Their rows say so.

## Keep regular Discord handy

Cinder leaves the original Discord app files in place. On Windows and macOS it runs a
separate copy. On Linux it loads Cinder when you start Discord through the launcher.

Discord opens Phoenix to some accounts only. On Windows, both installers change that check in Cinder’s copy, on the
versions the patch was made for. You can turn that off: a checkbox in the installer window, a question or `-Gate Leave` in `install.ps1`. On Linux, Cinder changes it in
the running Discord, where it finds the exact place, and leaves Discord’s files alone. The installer says so before it downloads anything.
`~/.local/bin/cinder --app-access off` keeps Discord’s check, from Discord’s next start on. On Mac, Cinder doesn’t change it. [SECURITY.md](SECURITY.md) has the details.

For a source build, the Windows launcher gives you a separate way to open Cinder.
On Linux, use `./install-linux.sh --desktop-id none` to leave your current menu entry
and links alone. On Mac, clear **Open Cinder when Discord opens** to keep both choices.

There are two ways to open it. On Windows, Replace is the default. On Linux, `--mode` chooses:

- **Replace:** your usual Discord icon opens Discord with Cinder.
- **Alongside:** Cinder gets its own icon, and Discord’s shortcuts stay as they are. On
  Windows, choose it in the installer window or add `-Mode Alongside` to the PowerShell command.

[Compare startup options](docs/install.md#which-shortcut-should-i-use).

To switch back, quit Cinder and use the uninstall option for your setup.

- **Windows** — [Remove the source shortcut](docs/development.md#windows) or uninstall a packaged build from **Installed apps**.
- **Linux** — Run `cinder --uninstall`.
- **macOS** — Open **Cinder Installer** and choose **Uninstall**.

The uninstallers keep settings by default. If Cinder downloaded a copy of Phoenix,
[check what to keep](docs/install.md#options) before removing it.

## Privacy

Plugins run inside your signed-in client. They can read messages, make requests as you
and send data to other services. For example, a translation plugin can send text to a
translation provider. Only install plugins you trust.

Cinder has no usage tracking of its own. Before you turn on any plugin, it contacts:

- `cinder.inimi.dev/dl` (on Linux `cinder.inimi.dev/dl/linux`) for new Cinder versions: every 6 hours on Windows and Linux, and when Discord has updated.
  On Windows, the updater runs with Discord. Replace follows Discord's existing startup preference.
  A Mac only checks after a Discord update, and only if you installed Cinder with the shell command. On Linux,
  `cinder --updates off` turns the 6-hour check off. On Windows, `"updates": "off"` in
  `%LOCALAPPDATA%\Cinder\launcher.json` stops Cinder from looking for and installing new versions. It still reads the
  release list every 6 hours while Discord is open, to see whether your version of Discord is known not to work with Cinder.
  Cinder downloads new versions by itself, and installs them when you close Discord on Windows and when Discord starts on Linux.
  The switch in the Updater plugin’s settings turns that off, and Cinder asks you first.
- `cinder.inimi.dev/maps` for patch maps that fit your version of Discord, on Windows and Linux: when Discord or Cinder
  has updated, and every 6 hours for a corrected one. `CINDER_MAP_URL=off` turns it off.
- Discord’s own download servers, when the installer looks for or downloads Phoenix. On Windows, Cinder also asks every
  6 hours while Discord is open which version is the newest, or sooner when it got no answer or your version is too old.
  On Linux, if the installer downloaded your Discord, Cinder downloads a newer one by itself when yours ends within 7 days, has ended
  or doesn’t work with Cinder. With `cinder --updates notify` it only does so after you say yes. It asks Discord which version is
  the newest when yours ends within 3 days, has ended or doesn’t work with Cinder. `cinder --updates off` turns both off.
- GitHub, when you open the Windows installer window: it looks for a newer installer, and downloads it if you choose so.
- PyPI, on Linux, only when Cinder or its installer has to unpack Phoenix and finds nothing that can. It then gets Python’s `brotli`
  package with pip, which also tells PyPI your Python version, system and processor type.

These are plain downloads. The server sees your IP address, the name of the program and which file it asks for, and
nothing about your account or messages.

Plugins you turn on can contact other services. SpotifyControls and SpotifyShareCommands, for example, ask Spotify
about what you play, with the Spotify account you connected to Discord.

Cinder switches off Discord’s crash reports (Sentry) in the copy or session it starts. The built-in NoTrack plugin removes
most of Discord’s analytics. [SECURITY.md](SECURITY.md#what-cinder-contacts) has the details.

Cinder stores settings and logs on your device. Check logs for personal information
before sharing them. Read [how Cinder handles your data](https://cinder.inimi.dev/security)
or [report a security issue privately](SECURITY.md).

## Make a plugin

You can try [your first plugin](docs/writing-plugins.md#your-first-plugin) without opening
Discord. The tutorial starts with a few lines of TypeScript and a test that runs on a
simulated desktop. Then it walks you through adding a message menu action.

For work on Cinder itself, start with the [repository tour and launcher guide](docs/development.md),
[build and test instructions](docs/building.md) and [contribution guide](CONTRIBUTING.md).

Using an AI? Point it to [AGENTS.md](AGENTS.md): what Cinder is, what is in scope and how to check the work.

## How it’s made

Discord’s new client, Phoenix, is one huge native program with no public source code, and any update can move everything
around. Keeping a mod working on it means digging through machine code again and again.

That’s a lot for a small team, so we built Cinder around AI agents. They take apart new versions, track down what moved
and write most of the code. The people steering them are experienced developers: we decide what gets built, how it should
work and what ships.

Changes are reviewed by a separate agent that didn’t write them, and changes to the core are tested in a real Discord
environment before they go in. The code is all here, so you can check it yourself.

## Contact

- **Discord:** join our [Discord server](https://discord.gg/qjFwxh7JRA) for questions, help and ideas.
- **Email:** write to [contact@inimi.dev](mailto:contact@inimi.dev) if you’d rather not use Discord.
- **Bugs:** [open an issue](https://github.com/cindermod/cinder/issues) or tell us in the Discord server.
- **Security problems:** please [report them privately](SECURITY.md) instead.

## Credits and license

Cinder builds on **[Vencord](https://github.com/Vendicated/Vencord)**. Thank you to its
authors and plugin developers for the code and ideas behind many of these features.

[DiscordPhoenixPatcher](https://github.com/Vendicated/DiscordPhoenixPatcher) showed how to patch Phoenix. Thank you!

Cinder is free software under [GNU GPL v3 or later](LICENSE) (`GPL-3.0-or-later`).
See [third-party credits and licenses](THIRD_PARTY_NOTICES.md) for the other projects it uses.
