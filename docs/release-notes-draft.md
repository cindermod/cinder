# Cinder · Experimental preview (draft)

<!-- A longer text to paste into the release on GitHub by hand. Put the version in the title and check every line first.
tools/release.py --notes doesn't take it: that needs plain text. The Linux part in that form is release-notes-linux.txt. -->

Cinder adds plugins and themes to Phoenix, Discord’s native desktop app. You can try it alongside Discord and keep your usual Discord shortcut. Your account needs access to Phoenix.

Cinder is an independent client mod. Client mods are against [Discord’s Terms of Service](https://discord.com/terms) and can put your account at risk.

**Compatibility varies by Discord build.** The installer’s recommended versions, 2.0.102170 on Windows and 2.0.102204 on Linux, have partial support. Some Windows builds lack the Cinder settings page. On Linux, text at names in the member and DM lists and slash commands are missing. If a Discord update breaks a plugin, launch Discord normally while you wait for a compatible Cinder update.

## Try Cinder alongside Discord

Use the downloads from this release for Discord Stable. On Windows, use the PowerShell command: it also gets Discord's native desktop app if you don't have it. The Windows installer needs that app on the PC already and may miss a copy downloaded by the PowerShell installer. If it reports that Discord is missing, keep your existing installation and ask for help.

| | Windows x64 | Linux x86-64 |
|---|---|---|
| Download | Nothing. Only if you already have Phoenix: [Windows installer](https://github.com/cindermod/cinder/releases/latest/download/CinderInstaller-windows-x86_64.exe) | [install.sh](https://cinder.inimi.dev/dl/linux/install.sh) |
| Install | Open PowerShell from the Start menu, paste `irm https://cinder.inimi.dev/dl/install.ps1 \| iex` and press Enter. With the installer: open it, select Stable and follow the prompts | In the download folder run `sh ./install.sh --mode alongside` |
| Start | Open **Cinder** in the Start menu | Open **Cinder** in the app menu or run `cinder` |
| Update | Accept the update prompt or download the latest Windows installer | Open **User Settings → Cinder Settings → Plugins → Updater**, select **Update now**, then **Restart**. Or quit Discord and run `cinder --update` |
| Remove | **Settings → Apps → Installed apps → Cinder → Uninstall** | Quit Discord and run `cinder --uninstall` |

If the installer offers a mode, **Alongside** leaves Discord’s shortcuts in place. **Replace** makes those shortcuts start Cinder. Choose Alongside if you want to switch between the two.

The default update setting asks before installing a Cinder update.

After signing in, look for **Welcome to Cinder**. On supported builds, open **User Settings → Cinder Settings → Plugins** to choose your plugins.

Removing Cinder keeps your settings and plugins by default. If Cinder downloaded Phoenix and asks whether to remove it too, choose **Keep it** to retain that copy.

## On a Mac with Apple silicon

Install Discord, open it once and quit. Download `CinderInstaller-macos-arm64.zip` from this release, expand it and open **Cinder Installer**. macOS blocks it the first time because it is not notarized: see [Install on a Mac](mac-install.md#for-users). Clear **Open Cinder when Discord opens** if you want to keep your usual Discord shortcut. Choose **Install**, then open **Cinder** in your Applications folder. You may need to sign in again.

Hold **Option** while opening Cinder to use ordinary Discord once. To switch back permanently, open the installer, clear **Open Cinder when Discord opens** and select **Repair / Update**. Check that the Discord shortcut opens the app you expect before removing Cinder.

Keep the installer. Use its **Uninstall** button and leave the settings deletion box unchecked to keep your plugins and preferences. If restoring the Dock or links fails, keep the recovery files and contact support before trying again. This release has no Intel Mac download.

## What we tested

We checked the release layout and checksums with sample files and ran the Linux installer in dry-run mode on macOS. The Apple silicon dry run covered installation, repair, update and removal with sample files. We also simulated a Windows update and rollback. These dry runs did not launch the native installers or Discord.
