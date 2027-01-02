"""Build a patched Vencord Phoenix copy from the newest official Phoenix install.

Never touches the official install. Copies %LOCALAPPDATA%\\Discord\\phoenix-<ver>
to <out>\\phoenix-<ver>, patches the copy's app exe (Discord.exe; DiscordPTB.exe and
DiscordCanary.exe for PTB and canary) with phxpatch, and
writes build.json with what was applied. If any patch fails to locate its
target, the build is marked failed and the copy is not left half-patched.

build.json records sha256 of the source binaries, of cindercore.dll and of the
patcher itself, so the launcher can tell when a build is stale.

Usage:
  python update.py [--out DIR] [--source DIR] [--version VER] [--runtime DLL] [--force]
"""
import argparse, contextlib, json, os, shutil, sys, time, hashlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import phxpatch
import buildinfo
import map_notes
import progress_text
from buildinfo import DEFAULT_SOURCE, DEFAULT_RUNTIME

DEFAULT_OUT = os.path.join(buildinfo.REPO, "build")


def failed_path(dst):
    """Where a failed build's record goes when dst already holds a good build: inside the build
    folder, so it goes with the folder (pruned with it, replaced by the next good build)."""
    return os.path.join(dst, "build.failed.json")


def write_json_atomic(path, obj, indent=None):
    """Written whole to a temp file in the same folder, then renamed: a reader never sees half."""
    tmp = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=indent)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise


def record_failure(dst, info):
    """Write a failed build's build.json. A good build already in dst stays as it is (its record
    goes to <dst>/build.failed.json instead): it still runs with the runtime and patcher it was made
    with, which is what a rollback to the previous Cinder release starts (docs/updater.md).
    Returns the path written."""
    manifest = os.path.join(dst, "build.json")
    try:
        with open(manifest, encoding="utf-8") as f:
            good = json.load(f).get("status") == "ok"
    except (OSError, ValueError, AttributeError):
        good = False
    path = failed_path(dst) if good else manifest
    if good:
        print(f"keeping the working build in {dst}; this attempt's details: {path}")
    else:
        os.makedirs(dst, exist_ok=True)
    write_json_atomic(path, info, indent=2)
    return path


def versions(source):
    return buildinfo.installed_versions(source)


def map_dirs(out):
    """Folders a patch map is looked for in (after $CINDER_MAP_URL, before the hosted map tree):
    the release's maps folder (next to Cinder.exe, or the checkout's maps/) and <out>/maps, which
    is also where a hosted map is cached."""
    return [os.path.join(os.path.dirname(sys.executable) if buildinfo.FROZEN else buildinfo.REPO, "maps"),
            os.path.join(out, "maps")]


# (also not the numbers of launcher/cinder.py and updater.py: test_every_result_has_a_number_of_its_own)
SWAP_IN_USE = 10  # build_from_map: the build is made, but the old one can't be moved (a file in it may be open)
NO_MAP = 9         # build(maps_only=True): no signed map fits, and nothing was scanned
SWAP_FAILED = 11  # ... or the new one could not take its place (the old one is put back)


def in_use(e):
    """An OSError that may mean a file in the folder is open (Discord runs that build): a sharing
    violation (32), access denied (5) or a lock (33) on Windows, busy elsewhere."""
    return isinstance(e, PermissionError) or getattr(e, "winerror", None) in (5, 32, 33) or getattr(e, "errno", None) in (16, 26)


def why_held(e):
    """What is known about an in_use error, for the log: a sharing violation or a lock says a
    program has a file in it open; access denied may be that (a running exe) or a read-only file or
    missing rights, and Windows doesn't say which."""
    if getattr(e, "winerror", None) in (32, 33) or getattr(e, "errno", None) in (16, 26):
        return "a program has a file in it open: close Discord first"
    return "access denied: if Discord is open, close it first; otherwise check that nothing in it is read-only"


RENAME_TRIES, RENAME_PAUSE = 20, 0.05


def rename(src, dst):
    """os.replace, retried for a moment while it is refused (a virus scanner or the indexer looking at
    a new file), as the updater's write_json does. The last error is raised."""
    for i in range(RENAME_TRIES):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if i == RENAME_TRIES - 1:
                raise
            time.sleep(RENAME_PAUSE)


