"""Whether the published patch maps are behind this checkout's finders (tools/release.py asks before a draft).

A release brings features that need functions in Discord. Its users get those from the published map, so a map
made by older finders keeps the features off, however good the new finders are. There are two ways to be behind:
- the finders behind the map never looked for a symbol this Cinder knows (mapapply.not_looked_for). The map
  alone shows that;
- the finders got better: they find something that the map lists as missing, or another address. Only a new
  scan shows that. So the maps are made again from the release's commit (`allmaps.py`, or `mappipeline.py build`),
  and what they say is compared with the published ones. When it is the same, the published map stays, with
  its signature: nobody has to sign anything.
On a Mac there is a third: Cinder takes only a map from exactly its own finders (buildinfo.MAC_FINDERS), and
scans with any other. So a Mac map from other finders than this checkout's is behind, whatever it says.

make_map writes next to its maps which finders made them (finders.txt), so that maps made by another commit's
finders don't count as new ones. That keeps mistakes out; it is no protection against somebody who writes the
file by hand, and it doesn't need to be: nothing here signs or publishes a map. Standard library only.
"""
import hashlib
import json
import os
import re
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import patchmap as pm  # noqa: E402  (also puts patcher/ on sys.path)
import buildinfo  # noqa: E402
import mapapply  # noqa: E402
import mappublish  # noqa: E402

FINDERS = "finders.txt"
# patcher/ modules that find nothing. A new module counts as a finder until it is named here.
NOT_FINDERS = {"ed25519.py", "linux_access.py", "linux_crash.py", "linux_desktop.py", "linux_discord.py", "linux_maps.py", "linux_needs.py",
               "linux_official.py", "linux_report.py", "linux_start.py", "linux_update.py", "map_notes.py", "map_pubkey.py", "mapapply.py", "progress_text.py",
               "support_report.py"}
