# Patching Discord in place

Part of [#173](https://github.com/cindermod/cinder/issues/173). Replace mode will patch the installed Discord itself instead of a copy, without keeping a backup copy. **It is off:** the Windows launcher can do it when `launcher.json` has `"in_place": true`, but no installer sets that yet. Without it the launcher patches a copy, as before, and Discord's own files stay untouched.

## The unpatch record

`cinder-unpatch.json` sits in the build folder it belongs to, so it goes away with the folder when Discord removes an old build. For 2.0.101989 it is about 40 KB.

```json
{
  "format": 1,
  "discord": { "build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable" },
  "map": { … },
  "files": {
    "Discord.exe": {
      "stock_sha256": "…", "patched_sha256": "…",
      "cut": 569330176,
      "stock_tail": "<base64>",
      "edits": [{ "offset": 250042928, "stock": "48b8…", "patched": "e923…" }]
    }
  },
  "added": { "vp-symbols.json": ["<sha256>"], "vpcore.dll": ["<sha256>"] }
}
```

- A stock file is the patched file up to `cut`, with each edit's `stock` bytes put back, followed by `stock_tail`. For `Discord.exe` the tail is the Authenticode certificate that patching removes; the patch map only has its hash.
- The PE header changes are ordinary edits.
- `files` is in patch order.
- `map` is the signed patch map. Its signature vouches for the stock checksums in it, so a restore also works offline and without Discord's own records.
- Later versions of Cinder may add fields, but keep `format` 1 as long as an older Cinder can still undo the patch with it.
- `added` lists the files Cinder put there, with their sha256 (and the previous one after a Cinder update). Cinder only replaces or deletes a file that matches, so another program's file under the same name is kept, and the caller is told.

## `patcher/inplace.py`

| Function | What it does |
|---|---|
| `patch(folder, map, expect, add)` | Patches a build folder from a signed map (every check in `mapapply.check_map`) and adds Cinder's own files |
| `restore(folder, stock)` | Puts the stock files back, then removes Cinder's files and the record. `stock` holds the build's checksums from Discord's `installer.db`. If those can't be read, it uses the ones in the signed map inside the record. Without one for every file in the record, nothing is done. It says "done" only after every file it has a checksum for matches, also files the record doesn't name |
| `recover_record(folder, copy)` | Puts a second copy of the record back when the one in the folder is gone or unreadable |
| `unload(folder, stock)` | When `restore` can't run, for example on a full disk: takes only Cinder's own files out, so Discord starts without Cinder |
| `set_aside(folder, names)` | Renames another program's file that is in the way of Cinder's, when the user wants that |
| `check(folder)` | Hashes the files and says what the folder is |
| `put_stock(folder, stock, members)` | Puts in files from Discord's own package where `restore` can't help, each checked against its stock sha256 |
| `clean(folder)` | Removes unfinished files a stopped run left behind; `patch` and `restore` do it too |

The record alone never proves that Discord is stock, because anything running as the user can edit it. That is why `restore` compares with checksums from outside, and why Cinder only ever adds or deletes `vpcore.dll` and `vp-symbols.json`.

Two rules follow from that:

- **What Discord's checksums name is Discord's.** If Discord ever ships a file under one of Cinder's names, every function stops before it changes anything.
- **Unknown is never fine.** A file Cinder can't read is named, and the build is called neither patched nor stock.

`check` goes by the record and answers one of:

- `no record`: never patched, or Discord put a fresh copy there.
- `stock`: Discord's files are stock. After a repair by Discord's updater this is the normal answer, not an error.
- `patched`
- `mixed`: a run was cut short, or Discord repaired some of the files. Run `patch` or `restore` again.
- `broken`: a file is neither stock nor patched. `restore` leaves that file alone, puts all the others back so that Discord no longer loads Cinder, and then says that stock Discord must be reinstalled (`NeedsReinstall`). `patch` refuses. The same goes for a file that the record can't turn back into the stock one.

Each `NeedsReinstall` message is written for the user: what is wrong, whether Discord still starts (as far as Cinder can tell), and that reinstalling Discord brings its own files back.

A record that is damaged, or written by a newer Cinder, also means `NeedsReinstall`, unless every file is stock already. Then `patch` moves the old record aside (`cinder-unpatch.json.damaged-…`) and writes a new one. Without a readable record Cinder can't know whether a file under one of its names is its own. If one is there that differs from the file it wants to add, `patch` stops and names it (`NotOurs`).

### Why Discord always stays startable

1. A file is never changed where it is. The new version is written beside it, flushed to the disk, checked by sha256 and renamed over it, so each file is always all stock or all patched.
2. Before the first rename, every new file is ready, and the record is on disk and has been shown to give back the stock sha256.
3. `Discord.exe` is the only file that loads Cinder. It is patched last and restored first.
4. If a rename fails halfway through a patch, the stock files go back. If it fails while only Cinder's own files are being updated, the old ones and their record go back and Discord stays patched.
5. The sha256s show how far a run got, so running the same step again finishes it. The tests stop a run at every rename and delete.
6. Only one run at a time can work on a folder. The lock file is in the temp folder.
7. Unfinished files get a random name and are always created new, so Cinder never writes to a file that is already there. The lock file lists each one with its identity (Windows' file ID) once it exists. If a run was cut short, the next one removes a file only when name and identity both fit, so a refused file stays however often a run is repeated.

A running `Discord.exe` can't be opened for writing on Windows, so both steps stop before any change and say to close Discord. They look again just before the first rename. If Discord starts in the moment after that, the failed rename undoes the run; what can't be undone yet is finished by the next one. Discord is never closed for this.

Patching needs free space for the new files (about 680 MB) until they replace the old ones. Files are streamed, so memory use stays low.

## The Windows launcher

`Build` in `launcher/inplace_mode.py` decides, and `launcher/cinder.py` calls it before every start and in the sign-in watcher. Two rules run through all of it:

- **A build is called stock only after its files were compared** with Discord's own checksums (`installer.db`, or a signed map), never on the word of Cinder's record.
- **What the user is told is what starts.** If the stock files can't be put back, Cinder takes at least its own files out, and the message says that some of Discord's files are still changed. If even that fails, it says so.

| Answer | When | What happens |
|---|---|---|
| ready | Patched with a signed map and this Cinder's runtime | Discord starts with Cinder, from its own folder |
| no map | No signed map for this build | The build is stock. The watcher looks again every hour |
| held | Cinder's patch was undone twice for this build, Windows refuses to start the patched `Discord.exe` (an antivirus, Smart App Control), or something removed it | The build stays stock and the user is told. "Cinder (try again)" starts over |
| busy | Discord is running, or a file is in use | Nothing is changed. The watcher or the next start does it |
| blocked | Another program's `vpcore.dll` or `vp-symbols.json` is in the way | Cinder asks whether to rename it. Without a yes, Discord starts without Cinder and the file stays |
| broken | A file is neither stock nor Cinder's, or can't be undone | Everything else goes back to stock. Cinder asks before it downloads Discord's files again. Also when `Discord.exe` is gone, for example after an antivirus |
| failed | Anything else, such as a full disk or a file that can't be read | Discord starts without Cinder if Cinder's own files can be taken out. The next start tries again |

- **Where:** only for a Discord inside this Windows user's own `%LOCALAPPDATA%`. A folder anywhere else may be shared with other users, so Cinder uses a copy for it.
- **"Running" means the app of any Phoenix build** of that Discord, because of the signature check below. It is recognised through junctions and short names too. Helper programs get ten seconds to end; the Electron app doesn't count.
- **One start at a time works on Discord.** In place there is only one Discord folder, so only the start that holds `launcher.lock` changes it or opens Discord from it, also after the crash question and when the launcher itself failed. A start that comes while Cinder's own update is patching Discord leaves a wish in `launcher-state.json` (`open_after`), and the update opens Discord when it is done. A wish is good for 15 minutes; if the update was killed, the watcher's next build carries it out.
- **Discord may update itself in the middle of a start.** Before Cinder starts a build or calls it broken, it looks again which build is the current one, and begins again with the new one.
- **After two crashes at start** Cinder asks before it patches anything. "Without Cinder" holds until Discord or Cinder changes: neither a start nor the watcher patches that build again.
- **After patching, Cinder checks that Windows lets the new `Discord.exe` start,** by making a process that never runs. If not, the stock files go back at once, before anybody clicks Discord's own shortcut.
- **Only x64.** The signed maps are for Discord's x64 build. Its ARM64 build is left alone.
- **Unchanged builds aren't hashed again.** `launcher-state.json` keeps the size, time and file ID of each file.
- **Undone twice:** the launcher remembers that a build was fully patched. If it no longer is, something else changed it. A run of Cinder's own that was cut short doesn't count.
- **A second copy of the unpatch record** is in `%LOCALAPPDATA%\Cinder\unpatch`. It goes back into the build folder when the one there is lost, so undoing works offline.
- **A damaged `launcher.json`** doesn't turn in-place off for a Discord that is patched, and never turns it on.
- **A refreshed signed map** for the same build is looked for every few hours, and goes in once Discord is closed.
- **Downloading stock files:** only from Discord's own servers, also after a redirect, also for older builds. Each file is checked against its stock checksum.
- **`Cinder.exe --unpatch`** turns in-place off for good and puts every build back to stock, for the uninstaller. It exits with 0 only when every build Cinder worked on is stock, and with 1 when some files aren't Discord's own yet. 3 means that Discord is running or a file is in use: in-place stays on, and it has to run again. A build it had already finished stays stock until then.
- **Cinder's own updates** wait until a Discord patched in place is closed. If Discord is started in the middle of one, the update stays in and Discord is patched later.

**If Discord shows you "No Access" and you need Cinder's access-gate patch, you can't use in place.** The patch is not in the signed maps, so Cinder uses its own copy of Discord as long as `launcher.json` has `"app_access": true`. A Discord that is patched in place already stays looked after when somebody adds that later, but without the gate patch.

Today's uninstallers don't call `--unpatch` yet; that comes with the installer part, before any installer can turn in-place on.

### Discord's updates

`launcher/discord_updates.py` has the rules, and the sign-in watcher follows them. Discord's updater runs inside the open client and takes a lock on its database (`installer.db`) before it does anything, because two updaters must never work at once. In place, the watcher holds that same lock:

- **Nothing in the file changes,** others can still read it, and the lock is gone as soon as the watcher ends, however it ends.
- **By default the updater waits.** The watcher asks Discord's public feed every 15 minutes and, for a new build, looks for a signed map every hour.
- **There is a map:** the updater may go on. The watcher notices the new build within seconds and patches it as soon as Discord is closed.
- **There is none:** a window asks once: update now, skip this update, or update and uninstall Cinder. `Cinder.exe --discord-update now|skip|uninstall` gives the same answer later.

Nobody is held on an old Discord for long:

| When | Then |
|---|---|
| The update is skipped | Asked again after 14 days, or when an even newer build is out. It ends when Cinder supports the build |
| The window is closed without an answer | It comes back a day later. After 3 days without an answer Discord updates |
| The feed doesn't answer for 3 days | Discord updates by itself |
| Cinder is gone, or in-place is off | Discord updates by itself |
| Discord's own setup runs (install, repair, remove) | Cinder lets go within seconds |

`--doctor` names an update that is held back. The installer's own question about new builds (`-CheckUpdate`) isn't asked in place.

**In Cinder's settings (Plugins > Updater)** the update of Discord is shown with what can be done about it. The watcher writes `discord-update.json` in every round, and the page reads it. A file older than 45 minutes is from a watcher that is gone, so nothing is shown.

| The page says | Buttons |
|---|---|
| You skipped Discord X on *date*, and when Cinder asks again | Update now |
| X is out, but Cinder doesn't support it yet | Update now, Skip this update |
| X is out, and Discord installs it by itself | Skip this update, if Cinder doesn't support X |
| X is installed, and Cinder supports it | Restart with Cinder |

A skipped update is shown for a Discord with Cinder's own copy (`pin`) too. The buttons send `discord-now`, `discord-skip` or `discord-restart` in `update-request.json`, with the build the page showed; for any other build the click doesn't count. "Restart with Cinder" closes Discord only after the watcher has taken the request, because the watcher patches the new build and opens Discord again.

If Discord updates itself and is opened before Cinder could get the new build ready, it runs without Cinder that once. The watcher says so, and says when the build is ready.

**Not seen with a real Discord yet:** how Phoenix and the classic app behave when they start while the lock is held.

### Shortcuts, sign-in, links and login

In place, these belong to Discord. Cinder doesn't take them over, so there is less to put back later.

- **Login:** Cinder starts Discord's own `Discord.exe`, which uses the normal login and settings. Cinder doesn't move or delete them.
- **Discord's own sign-in entry and shortcuts** start the patched Discord directly, without `Cinder.exe` and its messages. After a Discord update that is Discord without Cinder, until Cinder has patched the new build.
- **`discord://` links** go to Discord's own exe, which registers itself for them at every start.
- **Shortcuts that an older Replace install took over** go back to Discord when somebody switches to in place (part of the installer step).

**Still to do before any installer may turn in-place on:** the crash question above only works for a Discord that `Cinder.exe` started. The watcher must also notice when a Discord started any other way keeps crashing with Cinder, put the stock files back and say so.

## Testing with real files

`patcher/tests/test_inplace.py` uses made-up files. One more test copies a real build, patches it with a map signed by Cinder's key, and restores it. Use Discord's public package, never the installed Discord:

```
CINDER_TEST_INPLACE_BUILD=<folder>/phoenix-2.0.101989 CINDER_TEST_INPLACE_MAP=<map>.json \
    python -m pytest patcher/tests/test_inplace.py
```

## Rules for the next steps

- **Signed maps only.** A build without a signed map is not patched in place.
- **Phoenix checks a new build's signature** before it restarts into it. That check stays as it is: Cinder patches a new build after the old Discord has closed and before the new one starts. If it misses that moment, Discord starts stock, and Cinder patches it at the next chance.
- **Skipping an update** may need a copy of the old build for as long as the skip lasts. The popup says that skipping has limits when Discord requires the update.
- **Alongside mode doesn't change**, and nobody is moved to in-place without being asked. In place, Cinder runs as the normal Discord, with its login and settings, so the question says "You may have to log in once".
- **macOS keeps the redirect** to Cinder's patched copy ([mac-install.md](mac-install.md)). Discord.app is never changed.