def clear_partial(tmp):
    """Remove an unfinished earlier build at tmp. None when it is gone, else why it is still there
    (a file in it held open): the build stops, as the copy into it would fail."""
    if not os.path.exists(tmp):
        return None
    found = buildinfo.discord_in(tmp)
    if found:
        return f"a copy of Discord's app is, or may be, in {found}. Move that somewhere else, then start Cinder again"
    errors = []
    shutil.rmtree(tmp, onerror=lambda f, p, ei: errors.append(f"{p}: {ei[1]}"))
    if not os.path.exists(tmp):
        return None
    return f"{errors[0] if errors else 'unknown reason'}: a program has a file in it open, or a file in it is read-only"


def swap_in(tmp, dst):
    """Put the finished build tmp in dst's place, the old build moved aside first and deleted after (or
    left for the launcher's clean-up while something runs from it).
    0 when it is in; buildinfo.IN_USE when a program runs from the old build (Discord); SWAP_IN_USE when the old build
    can't move for another reason that may be an open file; SWAP_FAILED when
    the new one can't take its place: then the old build is put back, so dst is not left missing.
    tmp is gone either way."""
    old = None
    found = buildinfo.discord_in(dst)   # (put there with install.ps1 -Dir: it would go with the old build)
    if found:
        shutil.rmtree(tmp, ignore_errors=True)
        print(f"[swap] FAILED: a copy of Discord's app is, or may be, in {found}. Move it somewhere else, then start Cinder again")
        return SWAP_FAILED
    if os.path.exists(dst):
        running = buildinfo.running_from(dst)     # (Windows would move it all the same, and we delete it then)
        if running:
            shutil.rmtree(tmp, ignore_errors=True)
            print(f"[swap] FAILED: the previous build {dst} could not be moved aside, {running} runs from it: close Discord first")
            return buildinfo.IN_USE
        # a name of its own: a backup left from an earlier swap in the same second is not "in use"
        stamp, n = int(time.time()), 0
        old = f"{dst}.old-{stamp}"
        while os.path.exists(old):
            n += 1
            old = f"{dst}.old-{stamp}-{n}"
        try:
            rename(dst, old)
        except OSError as e:
            # Started since the look above? Asked before the clean-up, which takes a while: it may be closed again by then.
            running = in_use(e) and buildinfo.running_from(dst)
            shutil.rmtree(tmp, ignore_errors=True)
            if running:
                print(f"[swap] FAILED: the previous build {dst} could not be moved aside, {running} runs from it: close Discord first ({e})")
                return buildinfo.IN_USE
            if in_use(e):
                print(f"[swap] FAILED: the previous build {dst} could not be moved aside, {why_held(e)} ({e})")
                return SWAP_IN_USE
            print(f"[swap] FAILED: the previous build {dst} could not be moved aside ({e})")
            return SWAP_FAILED
    try:
        rename(tmp, dst)
    except OSError as e:
        shutil.rmtree(tmp, ignore_errors=True)
        if old is None:
            print(f"[swap] FAILED: the new build could not be put in {dst} ({e})")
            return SWAP_FAILED
        try:
            rename(old, dst)
            print(f"[swap] FAILED: the new build could not be put in {dst} ({e}); the previous build is back")
        except OSError as e2:
            print(f"[swap] FAILED: the new build could not be put in {dst} ({e}), and the previous build could "
                  f"not be put back ({e2}): it is in {old}; close Discord and start Cinder again")
        return SWAP_FAILED
    if old and not buildinfo.discord_in(old):
        running = buildinfo.running_from(old, unsure=True)     # started just before the move
        if running:
            print(f"[swap] {running} may still run from the previous build: {old} is deleted another time")
        else:
            shutil.rmtree(old, ignore_errors=True)
    return 0


