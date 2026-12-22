# When Cinder can't start

What happens to Discord when something is wrong, what you see, and what helps. For the installed launchers on Windows and
Linux. macOS has its own part in [mac-install.md](mac-install.md).

**This page describes Cinder with #341 (settings), #342 (log and lock), #345 (second start on Windows) and #346 (second
start on Linux).** Checked against their code on 22 December 2026. An older version does less: it can stop without a message, or replace damaged settings with defaults.

"Opens" means that the launcher starts the program: whether Discord then connects or signs in is another matter.
"Without Cinder" is your normal Discord, just as it was installed.

## The way out: Discord without Cinder, this once

Quit Discord completely first, also in the tray. Else the command only brings the open one to the front.

- **Windows:** press Windows+R and enter this. For PTB and Canary the folder is `Cinder\ptb\app` or `Cinder\canary\app`:

  ```
  "%LOCALAPPDATA%\Cinder\app\Cinder.exe" --stock
  ```

- **Linux:** `cinder --status` shows a line `Discord` with the path of Discord's own program. Start that file.

**Discord's usual shortcut is only a way out if Cinder is installed alongside it.** In Replace mode it starts Cinder, and so do
`discord://` links and, on Linux, the command `discord`. Which one you have depends on how you installed it:

| Installed with | Discord's usual shortcut |
|---|---|
| Windows, `CinderInstaller.exe` (the window) | opens Discord without Cinder. Cinder has a shortcut of its own |
| Windows, the PowerShell command, for normal Discord | starts Cinder (Replace), unless you chose `-Mode Alongside` |
| Windows, the PowerShell command, for PTB or Canary | always opens Discord without Cinder |
| Linux | starts Cinder if you already used Discord's new app (Phoenix), also when the regular Discord is installed as well. Without the new app: the regular Discord opens if there is one, else Cinder. `--mode` changes it |

That is for a first install: a later one keeps what was chosen before, also from the window. If you aren't sure, use the
command above: it works either way.

