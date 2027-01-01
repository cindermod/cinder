# When Cinder can't start

What happens to Discord when something is wrong, what you see, and what helps. For the installed launchers on Windows and
Linux. macOS has its own part in [mac-install.md](mac-install.md).

This page describes the newest Cinder. An older one may do less: before 1.0.0 it could stop without a message, or replace
damaged settings with defaults.

"Opens" means that the launcher starts the program: whether Discord then connects or signs in is another matter.
"Without Cinder" is your normal Discord, just as it was installed.

## On Linux: Discord with Cinder's plugins off, this once

A plugin or a theme that makes Discord crash or hang can be turned off again from Discord itself. Quit Discord and run
`cinder --safe`, or right-click its icon in the app menu and choose **Start with Cinder's plugins off** (not every desktop has that
there). Cinder and its settings pages are there, and your plugins and themes are off for this start. What you turned on stays saved.
Turn off what you added or changed last, on Cinder's own pages in Discord's settings, then restart Discord. After two crashes in a
row Cinder does this by itself.

Only what Cinder itself needs stays as it was, and NoTrack. Other plugins that protect something of yours, for example by not sending
that you are typing, are off too: a notice in Discord names the ones you had turned on.

## The way out: Discord without Cinder, this once

Quit Discord completely first, also in the tray. Otherwise you can end up with two Discords open on Windows, one with Cinder and one
without. On Linux, Cinder opens nothing then and says that Discord is still running.

- **Windows:** press Windows+R and enter this. For PTB and Canary the folder is `Cinder\ptb\app` or `Cinder\canary\app`:

  ```
  "%LOCALAPPDATA%\Cinder\app\Cinder.exe" --stock
  ```

