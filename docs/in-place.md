# Patching Discord in place

Part of [#173](https://github.com/cindermod/cinder/issues/173). Replace mode will patch the installed Discord itself instead of a copy, without keeping a backup copy. **So far only the file step exists (`patcher/inplace.py`), and nothing uses it yet:** the installers still patch a copy, and Discord's own files stay untouched.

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

### Testing with real files

`patcher/tests/test_inplace.py` uses made-up files. One more test copies a real build, patches it with a map signed by Cinder's key, and restores it. Use Discord's public package, never the installed Discord:

```
CINDER_TEST_INPLACE_BUILD=<folder>/phoenix-2.0.101989 CINDER_TEST_INPLACE_MAP=<map>.json \
    python -m pytest patcher/tests/test_inplace.py
```

## Rules for the next steps

- **Signed maps only.** A build without a signed map is not patched in place.
- **Phoenix checks a new build's signature** before it restarts into it. That check stays as it is: Cinder patches a new build after the old Discord has closed and before the new one starts. If it misses that moment, Discord starts stock, and Cinder patches it at the next chance.
- **Discord's repair wins.** When it puts stock files back, the build counts as unpatched. If that happens twice for the same build, Cinder stops patching it and tells the user.
- **Skipping an update** may need a copy of the old build for as long as the skip lasts. The popup says that skipping has limits when Discord requires the update.
- **Alongside mode doesn't change**, and nobody is moved to in-place without being asked. In place, Cinder runs as the normal Discord, with its login and settings, so the question says "You may have to log in once".
- **macOS keeps the redirect** to Cinder's patched copy ([mac-install.md](mac-install.md)). Discord.app is never changed.
