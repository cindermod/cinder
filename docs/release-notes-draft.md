# Cinder 1.5.0 · Experimental preview (draft)

Cinder adds plugins and themes to Phoenix, Discord’s native desktop app. You can try it alongside Discord and keep your usual Discord shortcut. Your account needs access to Phoenix.

Cinder is an independent client mod. Client mods are against [Discord’s Terms of Service](https://discord.com/terms) and can put your account at risk.

**Compatibility varies by Discord build.** The installer’s recommended versions, 2.0.102170 on Windows and Linux, have partial support. Some Windows builds lack the Cinder settings page. If a Discord update breaks a plugin, launch Discord normally while you wait for a compatible Cinder update.

## Try Cinder alongside Discord

Use the downloads from this release for Discord Stable. On Windows, check that Discord's native desktop app is installed by Discord first. The Windows installer may miss a copy downloaded by the PowerShell installer. If it reports that Discord is missing, keep your existing installation and ask for help.

| | Windows x64 | Linux x86-64 |
|---|---|---|
| Download | [Windows installer](https://github.com/cindermod/cinder/releases/latest/download/CinderInstaller-windows-x86_64.exe) | [install.sh](https://cinder.inimi.dev/dl/install.sh) |
| Install | Open the downloaded installer, select Stable and follow the prompts | In the download folder run `sh ./install.sh --mode alongside` |
| Start | Open **Cinder** in the Start menu | Open **Cinder** in the app menu or run `cinder` |
| Update | Accept the update prompt or download the latest Windows installer | `cinder --update` |
| Remove | **Settings → Apps → Installed apps → Cinder → Uninstall** | `cinder --uninstall` |

If the installer offers a mode, **Alongside** leaves Discord’s shortcuts in place. **Replace** makes those shortcuts start Cinder. Choose Alongside if you want to switch between the two.

On Windows, the default update setting asks before installing a Cinder update. On Linux it looks for a new version when Discord starts, at most every 6 hours, and asks too: choose **Update now** on the Updater plugin’s page, or run the update command above.

After signing in, look for **Welcome to Cinder**. On supported builds, open **User Settings → Cinder Settings → Plugins** to choose your plugins.

Removing Cinder keeps your settings and plugins by default. If Cinder downloaded Phoenix and asks whether to remove it too, choose **Keep it** to retain that copy.

## On a Mac with Apple silicon

Install Discord, open it once and quit. Download `CinderInstaller-macos-arm64.zip` from this release, expand it and open **Cinder Installer**. macOS blocks it the first time because it is not notarized: see [Install on a Mac](mac-install.md#for-users). Clear **Open Cinder when Discord opens** if you want to keep your usual Discord shortcut. Choose **Install**, then open **Cinder** in your Applications folder. You may need to sign in again.

Hold **Option** while opening Cinder to use ordinary Discord once. To switch back permanently, open the installer, clear **Open Cinder when Discord opens** and select **Repair / Update**. Check that the Discord shortcut opens the app you expect before removing Cinder.

Keep the installer. Use its **Uninstall** button and leave the settings deletion box unchecked to keep your plugins and preferences. If restoring the Dock or links fails, keep the recovery files and contact support before trying again. This release has no Intel Mac download.

## What we tested

We checked the release layout and checksums with sample files and ran the Linux installer in dry-run mode on macOS. The Apple silicon dry run covered installation, repair, update and removal with sample files. We also simulated a Windows update and rollback. These dry runs did not launch the native installers or Discord.

On Linux we ran Cinder in Discord’s own client, 2.0.102170 and 2.0.101989, offline with a made-up account: every plugin, the settings pages, 76 starts, and an install and update from a made-up release. [What works on Linux](linux-status.md) lists all of it. We did not try it with a real account, a real graphics card, sound or a tray.
