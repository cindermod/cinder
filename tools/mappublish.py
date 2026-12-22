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
import mapruntime  # noqa: E402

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


def index_entry(name, m, path):
    """One index.json entry: name, discord, optional runtime metadata, status, cinder_min, checks, signed, sha256 and files
    ({file: stock_sha256})."""
    runtime = mapruntime.validate(m, allow_legacy=True)
    extra = {} if runtime is None else {"runtime": runtime}
    return {**extra, "name": name, "discord": m.get("discord"), "status": m.get("status"),
            "cinder_min": m.get("cinder_min"), "checks": m.get("checks"),
            "signed": bool(m.get("signature")), "sha256": pm.sha256_file(path),
            "files": {rel: (h or {}).get("stock_sha256") for rel, h in (m.get("files") or {}).items()}}


def publishable(path, pubkey, min_status="verified-static", *, strict_runtime=False):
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
    try:
        mapruntime.validate(m, allow_legacy=True)
        if os.path.getsize(path) > pm.MAX_MAP_BYTES:
            raise ValueError("map exceeds the download size limit")
    except ValueError as e:
        if strict_runtime:
            raise UploadError(f"{path}: {e}. Rebuild and re-sign before replacing the index.") from e
        return None, str(e)
    return m, None


OLDER = "older than the map in the tree"     # publish()'s refusal of a map a refreshed one replaced


def publish(dirs, tree, pubkey=None, min_status="verified-static"):
    """Copy every publishable map in dirs into tree and rewrite tree/index.json. Returns
    (published names, [(path, why not)])."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    if min_status not in STATUS_RANK:
        raise ValueError(f"unknown status {min_status!r}")
    os.makedirs(tree, exist_ok=True)
    # Allow older signed maps alongside new records. Preflight the full set
    # before replacing files so a malformed new record stops the batch.
    sources, refused, index = {}, [], {}
    for d in [*dirs, tree]:
        existing = os.path.abspath(d) == os.path.abspath(tree)
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json") or fn == INDEX or fn.endswith(ATTESTATION):
                continue
            if existing and fn in sources:
                continue
            path = os.path.join(d, fn)
            m, why = publishable(path, pubkey, min_status, strict_runtime=True)
            if m is None:
                refused.append((path, why))
                continue
            if not existing:
                previous = sources.get(fn, os.path.join(tree, fn))
                there, _ = publishable(previous, pubkey, min_status)
                if there is not None:
                    if made(m) < made(there):
                        refused.append((path, OLDER))
                        continue
                    if "runtime" in there and "runtime" not in m:
                        refused.append((path, "legacy map would replace a runtime record"))
                        continue
                sources[fn] = path
            index[fn] = index_entry(fn, m, path)

    for fn, path in sources.items():
        dst = os.path.join(tree, fn)
        shutil.copyfile(path, dst + ".part")
        if pm.sha256_file(dst + ".part") != index[fn]["sha256"]:
            os.remove(dst + ".part")
            raise UploadError(f"{path} changed while publishing")
        os.replace(dst + ".part", dst)
    entries = [index[fn] for fn in sorted(index)]
    with open(os.path.join(tree, INDEX + ".part"), "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"format": 1, "maps": entries}, indent=1) + "\n")
    os.replace(os.path.join(tree, INDEX + ".part"), os.path.join(tree, INDEX))
    return list(sources), refused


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
    if not index["maps"]:
        raise UploadError("refusing to upload an empty map index")
    os.makedirs(out, exist_ok=True)
    names = []
    try:
        for e in index["maps"]:
            name = e.get("name") if isinstance(e, dict) else None
            if not isinstance(name, str) or not _FILE.match(name) or name == INDEX or name in names:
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
            if (("runtime" in e) != ("runtime" in m) or
                    e.get("runtime") != mapruntime.validate(m, allow_legacy=True) or
                    e.get("discord") != m["discord"]):
                raise UploadError(f"{name}: index target or runtime does not match signed map")
        with open(os.path.join(out, INDEX), "wb") as f:
            f.write(raw)
    except BaseException:
        for name in names + [INDEX]:
            try:
                os.remove(os.path.join(out, name))
            except OSError:
                pass
        raise
    return names


def upload_commands(staged, to, have_rsync=None):
    """The commands that copy a staged tree (stage()) to `to` (an rsync/scp target such as
    user@host:/srv/cinder/maps): the maps first, index.json last, so the server never has an index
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
