# The scheduled map job

Part of [#173](https://github.com/cindermod/cinder/issues/173); the map format and tools are in [patch-maps.md](patch-maps.md). A build machine runs `tools/mapjob.py` on a schedule. Each run:

Making maps and signing them are two programs, run by two users:

| | Maker: `tools/mapjob.py` | Signer: Inimi, or `tools/mapsign.py` |
| --- | --- | --- |
| Reads | Discord's packages, from the internet | only small JSON files the maker left |
| Has | nothing: no key, no login | the signing key |
| Leaves | unsigned maps in a folder | signed maps in a folder of its own |
| Runs | on a schedule, if Inimi sets one up | by hand. The automatic one is **switched off** |

So a mistake in the part that takes strangers' files apart gives nobody the key or the map server. Neither of the two publishes: that stays a step of Inimi's.

## The maker

```
python tools/mapjob.py --root <root> --cinder-min 0.39.0 [--channels stable,ptb,canary] [--platforms win,linux] [--clean-older-than 7d]
```

Each run:

1. stops at once when its user has the signing key;
2. takes `<root>/job.lock`, so only one run happens at a time (a second exits 3 at once). The system holds the lock for as long as the run lives; the empty file stays;
3. moves `experimental` maps from `<root>/maps` to `<root>/experimental`, so their builds are tried again;
4. runs `mappipeline.py fetch` into `<root>/maps` (work files in `<root>/work`): every new Discord build an adapter can scan is downloaded, scanned and put through the static gate. A build that already has a map in `maps/` is skipped. [What it doesn't trust](all-maps.md#what-it-doesnt-trust) holds here too;
5. lists the maps that are stale for its checkout's finders (below). This doesn't change the exit code;
6. with `--clean-older-than 7d`, deletes the packages and run folders in `work/` that are at least that old ([below](#disk-space)), and writes `<root>/last-run.json`: what each target did, how many maps wait for a signature (`waiting`), any problems. It and the output say `<root>` and `~` instead of the real folders.

**Exit codes**, which Task Scheduler and systemd show as the run's result:
- `0`: everything went well.
- `1`: a target failed or a map is `experimental`: a finder needs fixing (look in `last-run.json` and `experimental/`).
- `2`: its user has the signing key, or the command still has `--key-store` or `--to` from when the job signed and published itself.
- `3`: another run holds the lock, or a `mappipeline.py fetch` by hand is using `work/`.
- `4`: the run itself stopped with an error (for example the disk filled up), or `last-run.json` couldn't be written.

**Needs:** Python 3.11+, `brotli` (`tools/requirements-maps.txt`), `patcher/requirements-scan.txt` for the win and linux scans (or `cinder-scan` for linux), and for `--to` an `rsync` or `scp` that logs in to the map server with a key, without a prompt. The job never asks for anything.

## The signing key on the build machine

Signing is automatic, so the key lives on that machine, readable only by the job's user (`tools/mapkey.py`). The maintainer stores it there once, as that user:

```
python tools/mappipeline.py key-setup [--key-store PATH]
```

It asks for the map signing password without echo, checks that its key is `PUBLIC_KEY` in `patcher/map_pubkey.py` (nothing is stored otherwise), and stores the key; the password itself is not kept. Nothing prints either.

- **Windows:** a DPAPI blob (CurrentUser) in `%LOCALAPPDATA%\Cinder\map-signing\key.dpapi`. Only that Windows user on that machine can open it; a copy of the file elsewhere is useless.
- **Linux / macOS:** `~/.config/cinder/map-signing/key`, mode 0600 in a 0700 folder, owned by the job's own user (a dedicated `runner` user on Linux). The job refuses a key file another user owns or that others can read, or whose folder others can write. Under systemd, `LoadCredential=cinder-map-key:<that file>` hands it to the job as `$CREDENTIALS_DIRECTORY/cinder-map-key`, which is read first.

`sign --all DIR` signs every unsigned verified-static (or better) map in a folder with one password prompt; with `--key-store [PATH]` it uses the stored key and never prompts. `sign MAP` with the password still signs any single map, as before (a manual step, for example for an `experimental` map that was checked by hand), except a `verified` or `supported` one without a passing `checks.live`; `sign MAP --key-store` signs only verified-static or better.

## Running it on a schedule

Nothing installs a schedule by itself; they are set up by hand on the build machine.

- **Windows Task Scheduler:** make a standard Windows user for it, without administrator rights, the key or a login to the map server. As that user:

  ```
  powershell -ExecutionPolicy Bypass -File tools\schedule\register-windows-task.ps1 -Root D:\map-job -CinderMin 0.39.0
  ```

  It registers "Cinder patch maps" every 6 hours (`-Every`), cleaning up after 7 days (`-CleanOlderThan`), only while that user is logged on, one instance at a time, stopped after 3 hours. Output goes to `<root>\job.log`. It refuses a user who has the key.
- **Linux, systemd:** `tools/schedule/cinder-maps.service` and `cinder-maps.timer` (every 6 hours, `Persistent=true`). The top of the service file has the commands that make its user, `runner`: no home folder, no shell. The checkout belongs to root in `/srv/map-src`; the service can write only `/srv/map-job`. `journalctl -u cinder-maps` has the output.
- **Linux, cron** (no systemd), in the `runner` user's crontab:

  ```
  17 */6 * * * cd /srv/map-src && python3 tools/mapjob.py --root /srv/map-job --cinder-min 0.39.0 --clean-older-than 7d >> /srv/map-job/job.log 2>&1
  ```

**A schedule from before this** (with `--key-store` or `--to`) stops with exit code 2 and says why. Remove it, and set the job up again for a user without the key.

The `--cinder-min` in the schedule has to be raised by hand when a Cinder release needs it (maps record it, they don't check it yet).

## Signing

**By hand** is the normal way, with one password for all maps:

```
python tools/mappipeline.py sign --all <root>/maps
python tools/mappipeline.py publish <root>/maps --out <tree> [--to maps@example.com:/srv/maps]
```

**By itself** is possible, and switched off. Only Inimi decides that, and it may stay off for good.

`tools/mapsign.py` is a separate program for a user who has the key and isn't the maker's. It reads the maker's `maps/` folder as if an attacker had written it, and signs a map only when all of this is true:

- It is a plain file of at most 256 KB with exactly the parts a map has. Links, unknown parts, unknown symbol names and odd values are refused.
- Discord's feed says right now that this build is the newest one of its channel, system and arch.
- The maker's static check passed. A `verified` map is always Inimi's, by hand.
- **It brings no code of its own.** A Linux or Mac map must not change any file. For Windows, the signer works out again what Cinder's patcher does (the crash reports and the Krisp check off, the loader for `vpcore.dll`, and the file header that belongs to it), and every byte has to match, as often as the patcher does it: one place for the Krisp check, two for the crash reports in each program. Only addresses are free, and each has to belong to its place in the file. It is the same check as for signing by hand (`tools/mapshape.py`, [patch-maps.md](patch-maps.md)).
- No other map of this build is signed already.

What it can't notice is a **wrong address**. Cinder then calls the wrong function of Discord's. By accident that can crash Discord. Somebody who chooses the addresses on purpose, and knows Discord's code well, may do worse than that. The signer has no copy of Discord to check against, on purpose. Somebody who takes the maker over could do that to everybody who uses Cinder, and with automatic signing nobody would look first. That is the price of switching it on.

```
python tools/mapsign.py check --from <root>/maps --to <signed>     # what it would sign, and why not the others. Needs no key
python tools/mapsign.py on --to <signed>                           # Inimi, at a terminal: it asks for a sentence
python tools/mapsign.py sign --from <root>/maps --to <signed>      # signs into <signed>, when it is on
python tools/mapsign.py off --to <signed>
```

While it is off, `sign` signs nothing, never opens the key, and exits 5. The switch is a small file next to the place for the key, where only the signer's user can write, and it counts for one `--to` folder. It has no schedule here, and it doesn't publish.

### A stored key

Only the automatic signer needs one. Inimi stores it himself, once, as the signer's user (`tools/mapkey.py`):

```
python tools/mappipeline.py key-setup [--key-store PATH]
```

It asks for the map signing password without echo, checks that its key is `PUBLIC_KEY` in `patcher/map_pubkey.py` (nothing is stored otherwise), and stores the seed; the password itself is not kept. Nothing prints the seed or the password. A key at another PATH leaves a note next to the usual place, without the key in it, so that the map job notices that this user has one.

- **Windows:** a DPAPI blob (CurrentUser) in `%LOCALAPPDATA%\Cinder\map-signing\key.dpapi`. Only that Windows user on that machine can open it; a copy of the file elsewhere is useless.
- **Linux / macOS:** the seed in base64 in `~/.config/cinder/map-signing/key`, mode 0600 in a 0700 folder. A key file another user owns or others can read is refused, and so is one in a folder others can write.

## Rebuilding stale maps

A map is stale when it was made by finders that didn't know a symbol yet ([patch-maps.md](patch-maps.md#stale-maps)). After a Cinder release with new symbols, update the job's checkout. The next run lists the stale maps; `python tools/mappipeline.py stale <root>/maps` does so at once. The job doesn't rebuild them, because a build that has a map is skipped.

To rebuild the latest build of a target, move its `<name>.json` out of `<root>/maps` and run the job: it scans that build again. For an older build, run `mappipeline.py build` on its stock folder into a new folder. Then sign and publish it by hand. The tree keeps the newer map (`made`).

`made` is the build machine's clock, so keep that right: a map dated in the future would block later rebuilds until then.

## Rotating the key

When the key may be known to someone else (see SECURITY.md), or just to rotate it:
1. Make a new, long and random map signing password. Put the public key it gives in `patcher/map_pubkey.py` in a Cinder release, and say so in the release notes.
2. Where the key is stored for the signer, delete the old key file and run `key-setup` with the new password. Maps signed with the old key aren't published any more (`publish` checks every signature against `map_pubkey.py`). Sign the unsigned maps in the job's `<root>/maps` again.
3. Clients with the old release refuse maps signed with the new key and scan locally until they update; clients with the new release refuse maps signed with the old key.

Tests: `tools/test_mapjob.py` (a fake fetch), `tools/test_mapsign.py` (hostile maps, a made-up key), `tools/test_mapkey.py` (a made-up key; DPAPI on Windows).
