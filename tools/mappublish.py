"""The hostable patch map tree (docs/patch-maps.md, "Hosted maps"): what clients fetch from
mapapply.DEFAULT_MAP_BASE (https://cinder.inimi.dev/maps).

    python tools/mappipeline.py publish DIR [DIR ...] --out TREE [--min-status verified-static] [--to user@host:/path]

TREE gets <name>.json for every map in the DIRs whose signature verifies against
patcher/map_pubkey.py's PUBLIC_KEY (unsigned maps and maps signed with another key are never
published), whose name is its map_name and whose status is at least --min-status (a verified or
supported one only with a passing live launch in checks.live: mapverify.live_ok); and TREE/index.json
listing them, each with its sha256 and the stock sha256 of its files (Linux clients pick their map
by the binary's hash). The bytes of each map are copied as they are. Maps already in TREE stay (old
builds keep their maps) unless a DIR has another copy that isn't older (its signed "made").
index.json is written last, so a client never sees an index naming a map that isn't there; --to uploads the maps first and index.json last
the same way (rsync when the host has it, else scp), and only index.json and the maps it lists, checked
again into a staging folder (stage()). Pure stdlib.

broken.json in a DIR, the signed list of what a Discord version broke (tools/offlist.py), goes into TREE
and up with the maps when its signature checks and it isn't older than the one there. It isn't in index.json.
"""
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
from mapapply import _TOKEN, made, map_name  # noqa: E402
import mapverify  # noqa: E402
import ownfolder  # noqa: E402
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "launcher"))
import brokenlist  # noqa: E402

INDEX = "index.json"
ATTESTATION = ".live.json"      # a live launch attestation (mapverify.attest), kept next to its map
# lowest to highest; a status not listed is never published
STATUS_RANK = {"experimental": 0, "verified-static": 1, "verified": 2, "supported": 3}


def is_map(fn, m):
    """Whether fn, a file in a map folder, with m its parsed JSON, is a format 1 patch map: not
    index.json, not a live launch attestation (<name>.live.json, kind cinder-live-launch, also format
    1) or any other JSON."""
    return (fn.endswith(".json") and fn != INDEX and not fn.endswith(ATTESTATION)
            and isinstance(m, dict) and m.get("format") == pm.FORMAT and "kind" not in m
            and isinstance(m.get("discord"), dict))


def index_entry(name, m, path, sha256=None):
    """One index.json entry: name, discord, status, cinder_min, checks, signed, sha256 (of the file at
    path unless given) and files ({file: stock_sha256})."""
    return {"name": name, "discord": m.get("discord"), "status": m.get("status"),
            "cinder_min": m.get("cinder_min"), "checks": m.get("checks"),
            "signed": bool(m.get("signature")), "sha256": sha256 or pm.sha256_file(path),
            "files": {rel: (h or {}).get("stock_sha256") for rel, h in (m.get("files") or {}).items()}}


def publishable(path, pubkey, min_status="verified-static"):
    """(map, None) when the map at path may be published, else (None, why)."""
    try:
        with open(path, encoding="utf-8") as f:
            m = json.load(f)
    except (OSError, ValueError) as e:
        return None, f"unreadable ({e})"
    if not is_map(os.path.basename(path), m):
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
    ok, why = mapverify.live_ok(m)              # verified/supported only with a passing live launch
    if not ok:
        return None, f"no live evidence: {why}"
    ok, why = mapverify.ai_ok(m)
    if not ok:
        return None, why
    return m, None


OLDER = "older than the map in the tree"     # publish()'s refusal of a map a refreshed one replaced


def off_list(folder, pubkey):
    """(list, its bytes) from folder/broken.json, (None, None) without one; raises brokenlist.ListError."""
    path = os.path.join(folder, brokenlist.NAME)
    if not os.path.isfile(path) or os.path.islink(path):
        return None, None
    with open(path, "rb") as f:
        raw = f.read(brokenlist.MAX_BYTES + 1)
    return brokenlist.parse(raw, pubkey), raw


def publish_off_list(folder, tree, pubkey):
    """Copy folder's off list into tree. None, or why not."""
    try:
        new, raw = off_list(folder, pubkey)
        if new is None or os.path.realpath(folder) == os.path.realpath(tree):
            return None
    except brokenlist.ListError as e:
        return str(e)
    try:
        there, _ = off_list(tree, pubkey)
    except brokenlist.ListError:
        there = None                        # signed with an older key, or broken: replaced
    if there and new["made"] < there["made"]:
        return "older than the list in the tree"
    ownfolder.write_whole(os.path.join(tree, brokenlist.NAME), raw)
    return None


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
        why = publish_off_list(d, tree, pubkey)
        if why:
            refused.append((os.path.join(d, brokenlist.NAME), why))
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json") or fn in (INDEX, brokenlist.NAME) or fn.endswith(ATTESTATION):   # nor .debug.jsonc
                continue
            path = os.path.join(d, fn)
            m, why = publishable(path, pubkey, min_status)
            if m is None:
                refused.append((path, why))
                continue
            dst = os.path.join(tree, fn)
            if os.path.abspath(dst) != os.path.abspath(path):
                there, _ = publishable(dst, pubkey, min_status)
                if there is not None and made(m) < made(there):
                    refused.append((path, OLDER))
                    continue
                with open(path, "rb") as f:
                    ownfolder.write_whole(dst, f.read())
            done.append(fn)
    entries = []
    for fn in sorted(os.listdir(tree)):                     # what the tree holds now, old maps too
        if not fn.endswith(".json") or fn in (INDEX, brokenlist.NAME) or fn.endswith(ATTESTATION):
            continue
        path = os.path.join(tree, fn)
        m, why = publishable(path, pubkey, min_status)
        if m is None:                                       # never index what wouldn't be published
            refused.append((path, why))
            continue
        entries.append(index_entry(fn, m, path))
    ownfolder.write_whole(os.path.join(tree, INDEX), json.dumps({"format": 1, "maps": entries}, indent=1) + "\n")
    return done, refused


