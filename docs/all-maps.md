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

On Windows, set `CINDER_PHASE_MEMORY=1` for a diagnostic run with `--jobs 1`.
The report adds the highest sampled private memory of the process doing each phase
(`sampled_private_mb`). Download and unpack share the main process. The worker
measures the scan and the map checks. Samples taken about every 50 ms can miss
brief peaks and exclude child processes. The normal worker job peak still includes
children and remains the figure used for scheduling.


## What it does for each build

1. **Looks up** stable, ptb and canary for Windows, Linux and Mac, x64 and arm64, in Discord's own manifest feed.
2. **Skips what is done.** A map is made again when Discord changed the build, or when the finders changed. If the new map says the same as the old one, the old one stays, with its signature. A map that another key than this Cinder's (`patcher/map_pubkey.py`) signed is made again, too.
3. **Downloads** Discord's package from Discord's own servers and checks its sha256. A download that was cut off goes on where it stopped, also in the next run. A package that is there already is used again.
4. **Unpacks and scans** in a process of its own, runs the static check, and measures time and peak memory. A map that lacks a [must-have](patch-maps.md#must-haves) is not good enough: it goes to `experimental/`, and the report says what people would lose.
5. **Compares** with the last good map of the same system: the one it replaces, or the newest older build's that has every must-have, from its own channel first. It says what was lost and which plugins that touches. A lost function isn't always a lost feature, because some have a second way, so it says "may not work".
6. **Puts the map away.**

Builds nobody has a map for come first, then the systems most people use. One failure never stops the others.

## What can be done today

| Target | Map | Cinder runs there |
| --- | --- | --- |
| Windows x64 | yes | yes |
| Linux x64 | yes, with `cinder-scan` ([what the machine needs](#what-the-machine-needs)) | yes |
| Mac arm64 | yes | yes |
| Windows arm64 | yes | not yet |
| Mac x64 | not yet: its scan is in [#261](https://github.com/cindermod/cinder/pull/261) | not yet |
| Linux arm64 | Discord doesn't offer it | - |
| Discord's "development" channel | shown when the feed has it, never downloaded | no such channel in Cinder |

A target starts to work by itself when `tools/mapplatforms.py` gets an adapter for it. "Map yes, Cinder not yet" is its own state in the table: `NO_RUNTIME` in `allmaps.py` lists those.

Phones aren't in the table yet. They need another kind of check.

## With an AI

`python tools/allmaps.py --ai` waits for an AI, which then has to approve every map and can mend what the finders missed: [ai-maps.md](ai-maps.md).

## Where everything is

In one folder, `cinder-maps` in your home folder, or `--root DIR`.

| | |
| --- | --- |
| `maps/` | the maps, their readable `.debug.jsonc` copies, `index.json`, and `finders.txt`: which finders made them, for the team's check before a release |
| `experimental/` | maps that failed the static check or lack a must-have |
| `waiting/`, `rejected/`, `finder-patches/` | with `--ai`: maps no AI has answered yet, maps it said no to, and its changes to the finders |
| `excerpts/` | a little code around each symbol, to compare the next build with |
| `replaced/` | the maps that newer ones took the place of |
| `report.md`, `report.json` | the last run |
| `logs/` | the last scan of each build |
| `work/` | Discord's packages and a folder for each run, until you run `clean` |
| `state.json` | which finders each build was scanned with, and what it cost |

**It deletes nothing by itself.** The folder must be new or empty. The tool puts a marker (`.cinder-maps.json`) in it, and stops with a sentence when a folder has something in it and no marker. Your home folder, a drive's root, the repository, system folders, and Discord's and Cinder's folders are always refused, and so are links and junctions.
- Each run writes into a new folder with a random name in `work/` and leaves it there. What it unpacked is emptied when the scan is done.
- Discord's packages stay in `work/` too. They are found again by their sha256, so nothing is downloaded twice.
- A map that gets replaced moves to `replaced/`. A map and its readable copy are put in place together, or not at all.
- Two runs, or a run and `clean`, can't use the folder at the same time. The system holds the lock, so a crash doesn't leave it behind.

## What it doesn't trust

Everything that comes from the internet is treated as if somebody else could have written it (`tools/discord_manifests.py`, `tools/mapplatforms.py`):

- **Addresses:** the manifests only from `updates.discord.com`, packages only from `*.dl2.discordapp.net` and `dl.discordapp.net` (there only below `/distro/phoenix/`), always over https. A redirect to anywhere else isn't followed.
- **The manifest:** the build number, the sha256, the size and the address are checked before anything uses them. A manifest of more than 1 MB is refused.
- **Downloads** stop at the size in the manifest, and never go over 1 GB.
- **Unpacking** counts as it goes. It stops at 20 times the package's size or 4 GB, at a file of 2 GB, and at 100,000 files. Discord's largest package today is 0.36 GB and unpacks to 1.0 GB. Only ordinary files are written, never outside the folder. A package with parts that Discord's don't have is refused.
- **Nothing from a package is started.** The scan reads the files.

Only https protects the manifest itself: Discord doesn't sign it. Somebody who controls Discord's servers can give you a wrong package. So look at what a report says before you trust a map.

`report.json`, `report.md`, `state.json` and `logs/` say `<root>`, `<cinder>` and `~` instead of the real folders, so they can be passed on without your user name. The files in `work/` have the real paths.

## Disk space

A package is 220 to 360 MB. A run over everything that can be done today leaves about 2.7 GB of them, and each Windows scan also leaves the copy of Discord that it patched. Every run ends with a line that says how much there is. To free it:

```
python tools/allmaps.py clean                             # lists the folders with their sizes, and asks
python tools/allmaps.py clean --older-than 7d --yes       # for a timer
```

It deletes the folders of runs and packages whole, with everything in them, so don't keep files of your own in there. It only takes folders that carry the tool's marker with their own random name.

**The maps are unsigned.** The team signs the ones that go out. The report ends with a line about that, which is for the team.

Nothing in `allmaps.py` signs, publishes or knows a key. It never touches the Discord or Cinder installed on the machine.

## Options and exit codes

`--channels`, `--platforms` and `--arches` take lists such as `win,linux`. `--force` makes everything again. `--timeout` is in seconds.

| Exit code | |
| --- | --- |
| 0 | every target that can be done has a map |
| 1 | one or more don't; the report says which and why |
| 3 | another run is going on in that folder |
| 4 | the run itself stopped with an error |
| 5 | with `--ai`: the AI left or never came; what is open waits for the next run |

A build that failed isn't scanned again until its finders change, because the answer would be the same. The exit code stays 1. What can pass by itself (no network, no memory, a full disk) is tried again in the next run.

## What the machine needs

```
python tools/allmaps.py doctor              # what is there and what is missing
python tools/allmaps.py doctor --install    # offers to get it, one question each
```

- Python 3.11 or newer, `brotli` 1.2 or newer, and the packages in `patcher/requirements-scan.txt`.
- For Linux maps `cinder-scan`, on `PATH`, in `$CINDER_SCAN` or built in `scanner/`, from the same source as this checkout (another one is passed over). Without it no Linux map is made: the table says "this machine lacks something", and the other targets go on.
- To get it, run `doctor --install`, or `cargo build --release --locked` in `scanner/`. Both need Rust ([rustup.rs](https://rustup.rs)) and a C compiler. Build it again when `scanner/` changed, for example after an update of the checkout.
- `doctor --install` installs Python packages for your user only, and builds `cinder-scan` when Rust is there. It never asks for admin rights.
- `doctor` counts everything for all targets. It ends with exit code 1 when `cinder-scan` or a package isn't there, also if you want only some of the maps.

**Memory decides how many scans run at once.** A scan begins when what it needs fits beside the others, with 700 MB to spare. What it needs is what the same kind of scan took on this machine before. For the first one the script has a number of its own: about 0.8 GB for Linux, 2 to 2.5 GB for the others. One scan always runs, also with little memory, and the script says when that will be slow. `--jobs N` sets an upper limit.

It runs on Windows, Linux and macOS, and every target can be made on every one of them, Linux ones with a `cinder-scan` built there.

Tests: `tools/test_allmaps.py`, with a made-up feed and made-up scans, and `tools/test_unpack_limits.py`, with hostile packages.
