"""The scheduled map job (docs/map-schedule.md): fetch, build and verify new Discord builds' patch
maps, sign the ones that passed the static gate with the stored key, and publish them.

    python tools/mapjob.py --root DIR --cinder-min 0.39.0 [--channels stable,ptb,canary]
                           [--platforms win,linux] [--key-store [PATH]] [--to user@host:/path]

DIR holds everything the job keeps:
    maps/          every map made (signed ones and verified-static ones waiting for a key), .debug.jsonc
    experimental/  maps the static gate failed, moved out of maps/ so the next run tries them again
    tree/          the hostable tree (mappipeline publish): index.json + signed maps only
    work/          downloads, stock folders and scans (of the stock folders the job made, only the
                   newest per target is kept; one it didn't make stays)
    job.lock       one run at a time
    last-run.json  what the last run did

Steps: take job.lock (a second run exits 3 straight away), move unsigned experimental maps to
experimental/, fetch into maps/, sign every unsigned verified-static (or better) map with the
stored key (never an experimental one), publish maps/ into tree/, upload tree/ with --to, prune
work/stock, write last-run.json.

Without --key-store the maps stay unsigned in maps/ (an outbox for `mappipeline.py sign --all`), and
nothing new is published. Exit codes: 0 all went well; 1 a target failed or a map is experimental
(a finder needs fixing); 2 signing, publishing or uploading failed, publish refused a map for
something other than waiting for a signature or being replaced already, or no key was given; 3 another
run holds the lock; 4 the run itself stopped with an error (fetch raised, the disk filled up, ...) or last-run.json
couldn't be written. Whatever happens, last-run.json is attempted and job.lock is removed.
"""
import argparse
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mappipeline as mp  # noqa: E402
import mappublish  # noqa: E402
from ownfolder import NotedFolders  # noqa: E402

STALE_LOCK = 6 * 3600       # a lock older than this is from a run that died


class Locked(Exception):
    pass


def take_lock(path):
    """Create path with O_EXCL (pid and time in it); a lock older than STALE_LOCK is taken over."""
    for _ in range(2):
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            with os.fdopen(fd, "w") as f:
                f.write(f"{os.getpid()} {time.strftime('%Y-%m-%dT%H:%M:%S')}\n")
            return
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(path) < STALE_LOCK:
                    raise Locked(f"{path} is held by another run")
                os.remove(path)
            except FileNotFoundError:
                pass
    raise Locked(f"{path}: couldn't take the lock")


def set_aside_experimental(maps, experimental):
    """Move unsigned experimental maps (and their .debug.jsonc) out of maps/ so fetch tries them
    again. Returns their names."""
    moved = []
    if not os.path.isdir(maps):
        return moved
    for path, status in mp.unsigned_maps(maps):
        if status in mp.SIGNABLE:
            continue
        os.makedirs(experimental, exist_ok=True)
        name = os.path.basename(path)
        os.replace(path, os.path.join(experimental, name))
        debug = path[:-len(".json")] + ".debug.jsonc"
        if os.path.isfile(debug):
            os.replace(debug, os.path.join(experimental, os.path.basename(debug)))
        moved.append(name)
    if moved:
        mp.write_index(maps)
    return moved


def prune_stock(work):
    """Of the phoenix-* folders in each work/stock/<platform-arch>/<channel dir>, keep the newest.
    Returns (deleted, stayed): an older one stays when the job didn't write down that it made it, or
    when it has other files in it (ownfolder.NotedFolders)."""
    stock, removed, stayed = os.path.join(work, "stock"), [], []
    if not os.path.isdir(stock):
        return removed, stayed
    made = NotedFolders(stock)
    made.clean()
    for pa in os.listdir(stock):
        for ch in os.listdir(os.path.join(stock, pa)) if os.path.isdir(os.path.join(stock, pa)) else ():
            d = os.path.join(stock, pa, ch)
            if not os.path.isdir(d):
                continue
            builds = sorted((n for n in os.listdir(d) if n.startswith("phoenix-")),
                            key=lambda n: [int(x) if x.isdigit() else 0 for x in n[len("phoenix-"):].split(".")])
            for n in builds[:-1]:
                (stayed if made.drop(f"{pa}/{ch}/{n}") else removed).append(f"{pa}/{ch}/{n}")
    return removed, stayed


def _expected_refusal(why, min_status):
    """publish() refusing a map that waits for a signature, is below --min-status or was replaced in the
    tree by a refreshed one is expected; anything else (a bad signature, a wrong name, a verified map without live evidence) is not."""
    return why in ("unsigned", mappublish.OLDER) or (why.startswith("status ") and why.endswith(f" is below {min_status}"))