class UploadError(Exception):
    """The tree can't be uploaded as it is (no valid index.json, or an index entry that doesn't check)."""


_FILE = re.compile(r"[a-z0-9][a-z0-9._-]{0,299}\.json\Z")   # any map_name (4 _TOKENs of up to 64 each)


def stage(tree, out, pubkey=None):
    """Copy into the empty folder `out` exactly what an upload may send: tree/index.json and the maps
    it lists. Each map is copied first and the copy is what gets checked (a plain file name, the
    sha256 the index gives, signed with the key and named as its map), so a publish running at the
    same time can't change the bytes between the check and the upload. Anything else in tree (a map
    publish() refused, a stray file) stays behind. Raises UploadError, with out emptied of what it
    staged, when the index or one of its entries doesn't check. Returns the staged map names."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    try:
        with open(os.path.join(tree, INDEX), "rb") as f:
            raw = f.read()
        index = json.loads(raw)
    except (OSError, ValueError) as e:
        raise UploadError(f"{tree}: no readable {INDEX} ({e}); run publish first")
    if not isinstance(index, dict) or index.get("format") != 1 or not isinstance(index.get("maps"), list):
        raise UploadError(f"{tree}/{INDEX} is not a format 1 index")
    os.makedirs(out, exist_ok=True)
    names = []
    try:
        for e in index["maps"]:
            name = e.get("name") if isinstance(e, dict) else None
            if not isinstance(name, str) or not _FILE.match(name) or name in (INDEX, brokenlist.NAME) or name in names:
                raise UploadError(f"{INDEX}: bad map name {name!r}")
            path = os.path.join(tree, name)
            if not os.path.isfile(path) or os.path.islink(path):
                raise UploadError(f"{INDEX} lists {name}, which isn't in {tree}")
            staged = os.path.join(out, name)
            names.append(name)
            shutil.copyfile(path, staged)
            if pm.sha256_file(staged) != e.get("sha256"):          # the bytes that will be sent
                raise UploadError(f"{name} changed since {INDEX} was written; run publish again")
            m, why = publishable(staged, pubkey, "experimental")
            if m is None:
                raise UploadError(f"{name}: {why}")
        try:
            _, listed = off_list(tree, pubkey)
        except brokenlist.ListError as e:
            raise UploadError(f"{brokenlist.NAME}: {e}")
        if listed:
            with open(os.path.join(out, brokenlist.NAME), "wb") as f:
                f.write(listed)
        with open(os.path.join(out, INDEX), "wb") as f:
            f.write(raw)
    except BaseException:
        for name in names + [brokenlist.NAME, INDEX]:
            try:
                os.remove(os.path.join(out, name))
            except OSError:
                pass
        raise
    return names


def upload_commands(staged, to, have_rsync=None):
    """The commands that copy a staged tree (stage()) to `to` (an rsync/scp target such as
    user@host:/srv/maps): the maps first, index.json last, so the server never has an index
    naming a missing map. Only files stage() put there are named."""
    staged = os.path.abspath(staged)
    if have_rsync is None:
        have_rsync = shutil.which("rsync") is not None
    dest = to.rstrip("/") + "/"
    maps = [os.path.join(staged, n) for n in sorted(os.listdir(staged)) if _FILE.match(n) and n != INDEX]
    index = os.path.join(staged, INDEX)
    if have_rsync:
        return ([["rsync", "-t", "--checksum"] + maps + [dest]] if maps else []) + \
               [["rsync", "-t", "--checksum", index, dest]]
    return ([["scp", "-q"] + maps + [dest]] if maps else []) + [["scp", "-q", index, dest]]


def upload(tree, to, run=subprocess.run, have_rsync=None, pubkey=None):
    """Stage tree (stage()) in a temp folder and run upload_commands on it; raises UploadError before
    sending anything when the tree doesn't check, CalledProcessError when a command fails (index.json
    then isn't sent)."""
    import tempfile
    with tempfile.TemporaryDirectory(prefix="cinder-maps-upload-") as tmp:
        staged = os.path.join(tmp, "maps")
        stage(tree, staged, pubkey)
        for cmd in upload_commands(staged, to, have_rsync):
            run(cmd, check=True)