To stay without Cinder, install it again with `-Mode Alongside` (Linux: `--mode alongside`), or uninstall it. Both put the shortcut back.
Your settings stay ([install.md](install.md#modes)).

## Windows

| What is wrong | Does Discord open? | What you see, and what helps |
|---|---|---|
| **Cinder can't get ready for this Discord,** for example after a Discord update | Yes, if you say so | "Cinder could not prepare Discord ... to run with plugins", the reason, and whether to start without Cinder. After a Yes to a reason that would be the same again, it opens without Cinder until Discord or Cinder updates. To try sooner: Start menu, **Cinder (try again)** |
| **Getting ready takes long or hangs** | Yes, if you click | The progress window has **Open Discord without Cinder now**. Cinder goes on getting ready for the next start |
| **You start Cinder twice** | Yes | The second start says "Cinder is already getting Discord ready" and has the same button. It ends by itself when Discord opens. The link you clicked isn't lost |
| **Discord closes twice in a row** within 90 seconds after a start with Cinder | Yes, if you say so | "Start Discord without Cinder?" Yes: until either one updates, or **Cinder (try again)**. No: another try now. Ending Discord yourself doesn't count |
| **The log can't be written** | Yes, with Cinder | Nothing. It goes on without a log, and an error message then doesn't name one |
| **The disk is full** | Yes, or if you say so | If Cinder was ready for this Discord, nothing. Else the first row, with the reason. Free some space |
| **`launcher.lock` can't be opened** (no permission, or another program holds it) | Yes, if you say so | "Cinder can't start right now. It couldn't open this file for writing", the file, and whether to open Discord without Cinder this time. Repair the folder's permissions, or close the other program |
| **`vpcore.dll` is gone,** often taken away by a virus scanner | Usually | It is put back from the installed copy. If that one is gone too: the first row. Look into the virus scanner's history, then use Repair in the installer |
| **No network** | Yes | Nothing, if Cinder is ready for this Discord. If it has to get ready first and needs the network for that: the first row |
| **`launcher.json` is damaged** | Usually | No message. Cinder goes on as if the file was empty. **A pause, a pinned version and your own folder are forgotten,** so it can try a Discord version that you had paused. Put a good copy back |

## Linux

| What is wrong | Does Discord open? | What you see, and what helps |
|---|---|---|
| **Cinder can't get ready for this Discord** | Yes, without Cinder | The notice "Cinder could not start". The next start tries again. After the second time in a row it opens without Cinder until Discord or Cinder updates. To try sooner: `cinder --retry` |
| **The check for a new version gets no answer** | Yes | After 2 seconds "Getting Discord ready. It opens in a moment.", after 10 seconds at most it goes on without the check. `cinder --status` says so |
| **You start Cinder twice** while it gets ready | Yes, both | The second waits for the first, 30 seconds at most, and then opens Discord with its own link. If that isn't enough: "Cinder is still getting ready", and Discord opens without it this time |
| **Discord crashes twice in a row** within 90 seconds after a start with Cinder | Yes, without Cinder | "Discord started without Cinder" with the reason. It stays like that until Discord or Cinder updates, or until `cinder --retry`. Ending Discord yourself doesn't count |
| **The disk is full** | Yes | If Cinder was ready, nothing. Else the first row, without a word about the disk. Free some space |
| **`libcinder.so` is gone** | Yes | It is put back from the installed copy. If that one is gone too: the first row. Install Cinder again |
| **`linux.json` is damaged** | Usually | `cinder --status` may say that Cinder isn't installed, although it runs. Keep the folder and install again |

Without a program for notifications (`notify-send`) you see nothing of all that. `cinder --status` and the log have it.

## Damaged settings

This is the same on both systems.

- **`settings.json` is broken** (cut off, or not JSON anymore): Cinder starts with its defaults and says so on its page in Discord's settings. The original is kept as `settings.json.damaged-...`, and nothing is overwritten before that worked.
  - **To get your settings back:** the note names `settings.json.last-good.json` if there is a good copy from an earlier start. On Cinder's page choose **Import Settings** and that file.
  - **If the note names no such file,** there is none, for example because this version never had a good start before. Then only the damaged copy is left: a text editor may show what can still be saved, or use a backup of your own.
  - **The note stays** until you have imported a backup or deleted the damaged copy.
- **`settings.json` is there but can't be opened** (no permission, or another program holds it): nothing is wrong with the file, so no copy is made and nothing is written. Cinder uses its defaults for now, and its page says that saving is paused. Repair the permissions or close the other program: your settings are back within a few seconds, or at the next start.
- **It breaks while Discord runs:** your settings in Discord stay as they are, and the broken file is kept as well.
- **There is no room for the copy:** saving is paused, and the page says so. Changes count until you close Discord.
- **`settings.json` is a link** to a file somewhere else: it is read, but Cinder never writes to it. Changes aren't saved then, and the page says so.

## Where to look

| | Windows | Linux |
|---|---|---|
| Folder | `%LOCALAPPDATA%\Cinder`, for PTB and Canary the launcher uses `ptb` and `canary` in it | `$CINDER_DATA_DIR`, else `$XDG_DATA_HOME/cinder`, else `~/.local/share/cinder` |
| Why a start went wrong | `launcher.log` | `launcher.log` |
| What Cinder did inside Discord | `vpcore.log` | `vpcore.log`, `health.json` |
| A summary to share | `Cinder.exe --doctor --share` | `cinder --doctor --share` |

The log gives the reason in plain words, for example "failed before with this Discord", "crashed at start (exit ..., 2 of 2)"
or "starting Discord ... without Cinder". It can't know who took a file away. If a log is missing or old, it couldn't be written: look at the disk and the folder's permissions first.

## How this was checked

From the code, and by the tests of each part: `launcher/tests/test_launcher.py` and `test_second_start.py`, `patcher/tests/test_linux_crash.py`,
`test_linux_check_deadline.py` and `test_linux_start_lock.py`, `runtime/test/settings_test.cpp`. They use made-up programs and folders.
Nobody has filled a real disk or let a real virus scanner take a file for this page.

The reasons behind it are in [updater.md](updater.md).