SYSTEMS = {"windows": "win", "linux": "linux", "macos": "osx"}
ARCHES = {"x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}
LABELS = {"win": "Windows", "linux": "Linux", "osx": "Mac", "ios": "iOS", "android": "Android"}
MUST, PTB, NOTE = "must", "ptb", "note"      # no release; no release unless somebody says so; only said
FETCH_SECONDS = 60.0


# --- which finders made a map

def finders(platform, repo=REPO):
    """A checksum of the finders for platform in this checkout, or None when a part of them isn't there (an
    export without scanner/, say). Line endings don't count: a checkout on Windows may have others."""
    files = [("patcher", n) for n in os.listdir(os.path.join(repo, "patcher")) if n.endswith(".py") and n not in NOT_FINDERS]
    files.append(("tools", "mapplatforms.py"))
    if platform == "linux":                  # cinder-scan has its own copy of the Linux finders
        top = os.path.join(repo, "scanner", "src")
        if not os.path.isdir(top):
            return None
        files.append(("scanner", "Cargo.lock"))
        for folder, _, names in os.walk(top):
            rel = os.path.relpath(folder, repo).replace(os.sep, "/")
            files += [(rel, n) for n in names if n.endswith(".rs")]
    h = hashlib.sha256()
    try:
        for folder, name in sorted(files):
            with open(os.path.join(repo, folder, name), "rb") as f:
                data = f.read().replace(b"\r\n", b"\n")
            h.update(f"{folder}/{name}\0{len(data)}\0".encode() + data)
    except OSError:
        return None
    return h.hexdigest()


def says(m):
    """A checksum of what a map says, its signature aside: signing it changes nothing."""
    return hashlib.sha256(mapapply.signing_bytes(m)).hexdigest()


def records(folder):
    """{map name: (finders, says)} from folder/finders.txt."""
    out = {}
    try:
        with open(os.path.join(folder, FINDERS), encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) == 3:
                    out[parts[2]] = (parts[0], parts[1])
    except (OSError, ValueError):
        pass
    return out


def noted(folder, name, m, made_by):
    """folder/finders.txt with a note that the finders made_by (finders()) made the map m. With None, a note
    from before goes away: it was about another map."""
    lines = records(folder)
    lines.pop(name, None)
    if made_by:
        lines[name] = (made_by, says(m))
    return "".join(f"{a} {b} {n}\n" for n, (a, b) in sorted(lines.items()))


def record(folder, name, m, made_by):
    path, text = os.path.join(folder, FINDERS), noted(folder, name, m, made_by)
    with open(path + ".part", "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(path + ".part", path)


# --- reading maps

def published(where, pubkey=None, get=mapapply._get):
    """({name: map}, [(name, why)]): the maps of a published tree that Cinder would take, and the ones it
    wouldn't. where: a folder or the tree's address. Raises OSError or ValueError when there is no telling."""
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    if not where.startswith(("https://", "http://")):
        if not os.path.isfile(os.path.join(where, mappublish.INDEX)):
            raise OSError(f"{where} has no {mappublish.INDEX}")
        with open(os.path.join(where, mappublish.INDEX), "rb") as f:
            return _listed(f.read(), lambda name: _read(os.path.join(where, name)), pubkey)
    base, stop = where.rstrip("/"), time.monotonic() + FETCH_SECONDS
    return _listed(get(f"{base}/{mappublish.INDEX}", mapapply.MAX_INDEX_BYTES, stop),
                   lambda name: get(f"{base}/{name}", mapapply.MAX_MAP_BYTES, stop), pubkey)


def _read(path):
    with open(path, "rb") as f:
        return f.read()


def _listed(raw_index, read, pubkey):
    index = json.loads(raw_index.decode("utf-8"))
    if not isinstance(index, dict) or index.get("format") != 1 or not isinstance(index.get("maps"), list):
        raise ValueError("index.json isn't a list of maps")
    good, bad = {}, []
    with tempfile.TemporaryDirectory(prefix="cinder-published-") as tmp:
        for e in index["maps"]:
            name = e.get("name") if isinstance(e, dict) else None
            if not isinstance(name, str) or not mappublish._FILE.fullmatch(name) or name == mappublish.INDEX:
                bad.append(("index.json", "an entry without a map's name"))
                continue
            raw = read(name)                      # a map that can't be read: no telling, so no release
            if hashlib.sha256(raw).hexdigest() != e.get("sha256"):
                bad.append((name, "its sha256 isn't the one in index.json"))
                continue
            path = os.path.join(tmp, name)
            with open(path, "wb") as f:
                f.write(raw)
            m, why = mappublish.publishable(path, pubkey)
            if m is not None and says(m) in mapapply.REVOKED_MAPS:
                m, why = None, "it was revoked"
            if m is None:
                bad.append((name, why))
            else:
                good[name] = m
    return good, bad


def fresh(folders):
    """({name: map}, [(name, why)]): the maps in the folders that this checkout's finders made, and the rest."""
    good, bad, now = {}, [], {}
    for folder in folders:
        notes = records(folder)
        for fn in sorted(os.listdir(folder)):
            if not fn.endswith(".json") or fn == mappublish.INDEX or fn.endswith(mappublish.ATTESTATION):
                continue
            try:
                m = json.loads(_read(os.path.join(folder, fn)).decode("utf-8"))
                if not mappublish.is_map(fn, m) or fn != mapapply.map_name(m["discord"]):
                    continue
                platform = m["discord"]["platform"]
                if platform not in now:
                    now[platform] = finders(platform)
                made_by, said = notes.get(fn, (None, None))
                if said != says(m):
                    bad.append((fn, f"{FINDERS} doesn't say which finders made it"))
                elif made_by != now[platform]:
                    bad.append((fn, "other finders than this checkout's made it"))
                elif m.get("status") not in ("verified-static", "verified", "supported"):
                    bad.append((fn, "it didn't pass the static check"))
                else:
                    good[fn] = m
            except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as e:
                bad.append((fn, f"unreadable ({type(e).__name__})"))
    return good, bad


# --- which maps count, and what is wrong with them

def targets(assets):
    """{(platform, arch)} that a release with these asset names is for."""
    found = (re.search(r"-(windows|linux|macos)-(x86_64|arm64|aarch64)\b", n) for n in assets)
    return {(SYSTEMS[m[1]], ARCHES[m[2]]) for m in found if m}


def _build(name_or_map):
    return [int(x) if x.isdigit() else 0 for x in name_or_map["discord"]["build"].split(".")]


def levels(maps, shipped):
    """({name: MUST, PTB or NOTE}, [(platform, arch) without a map for stable]). Of each channel only the newest
    build with a map counts: Discord updates itself, so nobody stays on an older one.

    Linux: Cinder picks the map by the program's checksum, and Discord's stable can be the same program as a PTB
    from before, with the PTB's map. So without a stable map, the newest PTB map up to the newest stable build
    of the other systems stands for it, and so does the newest PTB map when no stable build is known."""
    by = {}
    for name, m in maps.items():
        d = m["discord"]
        by.setdefault((d["platform"], d["arch"]), {}).setdefault(d["channel"], []).append((_build(m), name))
    stable = [b for (p, _), ch in by.items() if p in ("win", "osx") for b, _ in ch.get("stable", ())]
    out, without = {}, []
    for system, channels in by.items():
        for channel, found in channels.items():
            out[max(found)[1]] = PTB if channel == "ptb" and system in shipped else NOTE
        same = channels.get("stable") or ()
        if system[0] == "linux" and not same:
            ptb = channels.get("ptb") or ()
            same = [x for x in ptb if x[0] <= max(stable)] if stable else ptb
        if same and system in shipped:
            out[max(same)[1]] = MUST
        elif system in shipped:
            without.append(system)
    return out, sorted(without + [s for s in shipped if s not in by])


def _names(names, most=6):
    names = sorted(names)
    return ", ".join(names[:most]) + (f" and {len(names) - most} more" if len(names) > most else "")


def difference(old, new):
    """What the published map `old` lacks or says otherwise than `new`, or "" when it says the same."""
    out = []
    for part in ("symbols", "fields"):
        a, b = old.get(part) or {}, new.get(part) or {}
        rva = (lambda v: v.get("rva") if isinstance(v, dict) else v)
        if lacks := set(b) - set(a):
            out.append(f"it lacks the {part} {_names(lacks)}")
        if other := [n for n in set(a) & set(b) if rva(a[n]) != rva(b[n])]:
            out.append(f"other values for the {part} {_names(other)}")
        if gone := set(a) - set(b):
            out.append(f"the finders don't find its {part} {_names(gone)} any more")
    if (old.get("discord") or {}).get("platform") == "osx" and buildinfo.map_finders(old) != buildinfo.map_finders(new):
        out.append("other Mac finders made it")
    out += [f"other {part}" for part in ("files", "edits") if (old.get(part) or None) != (new.get(part) or None)]
    return "; ".join(out)


def judge(served, new, shipped, version=None):
    """[(level, name, why)]: every reason why a published map is behind."""
    rank, without = levels({**new, **served}, shipped)
    rows = [(MUST, f"{LABELS.get(p, p)} {a}", "there is no map for Discord's stable") for p, a in without]
    for name in sorted(rank):
        level, old, fresh_map = rank[name], served.get(name), new.get(name)
        if old is None:
            rows.append((level, name, "it isn't published"))
            continue
        if version and mapapply._version(old.get("cinder_min")) > mapapply._version(version):
            rows.append((level, name, f"it is for Cinder {old['cinder_min']} and later, this is {version}"))
        if old["discord"]["platform"] == "osx" and buildinfo.map_finders(old) != buildinfo.mac_finders_hash():
            rows.append((level, name, "other Mac finders than this checkout's made it, so every Mac would scan instead"))
        if lacks := mapapply.not_looked_for(old):
            rows.append((level, name, f"its finders never looked for {_names(lacks)}"))
        elif fresh_map is None:
            rows.append((level, name, "whether the finders find more now isn't known: make it again from this commit (--new-maps)"))
        elif why := difference(old, fresh_map):
            rows.append((level, name, f"the finders say something else now: {why}"))
    return rows


def check(where, new_folders, assets, version=None, pubkey=None, get=mapapply._get):
    """[(level, name, why)] for a release with these assets. Whatever can't be read or checked is a MUST."""
    try:
        served, bad = published(where, pubkey, get)
    except Exception as e:                       # noqa: BLE001  (HTTPException, timeouts, JSON: no answer, no release)
        return [(MUST, "the published maps", f"could not be read from {where} ({type(e).__name__}: {e})")]
    try:
        new, not_new = fresh(new_folders)
    except OSError as e:
        return [(MUST, "the new maps", f"could not be read ({e})")]
    rows = [(MUST, n, f"published, but Cinder wouldn't take it: {w}") for n, w in bad]
    try:
        rows += judge(served, new, targets(assets), version)
    except mapapply.MapError as e:
        rows.append((MUST, "the published maps", str(e)))
    return rows + [(NOTE, n, f"not used as a new map: {w}") for n, w in not_new]