def build_from_map(m, where, src, dst, name, runtime, step, app_access=False, access=()):
    """Build <dst> from a checked patch map instead of the scan: copy Discord, patch its files with
    the map (mapapply.apply_map checks every hash), add cindercore.dll, vp-symbols.json and build.json.
    app_access: the setting this build is for; access: that patch's edits (access_edits), made on top of
    the map's once the files have the hashes the map promises.
    Returns 0, 1 (nothing swapped in) when the map can't be applied here, or buildinfo.IN_USE / SWAP_IN_USE /
    SWAP_FAILED when the map applied but the swap failed (swap_in): a scan would fail the same swap."""
    import mapapply
    tmp = dst + ".partial"
    left = clear_partial(tmp)
    if left:
        print(f"[swap] FAILED: an unfinished earlier build in {tmp} could not be removed: {left}")
        return SWAP_FAILED
    step(20, "Copying Discord")
    shutil.copytree(src, tmp)
    try:
        step(80, "Patching Discord with the signed patch map")
        expect = dict(m["discord"])
        done = mapapply.apply_map(m, src, expect=expect, out_dir=tmp, version=name)
        write_edits(tmp, access)
    except (mapapply.MapError, OSError) as e:
        shutil.rmtree(tmp, ignore_errors=True)
        print(f"patch map {where} not applied: {e}")
        return 1
    shutil.copy2(runtime, os.path.join(tmp, buildinfo.RUNTIME_DLL))
    record = mapapply.build_record(m, where)
    record["patch_map"]["files"] = done
    info = {
        "version": name,
        "runtime": True,
        "app_access": app_access,
        "gate_open": bool(access),
        "scan": None,
        "built": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "source_dir": src,
        "sources": {rel.replace("/", os.sep): h["stock_sha256"] for rel, h in m["files"].items()},
        "runtime_sha256": buildinfo.sha256_file(runtime),
        "patcher_sha256": buildinfo.patcher_hash(),
        "edits": m.get("edits", []) + list(access),
        "errors": [],
        **record,
        "status": "ok",
    }
    write_json_atomic(os.path.join(tmp, "build.json"), info, indent=2)
    step(98, "Switching to the new build")
    rc = swap_in(tmp, dst)
    if rc:
        return rc
    print(f"built {dst} from the signed patch map {where} ({m.get('status')}): "
          + ", ".join(f"{k} {v}" for k, v in done.items()))
    # One that another function in the map stands in for costs nothing (an older Discord has the older one of a pair).
    stale = [n for n in record["patch_map"]["not_looked_for"] if not map_notes.reason(n, m)]
    if stale:
        print(f"this patch map was made before Cinder looked for {len(stale)} Discord function(s), so what needs "
              "them stays off, even when it is turned on in the settings. Cinder looks for a refreshed map by itself.")
        for n in stale:
            print(f"[{n}] feature off until then: {progress_text.describe(n)}")
    step(100, "Done")
    return 0


def access_edits(src):
    """(edits, why not) of the app-access patch for the Discord in src: maps never have it, so a build
    from a map looks for it here. A look at the exe alone, seconds instead of a scan."""
    exe = buildinfo.app_exe(src)
    img = phxpatch.MappedImage(os.path.join(src, exe))
    try:
        return [{"file": exe, "patch": "app-access", "rva": hex(rva), "offset": hex(img.rva_to_off(rva)),
                 "old": old.hex(), "new": new.hex(), "why": why}
                for rva, old, new, why in phxpatch.patch_app_access(img)], None
    except phxpatch.PatchError as e:
        return [], str(e)
    finally:
        img.close()


def write_edits(folder, edits):
    """Byte edits in the files of an unfinished build. MapError when a place doesn't hold the old bytes."""
    import mapapply
    for e in edits:
        at, old, new = int(e["offset"], 16), bytes.fromhex(e["old"]), bytes.fromhex(e["new"])
        with open(os.path.join(folder, e["file"]), "r+b") as f:
            f.seek(at)
            if f.read(len(old)) != old or len(new) != len(old):
                raise mapapply.MapError(f"{e['patch']}: {e['file']} doesn't have the expected bytes at {e['offset']}")
            f.seek(at)
            f.write(new)