- **Linux:** run this in a terminal, or `~/.local/bin/cinder --stock` if `cinder` isn't found:

  ```
  cinder --stock
  ```

  Your settings stay as they are, and Cinder's pages are missing from Discord's settings for this start. If you still see them there, your
  Cinder is older than this command.

  **If that doesn't open Discord,** start Discord's own program yourself. `cinder --status` shows its path in the line `Discord`.
  **If it says that Cinder isn't installed,** `linux.json` is probably damaged and there is no path to show. Then look in the folder
  of Discord's new app yourself: the program is `bin/discord-phoenix`, or `bin/DiscordDevelopment` in some builds. A copy that Cinder downloaded is in
  `~/.local/opt/cinder-phoenix`, unless you chose another folder with `--dir`. The lines `phoenix` and `phoenix_owned` in `install.conf`, in
  the data folder chosen when you installed Cinder (normally `~/.local/share/cinder`), name it too, if you used the one-line installer. **If it tells you about a private data folder instead,** do what it says, then it shows the path again. To repair Cinder: the row **`linux.json` is damaged** [below](#linux).

**Discord's usual shortcut is only a way out if Cinder is installed alongside it.** In Replace mode it starts Cinder, and so do
`discord://` links and, on Linux, the command `discord`. On Windows, your regular Discord may take the links back, for
example after its own update. Opening Discord with Cinder once puts that right. Which mode you have depends on how you installed it:

| Installed with | Discord's usual shortcut |
|---|---|
| Windows, for normal Discord, with the PowerShell command or `CinderInstaller.exe` (the window) | starts Cinder (Replace), unless you chose Alongside (`-Mode Alongside` in PowerShell) |
| Windows, for PTB or Canary | always opens Discord without Cinder |
| Linux | starts Cinder if you already used Discord's new app (Phoenix), also when the regular Discord is installed as well. Without the new app: the regular Discord opens if there is one, else Cinder. `--mode` changes it |

That is for a first install: a later one keeps what was chosen before, also from the window. If you aren't sure, use the
way for your system above: it works in both modes, on Linux also while `linux.json` is damaged. The next start with Cinder's shortcut is with Cinder again.

To stay without Cinder, install it again with Alongside (in the Windows installer window, or `-Mode Alongside`; Linux: `--mode alongside`), or uninstall it. Both put the shortcut back.
Your settings stay ([install.md](install.md#modes)).

## Windows

| What is wrong | Does Discord open? | What you see, and what helps |
|---|---|---|
| **Cinder can't get ready for this Discord,** for example after a Discord update | Yes, if you say so | "Cinder could not prepare Discord ... to run with plugins", the reason, and whether to start without Cinder. After a Yes to a reason that would be the same again, it opens without Cinder until Discord or Cinder updates. To try sooner: Start menu, **Cinder (try again)** |
| **Getting ready takes long or hangs** | Yes, if you click | The progress window has **Open Discord without Cinder now**. Cinder goes on getting ready for the next start |
| **Discord is new and Cinder has to check it first,** and its background part isn't running | Yes, if you click | After a moment "Cinder is checking whether it works with this version of Discord", with the same button. The check goes on, and counts from the next start |
| **The Discord that Cinder downloaded is too old to work,** because you haven't opened it for a few weeks | Yes, with the new Discord | "This version of Discord is too old, so Cinder is getting the new one." This can take a few minutes, and Discord opens when it is done. The window has no button for Discord without Cinder, as that would open the old one |
| **The PC went off while a Cinder update went in** | Yes | Nothing to do: open Discord as usual. The new Cinder opens it, and the update is done. If the new one can't get Discord ready, the Cinder from before comes back and opens it. If the power went in the moment when Cinder's files were being swapped, Windows starts a repair once at the next sign-in, which puts the Cinder from before back |
| **A Cinder update is still waiting,** because Windows was shut down while Discord was open, or you open Discord again right after closing it | Yes, after the update | "Cinder is putting in its update. Discord opens when it is done." If the update fails, Discord opens too |
| **Nothing seems to happen at the very first start,** because Windows checks the new Discord file | Yes | After a moment "Discord is starting", until Discord's own window is there. This can take a few minutes once. Another click only brings that window to the front. After 5 minutes, another click offers Discord without Cinder |
| **You start Cinder twice** | Yes | The second start says "Cinder is already getting Discord ready" and has the same button. It ends by itself when Discord opens. The link you clicked isn't lost, unless you close that window |
| **Your regular Discord is open already,** maybe only in the tray, and its icon opens Cinder (Replace) | Yes | "Discord is open without Cinder. Close it and open it with Cinder?" **Keep it open** brings it to the front. **Open with Cinder** closes it, by force if it doesn't close by itself, and a call in it ends. If that doesn't work, or its updater is running, Cinder says "Discord is still open, so Cinder didn't open a second one." Quit Discord with its icon next to the clock, then open it again. If an update rewrote your Discord startup entry, use Repair / Update to apply Replace again |
| **Discord closes twice in a row** within 90 seconds after a start with Cinder | Yes, if you say so | "Start Discord without Cinder?" Yes: until either one updates, or **Cinder (try again)**. No: another try now. Ending Discord yourself doesn't count |
| **Your usual Discord shortcut opens Discord without Cinder again** (Replace) | Yes, without Cinder | The regular Discord can write its shortcuts anew when it starts. Its icon in the Start menu is read-only with Replace, so that this one stays Cinder's. For the others, or when it still happens: start Discord with Cinder once, from another shortcut (desktop, taskbar, "Discord Inc" in the Start menu): Cinder then points the usual one at itself again, within about 2 minutes. To have an icon that opens Discord without Cinder, choose Alongside in the installer. If all of them open Discord without Cinder, run the installer again, or `install.ps1` with `-Repair` |
| **Cinder has its own icon although you chose Replace,** because the shortcuts could not be set up, or the installer window was closed before it was done | Yes, with Cinder from that icon | The window says that the shortcuts could not be set up the way you chose, if it is still open. Meanwhile, open **Cinder** in the Start menu. To retry, select **Repair / Update** in the installer |
| **Discord no longer opens by itself when you sign in to Windows,** after an update of Cinder or after you uninstalled it | Not by itself | Open Discord once by hand |
| **The log can't be written** | Yes, with Cinder | Nothing. It goes on without a log, and an error message then doesn't name one |
| **The disk is full** | Yes, or if you say so | If Cinder was ready for this Discord, nothing. Else the first row, with the reason. Free some space |
| **`launcher.lock` can't be opened** (no permission, or another program holds it) | Yes, if you say so | "Cinder can't start right now. It couldn't open this file for writing", the file, and whether to open Discord without Cinder this time. Repair the folder's permissions, or close the other program |
| **`cindercore.dll` is gone,** often taken away by a virus scanner | Usually | It is put back from the installed copy. If that one is gone too: the first row. Look into the virus scanner's history, then use Repair in the installer |
| **No network** | Yes | Nothing, if Cinder is ready for this Discord. If it has to get ready first and needs the network for that: the first row |
| **`launcher.json` is damaged** | Usually | No message. Cinder goes on as if the file was empty. **A pause, a pinned version and your own folder are forgotten,** so it can try a Discord version that you had paused. Put a good copy back |
| **`CINDER_DATA_DIR` names a folder that Cinder can't use** (only if you set it yourself) | Yes, without Cinder | "Cinder cannot use the folder that CINDER_DATA_DIR names", and the folder. It has to be the full path of a folder that Cinder can write to, and not a whole drive. Correct it, or remove the variable |

## Linux

| What is wrong | Does Discord open? | What you see, and what helps |
|---|---|---|
| **Cinder can't get ready for this Discord** | Yes, without Cinder | The notice "Cinder could not start". The next start tries again. Only when the scan of Discord itself failed the same way twice in a row, it opens without Cinder until Discord or Cinder updates. To try sooner: `cinder --retry` |
| **The check for a new version gets no answer** | Yes | After 2 seconds "Getting Discord ready. It opens in a moment.", after 10 seconds at most it goes on without the check. `cinder --status` says so |
| **You start Cinder twice** while it gets ready | Yes, both | The second waits for the first, 30 seconds at most (60 while a Cinder update is installed), and then opens Discord with its own link. If that isn't enough: "Cinder is still getting ready", and Discord opens without it this time |
| **Discord crashes twice in a row** within 90 seconds after a start with Cinder | Yes, with plugins and themes off for this start | "Cinder's plugins and themes are off this time". Turn off what you added or changed last, then restart Discord. Ending Discord yourself doesn't count, nor does the system ending it (logout, too little memory) |
| **It crashes with plugins off as well** | Yes, without Cinder | "Discord started without Cinder" with the reason. It stays like that until Discord or Cinder updates. To try sooner: run `cinder --retry`, or right-click its icon in the app menu and choose **Try again with Cinder** (not every desktop has that there: XFCE doesn't) |
| **It crashes twice in a row right after Cinder updated itself** (only with the one-line installer) | Yes, with the Cinder from before | "Cinder ... was taken back". That version isn't installed again; the next one is. Only until the new version once ran for 90 seconds. `cinder --status` and the Updater page say it too |
| **It crashes twice in a row with a new patch map** | Yes, with Cinder | "Cinder is getting ready". Cinder scans Discord itself, which can take a minute, and doesn't use that map again |
| **The disk is full** | Yes | If Cinder was ready, nothing. Else the first row, without a word about the disk. Free some space |
| **`libcinder.so` is gone** | Yes | It is put back from the installed copy. If that one is gone too: "Cinder could not start", at every start until you install Cinder again |
| **`linux.json` is damaged** | Usually | `cinder --status` says that Cinder isn't installed and shows no path, although Cinder may still run, and `cinder --stock` still opens Discord without it. Keep the folder and install again. Until then: [Discord without Cinder](#the-way-out-discord-without-cinder-this-once) |
| **Discord was open already, without Cinder,** for example because another program started it | The open one comes to the front | "Discord was open already, without Cinder", once for each time it runs. Quit Discord completely, also in the tray, then open it again |
| **Others can open Cinder's data folder,** or it belongs to somebody else (only if you chose it with `CINDER_DATA_DIR`, or if it is a link) | Yes, without Cinder | The notice "Starting Discord without Cinder". `cinder --status` says what to do: make the folder private if only Cinder uses it, else choose another one. The normal folder is made private by itself |
| **The data folder is a link to a folder that isn't there,** for example on a disk that isn't connected | Yes, without Cinder | The same notice. Connect the disk, or remove the link and install Cinder again |
| **The path of the data folder isn't UTF-8,** for example on an old disk | Yes, without Cinder | `cinder --status` says so. Rename the folder or choose another one with `CINDER_DATA_DIR`, and install Cinder again |

Without a program for notifications (`notify-send`) you see nothing of all that. The log has the reason, and `cinder --status` what still applies.
**The last three rows are only in `cinder --status`:** the folder is checked before anything is written to the log. Discord's own output (start `cinder` in a terminal) and a notification say it too when the folder turns out wrong only after the start.

## Damaged settings

This is the same on both systems.

- **`settings.json` is broken** (cut off, or not JSON anymore): Cinder starts with its defaults and says so on its page in Discord's settings. The original is kept as `settings.json.damaged-...`, and nothing is overwritten before that worked.
  - **To get your settings back:** the note names `settings.json.last-good.json` if there is a good copy from an earlier start. On Cinder's page choose **Import Settings** and that file.
  - **If the note names no such file,** Cinder found no backup it can use. That doesn't mean there is none: a file that it can't read, or that isn't a valid backup, isn't named either. Look for `settings.json.last-good.json` next to `settings.json`.
    - **It is there:** check that your user may read it and that no other program holds it, then start Discord with Cinder again. The note names it once Cinder can read it. If it still doesn't, the file itself is probably damaged too.
    - **It isn't there:** this version never had a good start before, or somebody deleted it. Then only the damaged copy is left: a text editor may show what can still be saved, or use a backup of your own.
  - **The note stays** until you have imported a backup or deleted the damaged copy.
- **`settings.json` is gone:** Cinder starts with its defaults. If there is a good copy from an earlier start, the note on its page names a second copy of it, `settings.json.damaged-...`: choose **Import Settings** and that file. Did you delete `settings.json` on purpose? Then delete that copy too, and the note goes away.
- **`settings.json` is there but can't be opened** (no permission, or another program holds it): nothing is wrong with the file, so no copy is made and nothing is written. Cinder uses its defaults for now, and its page says that saving is paused. Repair the permissions or close the other program: your settings are back within a few seconds, or at the next start.
- **It breaks while Discord runs:** your settings in Discord stay as they are, and the broken file is kept as well.
- **There is no room for the copy:** saving is paused, and the page says so. Changes count until you close Discord.
- **Another file of Cinder's can't be written** (`datastore.json` with the plugins' data, `notification-log.json`): what is new stays in memory and is written as soon as it works again. Closing Discord before that loses it. `cindercore.log` says when it starts and when it works again.
- **What you see when saving fails:** after three tries in a row, about 3 seconds, Discord shows a message, once. While it lasts, the Cinder, Plugins and Themes pages have a card on top that says what isn't saved and in which folder. Another message says when it works again. This is for `settings.json` and for `datastore.json`, the plugins' data. For the notification log there is only the line in the log.
- **`datastore.json` can't be read, and not renamed either:** plugins start without their data, and Cinder writes nothing for them until you restart Discord, so that the file stays as it is. The same card and message say so.
- **`settings.json` is a link** to a file somewhere else: it is read, but Cinder never writes to it. Changes aren't saved then, and the page says so.

## Where to look

| | Windows | Linux |
|---|---|---|
| Folder | `%LOCALAPPDATA%\Cinder`, for PTB and Canary the launcher uses `ptb` and `canary` in it. If you set `CINDER_DATA_DIR`, the settings and `cindercore.log` are there instead, `launcher.log` stays | the one chosen when you installed Cinder: `$CINDER_DATA_DIR`, else `$XDG_DATA_HOME/cinder`, else `~/.local/share/cinder`. Changing the variable later doesn't move it: install again |
| Why a start went wrong | `launcher.log` | `launcher.log` |
| What Cinder did inside Discord | `cindercore.log` | `cindercore.log`, `health.json` |
| Which plugins can't work, and why | `health.json` | `cinder --status` |
| A summary to share | `Cinder.exe --doctor --share` | `cinder --doctor --share` |

From inside Discord: **Cinder Settings → Cinder → Get Help** leads to our Discord server and to the form for bugs. On Linux that window also
shows the summary, to read and then to copy (from version 1.3.0 on). It is the same text as the command prints, and nothing is sent by itself.

On Linux the summary also says if Discord starts with Cinder, and if not, why: crashes, a failed scan, a pause for this Discord, or that
Cinder isn't ready for it. Of your system it names only the kind of processor, the distribution, the desktop, X11 or Wayland, and the glibc version.
If Discord crashed, it says the kind of the last crash (`SIGSEGV`), if it was in Discord's code, in Cinder's or in another file, and how many starts ago (from version 1.3.0 on). The place and the calls stay in `cindercore.log`.

The log gives the reason in plain words, for example "failed before with this Discord", "crashed at start (exit ..., 2 in a row)", on Windows "2 of 2",
or "starting Discord ... without Cinder". It can't know who took a file away. If a log is missing or old, it usually couldn't be written: look at the disk and the folder's permissions first.

When Discord itself crashes with Cinder in it, the end of `cindercore.log` says where: a line that starts with `crash?`, the kind of fault, the file and the place in it,
and the calls that led there. A report about a crash can be used with those lines. They hold addresses and names of program files, nothing of what was on screen or typed.
A crash that Discord survives can leave such lines too, hence the question mark. If Discord was ended from outside (`SIGKILL`, too little memory), there is nothing: the system's own log says so.

## How this was checked

From the code, and by the tests of each part: `launcher/tests/test_launcher.py` and `test_second_start.py`, `patcher/tests/test_linux_crash.py`,
`test_linux_update.py`, `test_linux_maps.py`, `test_linux_check_deadline.py` and `test_linux_start_lock.py`, `runtime/test/settings_test.cpp` and `safe_mode_test.cpp`. They use made-up programs and folders.
Nobody has filled a real disk or let a real virus scanner take a file for this page.

The reasons behind it are in [updater.md](updater.md).
