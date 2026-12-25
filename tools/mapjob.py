"""The scheduled map job (docs/map-schedule.md): fetch new Discord builds, make their patch maps, and
leave them unsigned in a folder. It has no key and no login, and it can't sign or publish.

    python tools/mapjob.py --root DIR --cinder-min 0.96.0 [--channels stable,ptb,canary]
                           [--platforms win,linux] [--clean-older-than 7d]

It reads files from the internet with nobody watching, so it runs as a user who can do nothing with a
map: a user without the signing key and without a login to the map server. It doesn't start as a user who
has the key. Signing is somebody else's step: the maintainer by hand (`mappipeline.py sign --all DIR/maps`), or
tools/mapsign.py as another user, once the maintainer switches that on.

DIR holds everything the job keeps:
    maps/          every map made, unsigned, with its .debug.jsonc and index.json
    experimental/  maps the static gate failed, moved out of maps/ so the next run tries them again
    work/          Discord's packages and a folder for each run
    job.lock       one run at a time: the system holds the lock, the empty file stays
    last-run.json  what the last run did

Steps: take job.lock (a second run exits 3 straight away), move experimental maps to experimental/, fetch
into maps/, with --clean-older-than delete the packages and run folders in work/ that are that old
(ownfolder.clean: only whole folders with this tool's marker; without it nothing is ever deleted), write
last-run.json.

Exit codes: 0 all went well (last-run.json says how many maps wait for a signature); 1 a target failed, a
map is experimental (a finder needs fixing), or a Linux build has no map because cinder-scan isn't here; 2 this
user has the signing key, or the command has an option the job doesn't have; 3 another run holds the lock; 4 the
run itself stopped with an error (fetch raised, the disk filled up, ...) or last-run.json couldn't be written.
Whatever happens, last-run.json is attempted.
"""
import argparse
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mapkey  # noqa: E402
import mappipeline as mp  # noqa: E402
import ownfolder  # noqa: E402
from ownfolder import Lock, Locked  # noqa: E402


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


def clean_up(work, older_than, log):
    """ownfolder.clean of work/ without asking: --clean-older-than was the yes. Returns (listed, deleted)."""
    with Lock(os.path.join(work, mp.WORK_LOCK)):
        return ownfolder.clean(work, lambda text: True, older_than, log)


def key_here(env=None):
    """Where this user has the map signing key, or None. It isn't opened."""
    env = os.environ if env is None else env
    given = env.get("CREDENTIALS_DIRECTORY")
    for path in ([os.path.join(given, mapkey.CREDENTIAL)] if given else []) + [mapkey.default_path(), mapkey.note_path()]:
        if os.path.lexists(path):
            return path
    return "$CINDER_MAP_SIGNING_KEY" if env.get("CINDER_MAP_SIGNING_KEY") else None


def _steps(root, maps, work, cinder_min, channels, platforms, fetch, log, summary, clean_older_than=None):
    """The job's steps, filling summary; returns the exit code (run() handles errors and the lock)."""
    code = 0
    for d in (maps, work):
        os.makedirs(d, exist_ok=True)
    summary["retried"] = set_aside_experimental(maps, os.path.join(root, "experimental"))
    kw = {"platforms": tuple(platforms)} if platforms else {}
    results = (fetch or mp.fetch)(maps, work, tuple(channels), cinder_min, **kw)
    for name, what in results:
        summary["targets"][name] = what
        log(f"{name}: {what}")
        if what == "experimental" or what.startswith("failed") or mp.mapplatforms.NO_SCANNER in what:
            code = max(code, 1)
    set_aside_experimental(maps, os.path.join(root, "experimental"))
    summary["waiting"] = [os.path.basename(p) for p, st in mp.unsigned_maps(maps) if st in mp.SIGNABLE]
    log(f"{len(summary['waiting'])} map(s) in {maps}, unsigned")
    summary["stale"] = {r["name"]: r["not_looked_for"] for r in mp.stale_maps(maps)}
    for name, lacks in summary["stale"].items():
        log(f"stale: {name}: rebuild it, its finders never looked for {', '.join(lacks)}")
    if clean_older_than is not None:
        listed, summary["cleaned"] = clean_up(os.path.realpath(work), clean_older_than, log)
        if summary["cleaned"] < listed:
            summary["problems"].append(f"cleaning: {listed - summary['cleaned']} folder(s) in {work} could not be deleted")
    return code


