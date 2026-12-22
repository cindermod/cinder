# Cinder 0.60.3 · Experimental preview (draft)

Cinder adds plugins and themes to Phoenix, Discord’s native desktop app. You can try it alongside Discord and keep your usual Discord shortcut. Your account needs access to Phoenix.

**Compatibility varies by Discord build.** The installer’s recommended versions, 2.0.101652 on Windows and 2.0.101989 on Linux, have partial support. Some Windows builds lack the Cinder settings page. On Linux, some plugin menus and slash commands are unavailable. If a Discord update breaks a plugin, launch Discord normally while you wait for a compatible Cinder update.

## Try Cinder alongside Discord

Once the release is available, save the installer for your system and open a terminal in the download folder. These instructions cover Discord Stable. The installer can offer to download Phoenix from Discord if you need it.

| | Windows x64 · PowerShell | Linux x86-64 · Terminal |
|---|---|---|
| Download | [install.ps1](https://cinder.inimi.dev/dl/install.ps1) | [install.sh](https://cinder.inimi.dev/dl/install.sh) |
| Install | `.\install.ps1 -Mode Alongside` | `sh ./install.sh --mode alongside` |
| Start | Open **Cinder** in the Start menu | Open **Cinder** in the app menu or run `cinder` |
| Update | `& "$env:LOCALAPPDATA\Cinder\install.ps1" -Update` | `cinder --update` |
| Remove | **Settings → Apps → Installed apps → Cinder → Uninstall** | `cinder --uninstall` |

**Alongside** leaves Discord’s shortcuts in place. **Replace** makes those shortcuts start Cinder. Choose Alongside if you want to switch between the two.

On Windows, the default update setting asks before installing a Cinder update. On Linux, run the update command above when you want the new version.

After signing in, look for **Welcome to Cinder**. On supported builds, open **User Settings → Cinder Settings → Plugins** to choose your plugins.

Removing Cinder keeps your settings and plugins by default. If Cinder downloaded Phoenix and asks whether to remove it too, choose **Keep it** to retain that copy.

## What we tested

We checked the release layout and checksums with sample files and ran the Linux installer in dry-run mode on macOS. We also simulated a Windows update and rollback with sample files. This rehearsal did not run the Windows installer or launch Discord on either system.
