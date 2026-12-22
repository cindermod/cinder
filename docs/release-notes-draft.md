# Cinder for Windows and Linux

**Draft for the first desktop preview. Downloads are not available yet.**

Cinder adds optional features to Discord’s new desktop app, also called Phoenix. For example, you can translate a message without leaving the conversation, or type `^^hi^^` and have BetterFormatting send ʰᶦ. Turn on just the plugins you want.

**Before you install**, check that you can sign in to Phoenix. If Discord shows **No Access**, keep using your regular Discord app. This preview is for Windows x64 and Linux x86-64. iOS and Windows ARM64 are in the works.

## What works today

- **Translate on Windows** can show a translation under a message. Choose **Dismiss** to hide it. Leave **Auto Translate** off to send messages and edits as typed. Only turn it on if you want outgoing text translated. Translation sends text to the provider you choose.
- **BetterFormatting** applies text styles when you send a message. With the plugin enabled, try the example above in a test chat. Phoenix doesn’t show a formatting toolbar.
- **Linux** has a working plugin loader. A test of Discord Stable 2.0.101989 loaded 98 plugins and displayed icons in text. That count measures startup. Individual features still depend on the Discord build.

## Install alongside Discord

After the preview is released, start at the [Cinder install page](https://cinder.inimi.dev/install). Choose **Stable** if that’s the Discord you normally use. Keep the two shortcuts separate so you can switch back easily.

| System | Install | Open Cinder |
| --- | --- | --- |
| Windows x64 | With Phoenix installed, open the Windows installer, select **Stable**, then **Install**. If you need the PowerShell installer instead, save `install.ps1` and run `.\install.ps1 -Mode Alongside` from its folder. | Open **Cinder** from the Start menu. |
| Linux x86-64 | Save `install.sh`. In its folder, run `sh ./install.sh --mode alongside`. Read the plan before confirming. | Choose **Cinder** in your app menu or run `cinder` in a terminal. |

The Windows graphical installer adds a separate shortcut. The PowerShell installer defaults to **Replace** on a first Stable install, which makes the Discord shortcut open Cinder. The command above selects **Alongside** explicitly.

Sign in and look for **Welcome to Cinder**. On a supported build, go to **User Settings → Cinder Settings → Plugins**. Turn on one plugin and try it before enabling more. The welcome can also appear as a banner or notification. Once dismissed, it stays hidden while you keep your local settings.

## Known limits

**Discord updates can change which plugins work.** Setup may take longer after an update while Cinder checks the new version. If a matching patch map is available, Cinder can use it automatically. You don’t need to download one yourself.

- **Windows** has partial support on 2.0.101652 and 2.0.101989. On the latter, the compatibility record lists missing settings pages, themes, menu items and message clicks. If you don’t see Cinder Settings, check the exact Discord build before reinstalling.
- **NotificationVolume on Windows** can make join, leave, mute and unmute sounds quieter than expected. In a sandbox test, setting the slider to 50% produced about a quarter of the normal signal amplitude. Leave it at 100% to keep the default level.
- **Linux** has partial support on 2.0.101989. Plugin message menus, message clicks and slash commands are among the missing features in the recorded test. Some notices only appear in the log. Don’t assume a Windows demonstration will work on Linux.

**Not fully tested** means a specific behavior still needs a real check. The outstanding checks for recently merged changes are listed below.

| Plugin | What still needs confirmation |
| --- | --- |
| Translate | Delivery on Linux and recovery from a real translation provider outage. |
| NotificationVolume | Recheck join, leave, mute and unmute at 25%, 50% and 100%. Measure notifications and incoming rings separately. |
| DisableCallIdle | Staying connected when left alone in an idle DM call. |
| VolumeBooster | Restoring a volume above 200% after a restart. |
| NoPendingCount | Hiding counts for real pending requests. |
| OverrideForumDefaults | The layout and order shown when opening a forum. |
| PictureInPicture | A floating player while a video is playing. |
| SpotifyCrack | The new diagnostic entry during actual playback. |

## Update, switch back or remove Cinder

| Goal | Windows | Linux |
| --- | --- | --- |
| Update | Open the latest Windows installer and choose **Repair / Update**. For a PowerShell install, run `& "$env:LOCALAPPDATA\Cinder\install.ps1" -Update`. | Run `cinder --update` for a script install. |
| Use regular Discord | Quit Cinder completely and use your original Discord shortcut if you installed alongside. | Quit Cinder and open your original Discord app if you installed alongside. |
| Remove Cinder | Open **Settings → Apps → Installed apps → Cinder → Uninstall**. Windows 10 calls this **Apps & features**. | Run `cinder --uninstall`. |

If a Discord update stops Cinder working, choose **Pause Cinder** when offered to use Discord without plugins. If you chose **Replace**, rerun setup in **Alongside** mode or uninstall Cinder to restore the normal shortcuts. Switching back here means opening regular Discord. This preview has no tested manual downgrade procedure for older Cinder versions.

To keep your preferences, leave the option to delete settings unchecked and avoid `--purge` or `-Purge`. If asked about a copy of Phoenix downloaded by Cinder, choose **Keep it** to continue using that copy.

## Get help

Email [contact@inimi.dev](mailto:contact@inimi.dev) or, if you have repository access, [report a bug](https://github.com/cindermod/cinder/issues/new). Include your OS, the Discord and Cinder versions, the plugin name, what you tried and what happened. Leave out private chats, credentials and unedited logs. For security issues, email [security@inimi.dev](mailto:security@inimi.dev) privately with a subject starting with `[CINDER]`.

## For plugin authors

Read the [plugin guide](writing-plugins.md). From a checkout with the JavaScript test dependencies installed, run `node runtime/test/run_all.mjs betterformatting translate plugintimers`. The tests cover text formatting, immediate send behavior with Auto Translate off and plugin timer cleanup. Use a separate live check on every desktop platform you claim to support. A simulated host can exercise your code even when a particular Discord build lacks the menu or event it needs.

---

## Maintainer evidence · remove this section before publishing

This draft covers [main at b4e77bef](https://github.com/cindermod/cinder/tree/b4e77bef963f722a45077f2f9c6f47979f72e728). The version and final download links are deliberately unset. See the [119-plugin test inventory](plugin-live-audit.md) for individual checks.

| Claim | Evidence and limits |
| --- | --- |
| Translate | [Windows Sandbox and 35 JavaScript checks](https://github.com/cindermod/cinder/pull/269#pullrequestreview-6452502416). The [plugin source](../runtime/plugins/translate/index.tsx) lists the services. The sandbox covered a Spanish message arriving in English, ordinary messages and edits with translation off, dismissal and switching the plugin off. |
| BetterFormatting | [17 JavaScript assertions](../runtime/test/betterformatting_test.mjs) include the superscript example. The [live record](plugin-status.md) covers formatting on send. |
| Compatibility and Linux startup | [Build records](../install/compat.json) distinguish Linux and Windows even for the same version. They describe particular tested builds. Recheck the release candidate on both platforms. |
| First launch, updates and returning to Discord | [17 welcome checks](../runtime/test/welcome_test.mjs), [71 updater checks](../runtime/test/updater_test.mjs), [launcher tests](../launcher/tests/test_launcher.py) and [Linux install tests](../patcher/tests/test_linux_install.py). The launcher, Linux installation and Linux map suites together passed 254 tests on macOS with four Windows-only skips. |
| Installation steps | [Installer guide](install.md), [Linux and macOS dry runs](../install/tests/run_sh.sh), [PowerShell fixtures](../install/tests/run_windows.ps1) and the [Windows installer](../installer/installer.cpp). The shell harness passed 142 checks with fixtures at 3a3d95c2 plus the isolated harness change in [#310](https://github.com/cindermod/cinder/pull/310). Simulations do not establish a successful release installation. |
| Known gaps | [Voice cue measurements](https://github.com/cindermod/cinder/issues/319), [live check plan](https://github.com/cindermod/cinder/blob/b4e77bef963f722a45077f2f9c6f47979f72e728/docs/live-session.md) and merge records for #212, #213, #214, #217, #229, #230, #231, #250 and #269. |
| Author guidance | The three named test files passed 77 assertions on Node 26.15.1. The welcome and updater suites bring the five-file total to 165. |

**Still unverified for the release candidate** — real downloads and checksums from the public site, fresh install and sign-in, visible welcome and plugin choices, upgrading an existing installation, failure recovery, shortcut restoration, uninstall and retained settings on both platforms. Verify the download names, selected builds and version before publishing. The support addresses and platform plans come from the project team. Confirm mail delivery separately. No release date is promised.