def run(root, cinder_min, channels=tuple(mp.CHANNEL_DIRS), platforms=None, fetch=None, log=print, clean_older_than=None):
    """One run of the job (see the module doc). fetch: a stand-in for tests. Returns (exit code, summary)."""
    root = os.path.abspath(root)
    say, log = log, lambda text: say(ownfolder.hide(text, root))      # its output is kept, too (job.log, the journal)
    key = key_here()
    if key:
        log(f"This user has the map signing key ({key}). The job reads files from the internet, so it only runs as a "
            f"user without it: docs/map-schedule.md.")
        return 2, {"key": True}
    maps, work = (os.path.join(root, n) for n in ("maps", "work"))
    os.makedirs(root, exist_ok=True)
    try:
        lock = Lock(os.path.join(root, "job.lock"))
    except Locked as e:
        log(str(e))
        return 3, {"locked": str(e)}
    summary = {"started": time.strftime("%Y-%m-%dT%H:%M:%S"), "targets": {}, "problems": []}
    code = 0
    try:
        try:
            code = _steps(root, maps, work, cinder_min, channels, platforms, fetch, log, summary, clean_older_than)
        except Locked as e:                      # a fetch by hand is at work in work/
            summary["problems"].append(str(e))
            code = 3
        except BaseException as e:               # noqa: BLE001  (the summary must say the run failed)
            summary["problems"].append(f"run stopped: {type(e).__name__}: {e}")
            code = 4
            log(traceback.format_exc().rstrip())
            if not isinstance(e, Exception):
                raise                            # Ctrl+C and the like still stop the process
    finally:
        summary["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        summary["exit"] = code
        summary = ownfolder.hide(summary, root)
        try:
            ownfolder.write_whole(os.path.join(root, "last-run.json"), json.dumps(summary, indent=1) + "\n")
        except Exception as e:                   # noqa: BLE001
            log(f"problem: last-run.json not written: {type(e).__name__}: {e}")
            code = 4
            summary["exit"] = code                # the summary run() returns says so too
            summary["problems"].append(f"last-run.json not written: {type(e).__name__}: {e}")
        finally:
            lock.release()
    for p in summary["problems"]:
        log(f"problem: {p}")
    return code, summary


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", required=True)
    ap.add_argument("--cinder-min", required=True)
    ap.add_argument("--channels", default=",".join(mp.CHANNEL_DIRS))
    ap.add_argument("--platforms", help="only these platforms (default: every one the feed has)")
    for gone in ("--key-store", "--to"):          # what the job had when it signed and published itself
        ap.add_argument(gone, nargs="?", const="", help=argparse.SUPPRESS)
    ap.add_argument("--clean-older-than", type=ownfolder.age, metavar="AGE",
                    help="then delete the packages and run folders in work/ that are this old (7d, 12h, 30m); without it "
                         "nothing is deleted")
    a = ap.parse_args(argv)
    if a.key_store is not None or a.to is not None:
        print("The job doesn't sign or publish any more: take --key-store and --to out of the schedule, and run it as a "
              "user without the key (docs/map-schedule.md).", file=sys.stderr)
        return 2
    code, _ = run(a.root, a.cinder_min, tuple(c for c in a.channels.split(",") if c),
                  tuple(p for p in a.platforms.split(",") if p) if a.platforms else None,
                  clean_older_than=a.clean_older_than)
    return code


if __name__ == "__main__":
    sys.exit(main())
