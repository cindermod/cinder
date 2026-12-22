# The scheduled map job

Part of [#173](https://github.com/cindermod/cinder/issues/173); the map format and tools are in [patch-maps.md](patch-maps.md). A build machine runs `tools/mapjob.py` on a schedule. Each run:

1. takes `<root>/job.lock`, so only one run happens at a time (a second exits 3 at once; a lock older than 6 hours is from a run that died and is taken over);
2. moves unsigned `experimental` maps from `<root>/maps` to `<root>/experimental`, so their builds are tried again;
3. runs `mappipeline.py fetch` into `<root>/maps` (work files in `<root>/work`): every new Discord build an adapter can scan is downloaded, scanned and put through the static gate. A build that already has a map in `maps/` is skipped;
4. signs every unsigned `verified-static` (or better) map in `maps/` with the stored key (`sign --all --key-store`). An `experimental` map is never signed: it goes back to `experimental/` for a finder fix. A `verified` or `supported` map is signed only with a passing live launch in `checks.live` (`mappipeline.py promote`); one without is left unsigned and reported as a problem;
5. publishes `maps/` into `<root>/tree` (`mappipeline.py publish`: `index.json` and maps signed with `patcher/map_pubkey.py`'s key only) and, with `--to`, uploads the tree to the map server (maps first, `index.json` last);
6. lists the maps in the tree that are stale for its checkout's finders, in its output and under `stale` in `last-run.json` (below). This doesn't change the exit code;
7. deletes all but the newest stock folder of each target from `work/stock`, and writes `<root>/last-run.json` (what each target did, what was signed and published, any problems).

```
python tools/mapjob.py --root <root> --cinder-min 0.39.0 [--channels stable,ptb,canary] [--platforms win,linux] \
    --key-store [PATH] [--to maps@example.com:/srv/maps]
```

**Exit codes**, which Task Scheduler and systemd show as the run's result:
- `0`: everything went well.
- `1`: a target failed or a map is `experimental`: a finder needs fixing (look in `last-run.json` and `experimental/`).
- `2`: signing, publishing or uploading failed, `publish` refused a map for another reason than waiting for a signature or being below `--min-status` (a bad signature, a wrong name: `last-run.json` lists every refusal under `not_published`), or no `--key-store` was given (the maps then wait unsigned in `maps/`, an outbox for `mappipeline.py sign --all <root>/maps`).
- `3`: another run holds the lock.
- `4`: the run itself stopped with an error (for example `fetch` raised, or the disk filled up), or `last-run.json` couldn't be written. The error is in `last-run.json` (`problems`) when it could be written, and in the job's output. `job.lock` is removed either way.

**Needs:** Python 3.11+, `brotli` (`tools/requirements-maps.txt`), `patcher/requirements-scan.txt` for the win and linux scans (or `cinder-scan` for linux), and for `--to` an `rsync` or `scp` that logs in to the map server with a key, without a prompt. The job never asks for anything.

## The signing key on the build machine

Signing is automatic, so the key lives on that machine, readable only by the job's user (`tools/mapkey.py`). The maintainer stores it there once, as that user:

```
python tools/mappipeline.py key-setup [--key-store PATH]
```

It asks for the map signing key without echo: 32 random bytes, written in base64. It checks that this key belongs to `PUBLIC_KEY` in `patcher/map_pubkey.py` (nothing is stored otherwise) and stores it. Nothing prints it. A key that was stored before still loads.

- **Windows:** a DPAPI blob (CurrentUser) in `%LOCALAPPDATA%\Cinder\map-signing\key.dpapi`. Only that Windows user on that machine can open it; a copy of the file elsewhere is useless.
- **Linux / macOS:** `~/.config/cinder/map-signing/key`, mode 0600 in a 0700 folder, owned by the job's own user (a dedicated `runner` user on Linux). The job refuses a key file another user owns or that others can read, or whose folder others can write. Under systemd, `LoadCredential=cinder-map-key:<that file>` hands it to the job as `$CREDENTIALS_DIRECTORY/cinder-map-key`, which is read first.

`sign --all DIR` signs every unsigned verified-static (or better) map in a folder with one key prompt; with `--key-store [PATH]` it uses the stored key and never prompts. `sign MAP` with the key typed in still signs any single map, as before (a manual step, for example for an `experimental` map that was checked by hand), except a `verified` or `supported` one without a passing `checks.live`; `sign MAP --key-store` signs only verified-static or better.

## Running it on a schedule

Nothing installs a schedule by itself; they are set up by hand on the build machine.

- **Windows Task Scheduler:** after `key-setup`, as the same user:

  ```
  powershell -ExecutionPolicy Bypass -File tools\schedule\register-windows-task.ps1 -Root D:\map-job -CinderMin 0.39.0 -To maps@example.com:/srv/maps
  ```

  It registers "Cinder patch maps" every 6 hours (`-Every`), as that user and only while they are logged on (DPAPI opens the key only for them; running logged off would mean giving Task Scheduler their password), one instance at a time, stopped after 3 hours. Output goes to `<root>\job.log`.
- **Linux, systemd:** `tools/schedule/cinder-maps.service` and `cinder-maps.timer` (every 6 hours, `Persistent=true`). A dedicated `runner` user owns `/srv/map-job`, with the checkout in `/srv/map-job/cinder`; `sudo -u runner python3 tools/mappipeline.py key-setup` stores the key; copy both files to `/etc/systemd/system/` and `systemctl enable --now cinder-maps.timer`. The service is sandboxed (`ProtectSystem=strict`, writes only under `/srv/map-job`) and gets the key through `LoadCredential`. `journalctl -u cinder-maps` has the output.
- **Linux, cron** (no systemd), in the `runner` user's crontab:

  ```
  17 */6 * * * cd /srv/map-job/cinder && python3 tools/mapjob.py --root /srv/map-job --cinder-min 0.39.0 --key-store --to maps@example.com:/srv/maps >> /srv/map-job/job.log 2>&1
  ```

The `--cinder-min` in the schedule has to be raised by hand when a Cinder release needs it (maps record it, they don't check it yet).

## Rebuilding stale maps

A map is stale when it was made by finders that didn't know a symbol yet ([patch-maps.md](patch-maps.md#stale-maps)). After a Cinder release with new symbols, update the job's checkout. The next run lists the stale maps; `python tools/mappipeline.py stale <root>/tree` does so at once. The job doesn't rebuild them, because a build that has a map is skipped.

To rebuild the latest build of a target, move its `<name>.json` out of `<root>/maps` and run the job: it scans that build again, signs the map and publishes it over the old one. For an older build, run `mappipeline.py build` on its stock folder into a new folder, then `sign --all` and `publish` that folder into `<root>/tree`. The tree keeps the newer map (`made`), also when `maps/` still has the old one: `last-run.json` then lists that one under `not_published`, which is not a problem.

`made` is the build machine's clock, so keep that right: a map dated in the future would block later rebuilds until then.

## Rotating the key

For a planned rotation, use a separate store and a separate publication tree. Each client trusts one map key.

1. Generate 32 random bytes offline and save their base64 encoding in the vault. Pin the corresponding public key in [`patcher/map_pubkey.py`](../patcher/map_pubkey.py). Rebuild the clients and installer from that revision.
2. Run `python tools/mappipeline.py key-setup --key-store NEW_PATH` as the job user. Use a new protected path so the current job can keep its own store. Enter the seed only at the hidden prompt.
3. Build fresh maps in a clean staging folder. To carry over an existing map, first validate it with the trusted old client and review its contents. Sign the staged copy with `python tools/mappipeline.py sign MAP --key-store NEW_PATH`. The batch command `sign --all` skips files that already have a signature.
4. Publish into an empty staging tree. Compare its index with the expected builds, verify each signature with the new client and test the staged release before switching. Pause the scheduled publisher and check for intervening changes.
5. Switch the complete tree and index together with the release. Point the job at the matching code, maps and key store before resuming it. Check the hosted files. Keep the previous tree separate for rollback until the switch is verified, then retire the previous store.

Announce the change in the release notes. Older clients need an update before they can use the new maps. Until then they may use a valid cached map or scan locally.

If compromise is suspected, stop publishing immediately and follow [SECURITY.md](../SECURITY.md). Rebuild from trusted inputs. Do not rely on the previous key to establish the origin of a map or roll back to that key.

Tests: `tools/test_mapjob.py` (a fake fetch, key and upload), `tools/test_mapkey.py` (a made-up key; DPAPI on Windows).
