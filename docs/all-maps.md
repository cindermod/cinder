# All patch maps in one command

```
python tools/allmaps.py check     # which builds are new, what would be made
python tools/allmaps.py           # make every map that is missing or out of date
```

`tools/allmaps.py` asks Discord which builds it offers now, makes the [patch maps](patch-maps.md) for all of them that can be done, and ends with a table. It uses the same scan and static check as `tools/mappipeline.py`. Part of [#173](https://github.com/cindermod/cinder/issues/173).

The first line is the one that matters:

```
canary moved to 2.0.102109 and nobody has a map for it: Windows x64, Linux x64, Mac arm64.
```

"Nobody" means: not in your folder, and not among the signed maps on Cinder's server.

## What it does for each build

1. **Looks up** stable, ptb and canary for Windows, Linux and Mac, x64 and arm64, in Discord's own manifest feed.
2. **Skips what is done.** A map is made again when Discord changed the build, or when the finders changed. If the new map says the same as the old one, the old one stays, with its signature.
3. **Downloads** Discord's package from Discord's own servers and checks its sha256. A download that was cut off goes on where it stopped, also in the next run.
4. **Unpacks and scans** in a process of its own, runs the static check, and measures time and peak memory.
5. **Compares** with the map it replaces, or with the newest older build's, and says what was lost and which plugins that touches. A lost function isn't always a lost feature, because some have a second way, so it says "may not work".
6. **Puts the map away** and deletes the download.

Builds nobody has a map for come first, then the systems most people use. One failure never stops the others.

## What can be done today

| Target | Map | Cinder runs there |
| --- | --- | --- |
| Windows x64 | yes | yes |
| Linux x64 | yes, with `cinder-scan` (or the slow Python scan) | yes |
| Mac arm64 | yes | yes |
| Windows arm64 | not yet: its scan is in [#242](https://github.com/cindermod/cinder/pull/242) | not yet |
| Mac x64 | not yet: its scan is in [#261](https://github.com/cindermod/cinder/pull/261) | not yet |
| Linux arm64 | Discord doesn't offer it | - |
| Discord's "development" channel | shown when the feed has it, never downloaded | no such channel in Cinder |

A target starts to work by itself when `tools/mapplatforms.py` gets an adapter for it. "Map yes, Cinder not yet" is its own state in the table: `NO_RUNTIME` in `allmaps.py` lists those.

Phones aren't in the table yet. They need another kind of check.

## Where everything is

In one folder, `cinder-maps` in your home folder, or `--root DIR`.

| | |
| --- | --- |
| `maps/` | the maps, their readable `.debug.jsonc` copies, `index.json` |
| `experimental/` | maps that failed the static check |
| `replaced/` | a copy of every map that a newer one took the place of |
| `report.md`, `report.json` | the last run |
| `logs/` | the last scan of each build |
| `work/` | downloads and scans; each goes when it is done |
| `state.json` | which finders each build was scanned with, and what it cost |

**It never touches other files.** The folder must be new or empty. The tool puts a marker (`.cinder-maps.json`) in it, and stops with a sentence when a folder has something in it and no marker. Your home folder, a drive's root, the repository, system folders, and Discord's and Cinder's folders are always refused.
- Each download and each scan gets a new folder of its own in `work/`, with a journal (`made.jsonl`) of the files the tool writes there. Only those are deleted, and only while they are unchanged. Anything else stays.
- After a crash or a power cut, a file that was just being written can't be told from somebody else's, so it stays too. The next run names its folder. Delete it by hand if you don't need it.
- It doesn't follow links or junctions.
- A map, its readable copy and the index are replaced together, or not at all.
- Two runs can't use the folder at the same time. The system holds the lock (`job.lock`), so a crash doesn't leave it behind; the empty file stays.

**The maps are unsigned.** Inimi signs all of them at once, with one password:

```
python tools/mappipeline.py sign --all <root>/maps
```

Nothing in `allmaps.py` signs, publishes or knows a key. It never touches the Discord or Cinder installed on the machine.

## Options and exit codes

`--channels`, `--platforms` and `--arches` take lists such as `win,linux`. `--force` makes everything again. `--keep-downloads` keeps Discord's packages. `--timeout` is in seconds.

| Exit code | |
| --- | --- |
| 0 | every target that can be done has a map |
| 1 | one or more don't; the report says which and why |
| 3 | another run is going on in that folder |
| 4 | the run itself stopped with an error |

A build that failed isn't scanned again until its finders change, because the answer would be the same. The exit code stays 1. What can pass by itself (no network, no memory, a full disk) is tried again in the next run.

## Needs

Python 3.11 or newer, `brotli`, and the packages in `patcher/requirements-scan.txt`. For Linux maps also `cinder-scan`, on `PATH`, in `$CINDER_SCAN` or built in `scanner/`. Without it, the Python scan runs. It takes minutes and more than 2 GB.

It runs on Windows, Linux and macOS, and every target can be made on every one of them.

Tests: `tools/test_allmaps.py`, with a made-up feed and made-up scans.