def try_map(source, out, name, src):
    """(map, where) for a signed patch map that fits this Discord, else (None, None); prints why. A
    stale map (mapapply.not_looked_for) fits too, unless its finders never looked for a symbol a
    build can't do without: that is worth a scan, one optional feature isn't."""
    import cinder_symbols
    import mapapply

    def accept(m):
        old = buildinfo.OLD_RUNTIME_DLL
        if any(old.encode("utf-16-le").hex() in str(e.get("body", "")).lower() for e in m.get("edits", []) if e.get("kind") == "append_section"):
            raise mapapply.MapError(f"made for a Cinder whose runtime was called {old}")
        lacks = [n for n in mapapply.not_looked_for(m) if n in cinder_symbols.required("w")]
        if lacks:
            raise mapapply.MapError(f"made before Cinder needed {', '.join(lacks)}")
    try:
        expect = buildinfo.win_discord(source, name)
    except buildinfo.UnknownChannel as e:
        print(f"patch map: {e}")
        return None, None
    # the hosted map tree last (a few seconds at most); a map from it is cached in <out>/maps
    m, where, why = mapapply.find_map(expect, map_dirs(out), accept=accept, hosted=True,
                                      cache_dir=os.path.join(out, "maps"))
    for w in why:
        print(f"patch map refused: {w}")
    return m, where


def map_fits(source, out, name):
    """Whether there is a signed patch map that fits this Discord exactly (mapapply.check_fit): then Cinder
    may run on it, also when the release's list of Discord versions doesn't have it (install.ps1 asks
    through `Cinder.exe --map-check`). Prints why not. For a Discord that isn't there yet (install.ps1 may
    download it), a map for its version is enough: this is asked again once its files can be checked."""
    import cinder_symbols
    import mapapply
    src = os.path.join(source, name)
    m, where = try_map(source, out, name, src)
    if m is None:
        return False
    if not os.path.isdir(src):
        print(f"patch map {where} is for {name}, which isn't installed yet")
        return True
    try:
        mapapply.check_fit(m, src, buildinfo.app_exe(src), cinder_symbols.required("w"))
    except (mapapply.MapError, OSError) as e:
        print(f"patch map {where} doesn't fit this Discord: {e}")
        return False
    print(f"patch map {where} fits this Discord")
    return True


