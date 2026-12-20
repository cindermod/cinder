"""The hostable patch map tree (docs/patch-maps.md, "Hosted maps"): what clients fetch from
mapapply.DEFAULT_MAP_BASE (https://cinder.inimi.dev/maps).

    python tools/mappipeline.py publish DIR [DIR ...] --out TREE [--min-status verified-static] [--to user@host:/path]

TREE gets <name>.json for every map in the DIRs whose signature verifies against
patcher/map_pubkey.py's PUBLIC_KEY (unsigned maps and maps signed with another key are never
published), whose name is its map_name and whose status is at least --min-status; and TREE/index.json
listing them, each with its sha256 and the stock sha256 of its files (Linux clients pick their map
by the binary's hash). The bytes of each map are copied as they are. Maps already in TREE stay (old
builds keep their maps) unless a DIR has a newer copy. index.json is written last, so a client
never sees an index naming a map that isn't there; --to uploads the maps first and index.json last
the same way (rsync when the host has it, else scp). Pure stdlib.
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
from mapapply import _TOKEN, map_name  # noqa: E402

INDEX = "index.json"
# lowest to highest; a status not listed is never published
STATUS_RANK = {"experimental": 0, "verified-static": 1, "verified": 2, "supported": 3}


def index_entry(name, m, path):
    """One index.json entry: name, discord, status, cinder_min, checks, signed, sha256 and files
    ({file: stock_sha256})."""
    return {"name": name, "discord": m.get("discord"), "status": m.get("status"),
            "cinder_min": m.get("cinder_min"), "checks": m.get("checks"),
            "signed": bool(m.get("signature")), "sha256": pm.sha256_file(path),
            "files": {rel: (h or {}).get("stock_sha256") for rel, h in (m.get("files") or {}).items()}}


def publishable(path, pubkey, min_status="verified-static"):
    """(map, None) when the map at path may be published, else (None, why)."""
    try:
        with open(path, encoding="utf-8") as f:
            m = json.load(f)
    except (OSError, ValueError) as e:
        return None, f"unreadable ({e})"
    if not isinstance(m, dict) or m.get("format") != pm.FORMAT:
        return None, "not a format 1 map"
    if not m.get("signature"):
        return None, "unsigned"
    if not pm.check_signature(m, pubkey):
        return None, "its signature doesn't verify against patcher/map_pubkey.py"
    d = m.get("discord") or {}
    if not all(isinstance(d.get(k), str) and _TOKEN.match(d[k]) for k in ("channel", "platform", "arch", "build")):
        return None, "its discord block can't name a map"
    if os.path.basename(path) != map_name(d):
        return None, f"named {os.path.basename(path)}, but it is {map_name(d)}"
    rank = STATUS_RANK.get(m.get("status"))
    if rank is None or rank < STATUS_RANK[min_status]:
        return None, f"status {m.get('status')!r} is below {min_status}"
    return m, None


def publish(dirs, tree, pubkey=None, min_status="verified-static"):
    """Copy every publishable map in dirs into tree and rewrite tree/index.json. Returns
    (published names, [(path, why not)])."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    if min_status not in STATUS_RANK:
        raise ValueError(f"unknown status {min_status!r}")
    os.makedirs(tree, exist_ok=True)
    done, refused = [], []
    for d in dirs:
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json") or fn == INDEX:      # .debug.jsonc never matches
                continue
            path = os.path.join(d, fn)
            m, why = publishable(path, pubkey, min_status)
            if m is None:
                refused.append((path, why))
                continue
            dst = os.path.join(tree, fn)
            if os.path.abspath(dst) != os.path.abspath(path):
                shutil.copyfile(path, dst + ".part")
                os.replace(dst + ".part", dst)
            done.append(fn)
    entries = []
    for fn in sorted(os.listdir(tree)):                     # what the tree holds now, old maps too
        if not fn.endswith(".json") or fn == INDEX:
            continue
        path = os.path.join(tree, fn)
        m, why = publishable(path, pubkey, min_status)
        if m is None:                                       # never index what wouldn't be published
            refused.append((path, why))
            continue
        entries.append(index_entry(fn, m, path))
    with open(os.path.join(tree, INDEX + ".part"), "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"format": 1, "maps": entries}, indent=1) + "\n")
    os.replace(os.path.join(tree, INDEX + ".part"), os.path.join(tree, INDEX))
    return done, refused


def upload_commands(tree, to, have_rsync=None):
    """The commands that copy tree to `to` (an rsync/scp target such as user@host:/srv/cinder/maps):
    the maps first, index.json last, so the server never has an index naming a missing map."""
    tree = os.path.abspath(tree)
    if have_rsync is None:
        have_rsync = shutil.which("rsync") is not None
    dest = to.rstrip("/") + "/"
    if have_rsync:
        return [["rsync", "-rt", "--checksum", "--exclude", INDEX, "--include", "*.json", "--exclude", "*",
                 tree + "/", dest],
                ["rsync", "-t", "--checksum", os.path.join(tree, INDEX), dest]]
    maps = [os.path.join(tree, n) for n in sorted(os.listdir(tree)) if n.endswith(".json") and n != INDEX]
    return ([["scp", "-q"] + maps + [dest]] if maps else []) + [["scp", "-q", os.path.join(tree, INDEX), dest]]


def upload(tree, to, run=subprocess.run, have_rsync=None):
    """Run upload_commands; raises CalledProcessError when one fails (index.json then isn't sent)."""
    for cmd in upload_commands(tree, to, have_rsync):
        run(cmd, check=True)