def _steps(root, maps, tree, work, cinder_min, channels, platforms, key_store, to, min_status,
           fetch, load_key, upload, log, summary):
    """The job's steps, filling summary; returns the exit code (run() handles errors and the lock)."""
    code = 0
    for d in (maps, tree, work):
        os.makedirs(d, exist_ok=True)
    summary["retried"] = set_aside_experimental(maps, os.path.join(root, "experimental"))
    kw = {"platforms": tuple(platforms)} if platforms else {}
    results = (fetch or mp.fetch)(maps, work, tuple(channels), cinder_min, **kw)
    for name, what in results:
        summary["targets"][name] = what
        log(f"{name}: {what}")
        if what == "experimental" or what.startswith("failed"):
            code = max(code, 1)
    set_aside_experimental(maps, os.path.join(root, "experimental"))
    waiting = [p for p, st in mp.unsigned_maps(maps) if st in mp.SIGNABLE]
    if key_store is None:
        if waiting:
            summary["problems"].append(f"{len(waiting)} map(s) wait unsigned in {maps}: no --key-store")
            code = 2
    else:
        import mapkey
        try:
            seed = (load_key or mapkey.load)(key_store or None)
        except mapkey.KeyStoreError as e:
            summary["problems"].append(f"signing: {e}")
            seed, code = None, 2
        if seed is not None:
            try:
                for path, what in mp.sign_all(maps, seed):
                    log(f"{os.path.basename(path)}: {what}")
                    if what == "signed":
                        summary["signed"].append(os.path.basename(path))
                    elif not mp.skipped(what):          # an experimental map is an expected skip
                        summary["problems"].append(f"{os.path.basename(path)}: {what}")
                        code = 2
            finally:
                del seed
    try:
        done, refused = mappublish.publish([maps], tree, min_status=min_status)
        summary["published"] = done
        summary["not_published"] = [f"{os.path.relpath(p, root)}: {why}" for p, why in refused]
        log(f"published {len(done)} map(s) into {tree}")
        for p, why in refused:
            log(f"not published: {os.path.relpath(p, root)}: {why}")
            if not _expected_refusal(why, min_status):
                summary["problems"].append(f"not published: {os.path.relpath(p, root)}: {why}")
                code = 2
        summary["stale"] = {r["name"]: r["not_looked_for"] for r in mp.stale_maps(tree)}
        for name, lacks in summary["stale"].items():
            log(f"stale: {name}: rebuild it, its finders never looked for {', '.join(lacks)}")
        if to:
            (upload or mappublish.upload)(tree, to)
            log(f"uploaded {tree} to {to}")
    except Exception as e:                   # noqa: BLE001  (publish/upload must show in the code)
        summary["problems"].append(f"publish: {type(e).__name__}: {e}")
        code = 2
    summary["pruned"], summary["not_pruned"] = prune_stock(work)
    for name in summary["not_pruned"]:
        log(f"kept: work/stock/{name}: the job didn't write down that it made all of it; delete it by hand if it isn't needed")
    return code


def run(root, cinder_min, channels=tuple(mp.CHANNEL_DIRS), platforms=None, key_store=None, to=None,
        min_status="verified-static", fetch=None, load_key=None, upload=None, log=print):
    """One run of the job (see the module doc). key_store: None (no signing), "" (the default
    store) or a path. fetch/load_key/upload: stand-ins for tests. Returns (exit code, summary)."""
    root = os.path.abspath(root)
    maps, tree, work = (os.path.join(root, n) for n in ("maps", "tree", "work"))
    os.makedirs(root, exist_ok=True)
    try:
        take_lock(os.path.join(root, "job.lock"))
    except Locked as e:
        log(str(e))
        return 3, {"locked": str(e)}
    summary = {"started": time.strftime("%Y-%m-%dT%H:%M:%S"), "targets": {}, "signed": [], "problems": []}
    code = 0
    try:
        try:
            code = _steps(root, maps, tree, work, cinder_min, channels, platforms, key_store, to, min_status,
                          fetch, load_key, upload, log, summary)
        except BaseException as e:               # noqa: BLE001  (the summary must say the run failed)
            summary["problems"].append(f"run stopped: {type(e).__name__}: {e}")
            code = 4
            log(traceback.format_exc().rstrip())
            if not isinstance(e, Exception):
                raise                            # Ctrl+C and the like still stop the process
    finally:
        summary["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        summary["exit"] = code
        try:
            last = os.path.join(root, "last-run.json")
            with open(last + ".part", "w", encoding="utf-8", newline="\n") as f:
                f.write(json.dumps(summary, indent=1) + "\n")
            os.replace(last + ".part", last)
        except Exception as e:                   # noqa: BLE001
            log(f"problem: last-run.json not written: {type(e).__name__}: {e}")
            code = 4
            summary["exit"] = code                # the summary run() returns says so too
            summary["problems"].append(f"last-run.json not written: {type(e).__name__}: {e}")
            try:
                os.remove(last + ".part")
            except OSError:
                pass
        finally:
            try:
                os.remove(os.path.join(root, "job.lock"))
            except OSError:
                pass
    for p in summary["problems"]:
        log(f"problem: {p}")
    return code, summary


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", required=True)
    ap.add_argument("--cinder-min", required=True)
    ap.add_argument("--channels", default=",".join(mp.CHANNEL_DIRS))
    ap.add_argument("--platforms", help="only these platforms (default: every one the feed has)")
    ap.add_argument("--key-store", nargs="?", const="", metavar="PATH",
                    help="sign with the key key-setup stored (default place, or PATH)")
    ap.add_argument("--to", help="upload the tree there (rsync/scp target, e.g. maps@example.com:/srv/maps)")
    ap.add_argument("--min-status", default="verified-static", choices=tuple(mappublish.STATUS_RANK))
    a = ap.parse_args(argv)
    code, _ = run(a.root, a.cinder_min, tuple(c for c in a.channels.split(",") if c),
                  tuple(p for p in a.platforms.split(",") if p) if a.platforms else None,
                  a.key_store, a.to, a.min_status)
    return code


if __name__ == "__main__":
    sys.exit(main())