def build(source=DEFAULT_SOURCE, out=DEFAULT_OUT, version=None, force=False,
          no_runtime=False, app_access=False, runtime=DEFAULT_RUNTIME, progress=None, detail=None,
          use_maps=True, maps_only=False, stop_early=False):
    """Build <out>/phoenix-<ver>. Returns 0 on success (or already built ok), 1 on failure, buildinfo.IN_USE
    when a program (Discord) runs from the old build: the same build works once that is closed.

    app_access: False, True (the app-access patch must apply) or "auto" (apply it where it is
    ported; elsewhere the build goes on and build.json says gate_open: false).

    progress(percent, text), if given, is told what the build is doing (for the installer and
    the launcher's window); it is called often, so it must be cheap.

    detail: a path for the scan's per-function records (progress_text.ScanReport, read by the
    one-line installers). Every function found or not is also printed (the launcher's log) and
    summed up in build.json's "scan".

    use_maps: first look for a signed patch map for this exact build (try_map; docs/patch-maps.md)
    and build from it without scanning. Maps are made without the app-access patch: with app_access it is
    looked for on its own (access_edits). A build without the runtime always scans.

    maps_only: Cinder may run on this Discord only because a signed map fits it. Without one nothing is
    scanned or changed, and the answer is NO_MAP.

    stop_early (setup and the launcher): a scan ends at the first function Cinder can't do without that isn't there: the
    build fails whatever the rest says. Without it the scan looks for all of them, as the map tools need."""
    step = progress or (lambda pct, text: None)
    if buildinfo.overlap(source, out):   # (old builds are deleted in out: never where Discord's own are)
        # (the launcher shows a line with FAILED in its window)
        print(f"[build] FAILED: Discord's app is in {source}, and Cinder makes its own copies in {out}, so it can't use it there. "
              f"Move the folder {source} somewhere else, then run install.ps1 with -Phoenix and its new place.")
        return 1
    if version:
        name = buildinfo.folder_name(version)
        if not os.path.isfile(os.path.join(source, name, buildinfo.app_exe(os.path.join(source, name)))):
            print(f"no {name} install under {source}")
            return 1
    else:
        name = buildinfo.pick_version(source)
        if not name:
            print(f"no phoenix-* install under {source}")
            return 1
    src, dst = os.path.join(source, name), os.path.join(out, name)
    if buildinfo.is_arm64(src):   # maps and finders are for x64: nothing is copied or scanned for it
        why = f"Cinder doesn't support Windows on ARM yet, and {name} is Discord's version for it"
        print(f"[build] FAILED: {why}")
        if maps_only:
            return NO_MAP
        exe = buildinfo.app_exe(src)
        record_failure(dst, {
            "version": name, "runtime": not no_runtime, "app_access": app_access, "gate_open": False,
            "built": time.strftime("%Y-%m-%dT%H:%M:%S"), "source_dir": src,
            "sources": {exe: buildinfo.sha256_file(os.path.join(src, exe))},
            "runtime_sha256": None if no_runtime or not os.path.isfile(runtime) else buildinfo.sha256_file(runtime),
            "patcher_sha256": buildinfo.patcher_hash(),
            "errors": [{"patch": "build", "error": why}], "status": "failed"})
        return 1
    manifest = os.path.join(dst, "build.json")
    if os.path.exists(manifest) and not force:
        info = json.load(open(manifest))
        print(f"{name} already built ({info['status']})")
        return 0 if info["status"] == "ok" else 1
    running = buildinfo.running_from(dst)     # (swap_in asks again: a scan takes minutes)
    if running:
        print(f"[swap] FAILED: {dst} can't be replaced, {running} runs from it: close Discord first")
        return buildinfo.IN_USE

    if use_maps and not no_runtime and os.path.isfile(runtime):
        m, where = try_map(source, out, name, src)
        if m is not None:
            print(f"using the signed patch map {where} for {name} (no scan)")
            access = []
            if app_access:
                step(10, "Checking whether Cinder can let you in where Discord shows \"No Access\"")
                try:
                    access, why = access_edits(src)
                except Exception as e:   # "auto" can do without it; asked for by name it fails below
                    access, why = [], f"{type(e).__name__}: {e}"
                if why and app_access != "auto":   # asked for by name: no build without it
                    print(f"[app-access] FAILED: {why}")
                    exe = buildinfo.app_exe(src)
                    record_failure(dst, {
                        "version": name, "runtime": True, "app_access": app_access, "gate_open": False,
                        "built": time.strftime("%Y-%m-%dT%H:%M:%S"), "source_dir": src,
                        "sources": {exe: buildinfo.sha256_file(os.path.join(src, exe))},
                        "runtime_sha256": buildinfo.sha256_file(runtime), "patcher_sha256": buildinfo.patcher_hash(),
                        "errors": [{"patch": f"{exe}:app-access", "error": why}], "status": "failed"})
                    return 1
                if why:
                    print(f"[app-access] not applied, Discord's access gate stays as it is: {why}")
            rc = build_from_map(m, where, src, dst, name, runtime, step, app_access, access)
            if rc == 0:
                return 0
            if rc in (SWAP_IN_USE, buildinfo.IN_USE):
                # The map fits; only the swap failed. A local scan would end at the same swap.
                print(f"{name} not built: the current build could not be moved aside (see [swap] above)")
                return rc if rc == buildinfo.IN_USE else 1
            if rc == SWAP_FAILED:
                print(f"{name} not built: the new build could not be put in place (see [swap] above)")
                return 1
        if not maps_only:
            print(f"no signed patch map applies to {name}: scanning Discord locally (experimental)")
    if maps_only:
        if not os.path.isfile(runtime):
            print(f"[runtime] FAILED: missing {runtime}")
            return 1
        print(f"no signed patch map fits {name} now, and Cinder may patch it only with one")
        return NO_MAP

    # Binaries we patch: main exe (Discord.exe, DiscordPTB.exe or DiscordCanary.exe), media engine
    # (Krisp check), clips (crash reporter).
    exe = buildinfo.app_exe(src)
    targets = [exe, "discord_media_core.dll"]
    for root, _, files in os.walk(os.path.join(src, "modules")):
        targets += [os.path.relpath(os.path.join(root, f), src) for f in files if f.lower() == "discord_clips.exe"]
    images, all_edits, errors, soft = {}, [], [], []
    for i, rel in enumerate(targets):
        step(2 + 8 * i // len(targets), f"Reading {os.path.basename(rel)} to find what to patch")
        img = phxpatch.Image(os.path.join(src, rel))
        edits, errs = phxpatch.plan(img, ("app-access",) if app_access else ())
        images[rel] = (img, edits)
        all_edits += [{"file": rel, "patch": n, "rva": hex(r), "old": o.hex(), "new": w.hex(), "why": y} for n, r, o, w, y in edits]
        # app_access="auto" (the installer's "open the access gate where Cinder can"): a build the
        # app-access patch is not ported to still builds, with the gate left as Discord has it. So does
        # one where the gate can't be put back ("app-access-off"): it stays as it was found.
        left = [(n, e) for n, e in errs if n == "app-access-off" or (n == "app-access" and app_access == "auto")]
        errors += [(f"{rel}:{n}", e) for n, e in errs if (n, e) not in left]
        soft += [(f"{rel}:{n}", e) for n, e in left]
    # Symbols depend only on the app's exe and the patcher: a repair, a reinstall or a runtime-only
    # change reuses them instead of scanning the exe again.
    exe_sha = hashlib.sha256(images[exe][0].data).hexdigest()
    cache_path = os.path.join(out, "symbols-cache.json")
    try:
        cache = json.load(open(cache_path))
    except (OSError, ValueError):
        cache = {}
    hit = cache.get(exe_sha)
    report = progress_text.ScanReport(detail, log=lambda line: print(f"[scan] {line}"))
    names = phxpatch.symbol_names(images[exe][0])
    needed = [n for n in names if n not in phxpatch.OPTIONAL_SYMBOLS] if stop_early else []
    stopped = False
    reused = hit if hit and hit.get("patcher") == buildinfo.patcher_hash() else None
    if reused:
        step(80, report.start(names, reused=True))
        syms, sym_errors = reused["symbols"], [tuple(e) for e in reused["errors"]]
        for n in names:
            if n in syms:
                report.hit(n, syms[n]["rva"])
    else:
        step(10, report.start(names))
        syms, sym_errors = phxpatch.symbols(
            images[exe][0],
            lambda i, n, sym: (report.look(i, n, sym),
                               step(10 + 70 * i // max(n, 1), progress_text.locating(sym, i, n))),
            found=report.hit, needs=needed)
        looked = report.looked
        stopped = bool(sym_errors) and sym_errors[-1][0] in needed and looked < len(names)
    if not reused and not stopped:   # (half a scan is no answer for later)
        cache = {k: v for k, v in cache.items() if k != exe_sha}
        cache = dict(list(cache.items())[-2:])   # this build and the two before it
        cache[exe_sha] = {"patcher": buildinfo.patcher_hash(), "symbols": syms, "errors": [list(e) for e in sym_errors]}
        try:
            os.makedirs(out, exist_ok=True)
            write_json_atomic(cache_path, cache)
        except OSError as e:
            print(f"symbol cache not saved: {e}")
    # Struct offsets for this build (fields.py); a field not found turns its feature off.
    import fields as fieldmod
    step(80, "Working out how Discord stores its data")
    flds, fld_errors = ({}, []) if stopped else fieldmod.fields(images[exe][0], syms)
    for n, e in fld_errors:
        print(f"[field {n}] not found, feature off: {e}")
    for n, e in sym_errors:
        report.miss(n, e, optional=n in phxpatch.OPTIONAL_SYMBOLS)
    for n in names[:looked] if stopped else names:
        if n not in syms:
            report.miss(n, "not found", optional=n in phxpatch.OPTIONAL_SYMBOLS)
    if stopped:
        print(f"[scan] stopped after {looked} of {len(names)} functions: Cinder can't do without {sym_errors[-1][0]}")
    scan = report.done()
    if stopped:
        scan["stopped_after"] = looked
    errors += [(f"symbol:{n}", e) for n, e in sym_errors if n not in phxpatch.OPTIONAL_SYMBOLS]
    warnings = [(f"symbol:{n}", e) for n, e in sym_errors if n in phxpatch.OPTIONAL_SYMBOLS] + soft
    for n, e in soft:
        print(f"[{n}] not applied, the access gate stays as it is: {e}")
    for n, e in warnings:
        if (n, e) in soft:
            continue
        if n == "symbol:client_mods_false":
            print(f"WARNING: {e}")
            continue
        print(f"[{n}] not found, feature off: {e}")
    if not no_runtime and not os.path.isfile(runtime):
        errors.append(("runtime", f"missing {runtime} (run runtime/build.cmd)"))
    info = {
        "version": name,
        "runtime": not no_runtime,
        "app_access": app_access,
        "gate_open": bool(app_access) and not soft,
        "symbols": {k: {"rva": hex(v["rva"]), "head": v["head"]} for k, v in syms.items()},
        "scan": scan,
        "built": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "source_dir": src,
        "sources": {rel: hashlib.sha256(img.data).hexdigest() for rel, (img, _) in images.items()},
        "runtime_sha256": None if no_runtime or not os.path.isfile(runtime) else buildinfo.sha256_file(runtime),
        "patcher_sha256": buildinfo.patcher_hash(),
        "edits": all_edits,
        "errors": [{"patch": n, "error": e} for n, e in errors],
        "warnings": [{"patch": n, "error": e} for n, e in warnings],
        "status": "failed" if errors else "ok",
    }
    if errors:
        for n, e in errors:
            print(f"[{n}] FAILED: {e}")
        record_failure(dst, info)
        return 1

    tmp = dst + ".partial"
    if os.path.exists(tmp):
        step(80, "Removing an unfinished earlier build")
        left = clear_partial(tmp)
        if left:
            print(f"[swap] FAILED: an unfinished earlier build in {tmp} could not be removed: {left}")
            return 1
    # A few big files (Discord.exe alone is ~300 MB) are most of the copy: count bytes, not files.
    total = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(src) for f in fs) or 1
    copied = [0]
    mb = lambda n: f"{n / 1048576:.0f} MB"

    def copy(s, d):
        size = os.path.getsize(s)
        # the amounts first: a long file name may be cut off at the window's edge
        step(80 + 15 * copied[0] // total, f"Copying Discord: {mb(copied[0])} of {mb(total)} ({os.path.basename(s)})")
        r = shutil.copy2(s, d)
        copied[0] += size
        return r
    shutil.copytree(src, tmp, copy_function=copy)
    for rel, (img, edits) in images.items():
        base = os.path.basename(rel)
        for patch in dict.fromkeys(e[0] for e in edits):   # each patch once, in order
            step(95, progress_text.patching(patch, base))
        for _, rva, old, new, _ in edits:
            img.write(rva, new)
        data = img.data
        if rel == exe and not no_runtime:
            step(95, progress_text.patching("entry-loader", base))
            loader = []
            data = phxpatch.add_entry_loader(data, buildinfo.RUNTIME_DLL, record=loader)
            info["edits"] += [{"file": rel, "patch": "entry-loader", **e} for e in loader]
        step(95, f"Saving the patched {base}")
        open(os.path.join(tmp, rel), "wb").write(data)
    if not no_runtime:
        step(96, f"Adding Cinder ({buildinfo.RUNTIME_DLL})")
        shutil.copy2(runtime, os.path.join(tmp, buildinfo.RUNTIME_DLL))
        step(96, "Saving the list of functions Cinder found")
        json.dump({"version": name, "symbols": syms, "fields": flds}, open(os.path.join(tmp, "vp-symbols.json"), "w"), indent=2)
    step(97, "Saving the build details")
    json.dump(info, open(os.path.join(tmp, "build.json"), "w"), indent=2)
    step(98, "Switching to the new build")
    # Swap in the new build. The old one is moved aside first: while it runs it stays where it is.
    rc = swap_in(tmp, dst)
    if rc:
        return rc if rc == buildinfo.IN_USE else 1
    for e in info["edits"]:
        print(f"{e['file']} [{e['patch']}] {e.get('rva', e.get('offset'))}: {e['why']}")
    print(f"built {dst}")   # (a build.failed.json went with the old folder)
    step(100, "Done")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SOURCE, help="official Discord folder (read only)")
    ap.add_argument("--out", default=DEFAULT_OUT, help="where builds go (default: repo build/)")
    ap.add_argument("--version", help="phoenix version to build (default: current install)")
    ap.add_argument("--runtime", default=DEFAULT_RUNTIME, help="cindercore.dll to bundle")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-runtime", action="store_true", help="patches only, no cindercore.dll")
    ap.add_argument("--app-access", action="store_true", help="also apply the app-access patch (Discord's access gate)")
    a = ap.parse_args()
    return build(source=a.source, out=a.out, version=a.version, force=a.force,
                 no_runtime=a.no_runtime, app_access=a.app_access, runtime=a.runtime)


if __name__ == "__main__":
    sys.exit(main())
