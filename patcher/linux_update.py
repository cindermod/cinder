"""Cinder's own updates on Linux (docs/updater.md): check, stage, apply, roll back.

Only for a release install (the one-line installer's: <data>/install.sh saved, no checkout and no
--dev in linux.json, app/VERSION there). A checkout install updates with `cinder --update` (git
pull) and is never touched here. The generic parts (the manifest, https-only downloads checked by
size and SHA-256, update.json and its lock, versions, modes, requests) are launcher/updater.py's,
which the release bundle and the installed app carry next to this file (patcher/updater.py).

There is no watcher on Linux: the launcher script does both halves at a start. The mode is "auto" unless the user chose
another one (mode_now).

1. linux.py --update-check, in the background (Discord is not held up), when update.json is older
   than CHECK_EVERY (AGAIN_EVERY after a check that failed or was cut short) or
   update-request.json is there: read the manifest, compare with app/VERSION (never a lower or
   equal release, never one rolled back for this Discord build), and in mode "auto" or once asked
   for ("install"/"restart" request, or `cinder --update-now`) download the Linux bundle and
   install.sh into updates/<version>/, check them, unpack the bundle there; staged.json last. In
   mode "notify" a new release is said once (notify-send).
2. linux.py --apply-staged, in the foreground before Discord starts, when update.json says
   "staged": unless a Discord already runs (this start only hands it a link), the staged bundle's
   linux.py --install puts the new app in (the old one kept as app.prev) and scans Discord with it.
   It failing puts app.prev back with the old linux.json, launcher and menu entries; the release
   is tried again after RETRY_EVERY, APPLY_TRIES times, then given up for this Discord build.
   On success install.conf "version" and the saved install.sh are the new release's (so
   install.sh --check-update does not install it once more), a pause the new release lifts goes,
   and the launcher starts again from its rewritten script (EXIT_RELAUNCH).
3. linux.py --exited, after a start that crashed: a release that crashes CRASH_LIMIT times in a row at its
   first starts, before one has lasted, is taken back once (take_back): app.prev goes in again and the
   release is given up like one that could not be installed. launcher-state.json "trial" says that a release
   is that new (linux_crash.py).

update.lock serializes checks, recovery and installs; update.json "applying" says what was under way, so a
start after a crash or a power cut puts app.prev back first (finish_interrupted).
"""
import contextlib, json, os, shutil, signal, subprocess, sys, tarfile, time, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
# The installed app and the bundle carry updater.py next to this file; a checkout has it in launcher/.
for _p in (HERE, os.path.join(os.path.dirname(HERE), "launcher")):
    if _p not in sys.path:
        sys.path.append(_p)
import buildinfo  # noqa: E402
import keep  # noqa: E402
import updater as U  # noqa: E402

OS_ARCH = ("linux", "x86_64")
BUNDLE = "cinder-linux-x86_64.tar.gz"
CHECK_EVERY = U.CHECK_EVERY       # 6 hours; the launcher script gates on update.json's age the same (_come_back)
RETRY_EVERY = U.RETRY_EVERY
AGAIN_EVERY = RETRY_EVERY - 300   # after a check that failed or was cut short (the launcher looks every 30 minutes, and not a moment too early)
APPLY_TRIES = U.APPLY_TRIES
INSTALL_WAIT = 60                 # seconds a start waits for another one that is installing a release (installing_elsewhere)
INSTALL_TIMEOUT = 180             # the new release's linux.py --install: seconds, but its scan may take linux.SCAN_TIMEOUT (120)
ROOM = 8                          # a release takes about this many times its download: that, unpacked, and the app made from it
EXIT_RELAUNCH = 6                 # --apply-staged: a new Cinder is in, start the launcher again
SELF_UPDATE_ENV = "CINDER_SELF_UPDATE"   # set for the new release's --install: keep app.prev and update.json


def _log(msg):
    print(f"cinder: {msg}", file=sys.stderr)


# ---------------------------------------------------------------- the install

def command(root, lx):
    """How the user starts `cinder` in a terminal, for the texts below."""
    return lx.cinder_command(lx.load_conf(root))


def release_install(root, lx):
    """True for an install this updater may update: made by the one-line installer from a release."""
    conf = lx.load_conf(root)
    return bool(conf) and not conf.get("source") and not conf.get("dev") \
        and os.path.isfile(os.path.join(root, "install.sh")) and os.path.isfile(os.path.join(root, "app", "VERSION"))


def installed_build(root):
    """app/VERSION (the release's build id, "0.14.0+abc1234"), or None."""
    try:
        with open(os.path.join(root, "app", "VERSION"), encoding="utf-8") as f:
            v = f.read().strip()
    except OSError:
        return None
    return v if U.parse_version(v) else None


def discord_build(root, lx):
    """The Discord build install.sh recorded (install.conf discord_build, kept by --check-update),
    else the release id in the Phoenix binary."""
    b = lx.install_conf(root).get("discord_build")
    if b:
        return b
    ph = lx.load_conf(root).get("phoenix")
    return lx.phoenix_release(ph) if ph and os.path.isfile(ph) else None


def set_install_conf(root, **kv):
    """install.sh's install.conf with these keys set (last line wins, as its conf_get reads it)."""
    path = os.path.join(root, "install.conf")
    try:
        with open(path, errors="replace") as f:
            lines = [ln for ln in f.read().splitlines() if ln.partition("=")[0] not in kv]
    except OSError:
        lines = []
    lines += [f"{k}={v}" for k, v in kv.items()]
    keep.put(path, "\n".join(lines) + "\n")


def config(paths):
    """launcher.json: "updates" (auto, notify, off: the Updater page and `cinder --updates` set it)
    and "update_base" (a test server). U.Damaged when it is there but says nothing: cut short, broken by hand, not to be
    read, or a link to nowhere."""
    try:
        with open(paths.config, encoding="utf-8-sig") as f:
            cfg = json.load(f)
    except FileNotFoundError:
        return U.Damaged() if os.path.islink(paths.config) else {}
    except (OSError, ValueError, RecursionError):
        return U.Damaged()
    return cfg if isinstance(cfg, dict) else U.Damaged()


def mode_now(cfg):
    """auto, notify or off: automatic when the user chose nothing. Also while Cinder is paused for a Discord build: a new
    release is what ends that (_unpause). install.sh updates_mode and update_mode (runtime/core/updater_native.cpp) say the same."""
    return U.mode_of(cfg, "auto")


SAID = {"auto": "Cinder installs new versions by itself when Discord starts",
        "notify": "Cinder tells you about new versions and installs them when you say so",
        "off": "Cinder doesn't look for new versions by itself any more"}


def show_mode(root, lx):
    """`cinder --updates` alone."""
    mode = mode_now(config(U.Paths(root)))
    print(f"{SAID[mode]} (updates: {mode}). To change that: {command(root, lx)} --updates auto, notify or off")
    return 0


def set_mode(root, mode):
    paths = U.Paths(root)
    if mode not in U.MODES:
        raise SystemExit(f"cinder: --updates takes {', '.join(U.MODES)}, not {mode!r}")
    cfg = config(paths)
    cfg["updates"] = mode
    U.write_json(paths.config, cfg)
    _log(f"{SAID[mode]} (updates: {mode})")
    return 0


# ---------------------------------------------------------------- the release

def compat_version(entry, build):
    """The version a manifest's "discord" entry has for build, which is a release id for a Discord that Cinder
    didn't download (install.sh linux_phoenix_build)."""
    builds = (entry or {}).get("builds") or {}
    return next((v for v, b in builds.items() if build and (b or {}).get("release") == build), build)


def brings_another(root, lx, listed, discord, have):
    """The release calls this Discord bad, so that one is off already (linux_discord.py mind_pause), and lists one that needs
    a newer Cinder than have. Where Cinder looks after Discord, that one can only come once the release is in."""
    builds = {v: b or {} for v, b in ((listed or {}).get("builds") or {}).items()}
    return bool(lx.install_conf(root).get("phoenix_owned")) and builds.get(compat_version(listed, discord), {}).get("status") == "bad" \
        and any(b.get("status") in ("ok", "partial") and (U.parse_version(b.get("cinder")) or (0,)) > have for b in builds.values())


def need_room(folder, need):
    """OSError when that many bytes aren't free: a full disk costs no download and no try."""
    free = shutil.disk_usage(folder).free
    if free < need:
        raise OSError(f"not enough free space in {folder}: it needs {need / 1e6:.0f} MB, {free / 1e6:.0f} MB is free")


def assets(m):
    """{"bundle": the Linux bundle, "script": install.sh} of the manifest. ValueError when missing."""
    out = {}
    for f in m.get("files") or []:
        if not isinstance(f, dict):
            continue
        if (f.get("os"), f.get("arch")) == OS_ARCH and f.get("role") == "bundle":
            out.setdefault("bundle", f)
        elif f.get("role") == "script" and f.get("name") == "install.sh":
            out.setdefault("script", f)
    missing = [r for r in ("bundle", "script") if r not in out]
    if missing:
        raise ValueError(f"the release has no {', '.join(missing)} for {'-'.join(OS_ARCH)}")
    for f in out.values():
        if not isinstance(f.get("sha256"), str) or len(f["sha256"]) != 64 or not isinstance(f.get("size"), int):
            raise ValueError(f"{f.get('name')}: no sha256/size in the manifest")
        if "/" in f["name"] or "\\" in f["name"] or f["name"] in (".", ".."):
            raise ValueError(f"bad file name {f['name']!r}")
    return out


def needs_version(root, lx, listed, discord, have, offered):
    """A version-only upgrade can lift a pause or unlock the next managed Discord."""
    builds = (listed or {}).get("builds") or {}
    current = compat_version(listed, discord)
    managed = lx.install_conf(root).get("phoenix_owned")
    for version, entry in builds.items():
        if version != current:
            if not managed:
                continue
            if (builds.get(current) or {}).get("status") != "bad":
                candidate, installed = U.parse_version(version), U.parse_version(current)
                if candidate and installed and candidate < installed:
                    continue
        required = U.parse_version((entry or {}).get("cinder"))
        if required and have < required <= offered and entry.get("status") in ("ok", "partial"):
            return True
    return False


def installed_matches(root, manifest):
    """Compare local files with the signed release. Never take paths from its metadata."""
    try:
        files = assets(manifest)
        expected = files["bundle"].get("content_sha256")
        if not expected or U._digest(os.path.join(root, "install.sh")) != files["script"]["sha256"]:
            return False
        app = os.path.join(root, "app")
        folder = os.path.join(app, "patcher")
        if not U._directory(app) or not U._directory(folder):
            return False
        names = {name for name in os.listdir(folder) if name.endswith(".py")}
        if not {"linux.py", "updater.py"} <= names or not os.access(os.path.join(app, "cinder-scan"), os.X_OK):
            return False
        hashes = {name: U._digest(os.path.join(app, name)) for name in ("libcinder.so", "cinder-scan", "cinder-modules.txt")}
        hashes.update({"patcher/" + name: U._digest(os.path.join(folder, name)) for name in names})
        return buildinfo.app_content_id(hashes) == expected
    except (OSError, KeyError, TypeError, ValueError):
        return False


def _payload_hashes(folder):
    """Cover every file the installer can use, including Python modules added after extraction."""
    hashes = {}
    pending = ["install.sh", "bundle"]
    while pending:
        rel = pending.pop()
        path = os.path.join(folder, rel)
        if os.path.islink(path):
            raise ValueError(f"{rel}: unexpected link in staged release")
        if os.path.isdir(path):
            pending.extend(os.path.join(rel, name) for name in os.listdir(path))
        elif os.path.isfile(path):
            hashes[rel] = buildinfo.sha256_file(path)
        else:
            raise ValueError(f"{rel}: not a plain file or directory")
    return hashes


def _check_version(bundle, version, build):
    """VERSION contains the full build id, including the suffix for a republished release."""
    if not isinstance(build, str) or not U.VERSION_RE.fullmatch(build) or build.split("+", 1)[0] != version:
        raise ValueError("the manifest build does not match the release VERSION")
    with open(os.path.join(bundle, "VERSION"), "rb") as f:
        expected = build.encode()
        if f.read(len(expected) + 3) not in (expected, expected + b"\n", expected + b"\r\n"):
            raise ValueError(f"bundle VERSION does not match {build}")


def _intact(folder, version):
    """A complete stage of version, with every file as its own record says (updater._intact for Linux)."""
    try:
        record = os.path.join(folder, "staged.json")
        s = {} if os.path.islink(folder) or os.path.islink(record) else U.read_json(record)
        if s.get("version") != version or _payload_hashes(folder) != s.get("payload"):
            return False
        _check_version(os.path.join(folder, "bundle"), version, s.get("build"))
        return True
    except (OSError, ValueError):
        return False


def staged(paths, version, build=None, st=None):
    """Return the verified stage or None. Old stages without a receipt must be downloaded again. The receipt is
    the one in st, what the caller read of update.json (read here without it: U.StateUnreadable, not None)."""
    expected = (U.load_state(paths) if st is None else st).get("stage_sha256")
    try:
        folder = paths.stage(version)
        record = os.path.join(folder, "staged.json")
        if not expected or os.path.islink(folder) or os.path.islink(record) or not os.path.isfile(record):
            return None
        if buildinfo.sha256_file(record) != expected:
            return None
        s = U.read_json(record)
        if s.get("trust") != U.RELEASE_KEY or s.get("version") != version or (build is not None and s.get("build") != build):
            return None
        if _payload_hashes(folder) != s.get("payload"):
            return None
        _check_version(os.path.join(folder, "bundle"), version, s.get("build"))
        return s
    except (OSError, ValueError):
        return None


def staged_latest(paths, st):
    """The stage of the release update.json names, exactly its build (latest_build), or None."""
    v = st.get("latest")
    return staged(paths, v, st.get("latest_build") or v, st) if v else None


def wish_of(st):
    """What a yes is for: the release update.json names, exactly its build; None if none."""
    v = st.get("latest")
    return {"version": v, "build": st.get("latest_build") or v} if v else None


def wanted_here(st):
    """The user asked for the release update.json names (not an earlier one, nor another build)."""
    return bool(st.get("wanted")) and bool(st.get("wanted_for")) and st.get("wanted_for") == wish_of(st)


def lets_in(mode, st):
    """Whether the release update.json names goes in at a start: in mode "off" only when `cinder --update-now` asked for it
    while the mode was "off" already (st["wanted"] is that word then). A yes from before "off" doesn't count."""
    return mode == "auto" or wanted_here(st) and (mode != "off" or st["wanted"] == "off")


def drop_unwanted(paths, st):
    """A wish for another release or build than update.json names goes (asked again for this one)."""
    if (st.get("wanted") or st.get("wanted_for")) and not wanted_here(st):
        for k in ("wanted", "wanted_for", "restart"):
            st.pop(k, None)
        U.save_state(paths, st)


TAKING = ".taking"     # update-request.json.<time>.<id>.taking: a request a round has taken
CUT_SHORT = ("failed", "checking", "downloading")   # (the last two: a check that didn't get to its end)


def _come_back(paths, now=None):
    """The launcher script looks only at update.json's age: after a check that failed, and while one is at work (it can be cut
    short), the file is made that much older, so that the next look comes after AGAIN_EVERY and not after CHECK_EVERY."""
    now = time.time() if now is None else now
    with contextlib.suppress(OSError, U.StateUnreadable):
        st = U.load_state(paths)
        if st.get("state") not in CUT_SHORT or st.get("mode") == "off":
            return
        try:
            left = float(st["checked_at"]) + AGAIN_EVERY - now
        except (KeyError, TypeError, ValueError):
            left = 0
        at = time.time() + min(max(left, 0), AGAIN_EVERY) - CHECK_EVERY
        os.utime(paths.state, (at, at))


TAKING_STALE = 600    # seconds: one this old was left by a round that died while reading it


def take_request(paths, now=None):
    """update-request.json's (action, scope, newest), read once and removed; (None, None, False) if
    there is none. scope: the release the request names ({"version", "build"}: the one the Updater
    page or install.sh --check-update showed the user), else None; newest: `cinder --update-now`'s
    (no screen: for whatever release this round's check finds, and it prints which).
    The file is first renamed to a name of this round's own (atomic): a request written while it
    is read stays in update-request.json for the next round instead of being removed unread."""
    now = time.time() if now is None else now
    d, base = os.path.split(paths.request)
    with contextlib.suppress(OSError):
        for name in os.listdir(d):   # left by a round that died between taking and removing one
            if name.startswith(base + ".") and name.endswith(TAKING):
                with contextlib.suppress(ValueError, OSError):
                    if now - int(name[len(base) + 1:].split(".")[0]) > TAKING_STALE:
                        os.remove(os.path.join(d, name))
    mine = f"{paths.request}.{int(now)}.{uuid.uuid4().hex}{TAKING}"
    try:
        os.replace(paths.request, mine)
    except OSError:   # none waiting (or not ours to take now: the next round takes it)
        return None, None, False
    try:
        body = U.read_json(mine)
    finally:
        with contextlib.suppress(OSError):
            os.remove(mine)
    body = body if isinstance(body, dict) else {}
    action = body.get("action")
    action = action if action in ("check", "install", "restart") else None
    scope = {k: body.get(k) for k in ("version", "build")}
    ok = all(isinstance(v, str) and v for v in scope.values())
    return action, (scope if ok else None), body.get("newest") is True


def check(paths, root, lx, cfg, discord, opener=U.open_url, now=None):
    """Standalone check. A busy updater owns the state and will finish its own round."""
    with _update_lock(paths) as acquired:
        if not acquired:
            return U.load_state(paths), None, None
        try:
            return _check(paths, root, lx, cfg, discord, opener, now)
        finally:
            _come_back(paths, now)


def _check(paths, root, lx, cfg, discord, opener, now):
    """Read the manifest and update the state. Returns (state, manifest or None, files base)."""
    st = U.load_state(paths)
    if st.get("state") in U.UNFINISHED:
        return st, None, None
    now = time.time() if now is None else now
    cur = installed_build(root)
    st.pop("looking", None)
    st.update(mode=mode_now(cfg), current=cur, checked=U.now_iso(now), checked_at=now, error=None)
    base = U.base_of(cfg, {"base_url": lx.install_conf(root).get("base_url")})
    if base and base == U.DEFAULT_BASE:     # nothing saved, or the address of before Linux had its own: that one is for Windows now
        base = lx.RELEASES
    if base is U.NO_BASE:
        st.update(state="idle", error="no release location is configured for this build")
        U.save_state(paths, st)
        return st, None, None
    # A downloaded release stays "staged" meanwhile: cut short here, the next start still installs it.
    st["state"] = "staged" if st.get("state") == "staged" and staged_latest(paths, st) else "checking"
    U.save_state(paths, dict(st, looking=True))
    _come_back(paths, now)
    try:
        m, fbase = U.read_manifest(base, opener)
        # (one key signs the releases of every system)
        wrong = None if "linux" in (m.get("systems") or ()) else f"the release at {base} is for another system"
    except Exception as e:   # network, TLS, JSON
        wrong = f"could not read the release manifest: {e}"
    if wrong:   # again at the next interval
        st.update(state="staged" if staged_latest(paths, st) else "failed", error=wrong)
        U.save_state(paths, st)
        return st, None, None
    latest = m["version"]
    st.update(latest=latest, latest_build=m.get("build") or latest, released=m.get("released"), urgent=m.get("urgent") is True,
              notes=m.get("notes") if isinstance(m.get("notes"), str) else None,
              notes_url=m.get("notes_url") if str(m.get("notes_url", "")).startswith("https://") else None)
    have = U.parse_version(cur)
    listed, offered = (m.get("discord") or {}).get("-".join(OS_ARCH)), U.parse_version(latest)
    if have and offered and offered >= have and isinstance(listed, dict):
        st["discord"] = listed   # which Discord builds work: for linux_discord.py
    if have is None:
        st.update(state="idle", error="the installed version is unknown (no app/VERSION)")
    elif U.parse_version(latest) <= have:
        st["state"] = "idle"
    elif U.given_up(st, latest, discord):
        # (with the reason it was given up for: this check says no more than that one did)
        crashed, why = map((st.get("last") or {}).get, ("crashed", "why"))
        st.update(state="idle", error=f"Cinder {latest} was taken back: {why}; waiting for a newer release or Discord build"
                  if crashed else f"Cinder {latest} could not be installed for Discord {discord or ''} here"
                                      f"{f' ({why})' if why else ''} and was rolled back; waiting for a newer release or Discord build")
    elif installed_matches(root, m) and not needs_version(root, lx, listed, discord, have, offered):
        st["state"] = "idle"
    elif not U.supports(m, compat_version(listed, discord), OS_ARCH) and not brings_another(root, lx, listed, discord, have):
        st.update(state="available", error=f"Cinder {latest} does not list Discord {discord} yet")
    elif U.parse_version(m.get("min_updater")) and U.parse_version(m["min_updater"]) > have:
        st.update(state="available", error=f"Cinder {latest} needs the installer: {command(root, lx)} --update")
    else:
        try:
            assets(m)
            st["state"] = "staged" if staged_latest(paths, st) else "available"   # another build: staged again
        except ValueError as e:
            st.update(state="available", error=str(e))
    if st["state"] not in ("available", "staged"):
        for k in ("restart", "wanted", "wanted_for"):
            st.pop(k, None)
    if not U.save_state(paths, st):   # update.json names another release: a download now would be recorded as that one
        return st, None, None
    return st, m, fbase


def _safe_members(t, dest):
    """The tar's members, refused if any would land outside dest or is a link or a device."""
    dest = os.path.realpath(dest)
    out = []
    for mem in t.getmembers():
        p = os.path.realpath(os.path.join(dest, mem.name))
        if p != dest and not p.startswith(dest + os.sep):
            raise ValueError(f"{BUNDLE}: entry outside the folder: {mem.name}")
        if not (mem.isfile() or mem.isdir()):
            raise ValueError(f"{BUNDLE}: not a plain file or folder: {mem.name}")
        out.append(mem)
    return out


def _drop(lx, folder):
    """An old download goes. One that cannot is only named."""
    try:
        lx.delete_tree(folder, os.path.dirname(os.path.dirname(folder)))   # (<root>/updates/<version>)
    except OSError as e:
        _log(f"left {folder}: {e.strerror or e}")


def stage(paths, m, fbase, opener=U.open_url):
    """Download and check the bundle and install.sh into updates/<version>/, unpack the bundle in
    bundle/ there. Returns the version staged; older stages go once it is in, and a failed
    download leaves nothing (updater.new_stage). Never through a link: a folder of that name
    in there isn't known to be Cinder's."""
    version = m["version"]
    if os.path.islink(paths.updates):
        raise OSError(f"{paths.updates} is a link, and Cinder does not download through it: remove the link")
    files = assets(m)
    need_room(paths.home, files["bundle"]["size"] * ROOM)
    with U.new_stage(paths, version, receipt=True, intact=_intact) as dest:
        _come_back(paths)   # (it says "downloading" now)
        _stage_files(dest, m, files, fbase, opener)
    _log(f"Cinder {version} is downloaded and checked; it goes in at the next start of Discord")
    return version


def _release_ids(d, versions):
    return sorted(d["builds"][v]["release"] for v in versions if d["builds"][v].get("release"))


def _stage_files(dest, m, files, fbase, opener):
    """Download, unpack and record the checked payload in staged.json."""
    dl = os.path.join(dest, "files")
    for role in ("bundle", "script"):
        f = files[role]
        U.download(U.join(fbase, f["url"]), os.path.join(dl, f["name"]), f["size"], f["sha256"], opener)
    bundle = os.path.join(dest, "bundle")
    os.makedirs(bundle)
    with tarfile.open(os.path.join(dl, files["bundle"]["name"]), "r:gz") as t:
        kw = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}   # (Python 3.12+: checks it again)
        t.extractall(bundle, members=_safe_members(t, bundle), **kw)
    for n in ("libcinder.so", "cinder-scan", os.path.join("patcher", "linux.py")):
        if not os.path.isfile(os.path.join(bundle, n)):
            raise ValueError(f"{files['bundle']['name']} has no {n}")
    build = m.get("build") or m["version"]
    _check_version(bundle, m["version"], build)
    os.replace(os.path.join(dl, files["script"]["name"]), os.path.join(dest, "install.sh"))
    os.remove(os.path.join(dl, files["bundle"]["name"]))   # unpacked: the archive is not needed again
    os.rmdir(dl)
    payload = _payload_hashes(dest)
    if payload["install.sh"] != files["script"]["sha256"].lower():
        raise ValueError("staged install.sh: SHA-256 mismatch")
    d = (m.get("discord") or {}).get("-".join(OS_ARCH)) or {}
    U.write_json(os.path.join(dest, "staged.json"), {
        "trust": U.RELEASE_KEY, "version": m["version"], "build": build, "payload": payload, "staged": U.now_iso(),
        "discord_builds": U.good_builds(d) + _release_ids(d, U.good_builds(d)),
        "discord_bad": U.bad_builds(d) + _release_ids(d, U.bad_builds(d)), "unlisted": d.get("unlisted")})


def tick(root, lx, opener=None, now=None, tell=None):
    """--update-check: check and stage, including requests queued while busy. Never install here."""
    try:
        _drain(root, lx, opener or U.open_url, now, tell or lx.notify)
    except U.StateUnreadable as e:   # nothing is deleted or written over: the next check reads it again
        _log(f"{e}; trying again later")
        return 1
    return 0


@contextlib.contextmanager
def _update_lock(paths, timeout=0):
    """Only treat contention on entry as busy. A timeout inside the operation must propagate."""
    with contextlib.ExitStack() as locks:
        try:
            locks.enter_context(U.file_lock(paths.lock, timeout=timeout))
        except TimeoutError:
            yield False
        else:
            yield True


def _drain(root, lx, opener, now, tell):
    """Each round owns update.lock from its first read through its last write. Return the
    result of a CLI check we actually ran, never another caller's cached state."""
    paths = U.Paths(root)
    previous = result = None
    while True:
        with _update_lock(paths) as acquired:
            if not acquired:
                return result
            checked_at = time.time() if now is None else now
            _recover(paths, root, lx, checked_at)
            if not release_install(root, lx):
                st = U.load_state(paths)
                message = f"installed from a checkout (or by hand): {command(root, lx)} --update updates it"
                if st.get("error") != message:
                    st.update(state="idle", checked_at=checked_at, error=message)
                    U.save_state(paths, st)
                else:
                    os.utime(paths.state)
                return result
            request = take_request(paths, checked_at)
            if previous is not None and not request[0]:
                return result
            if request != previous:   # coalesce repeated clicks for the same action and offer
                try:
                    _tick(root, lx, paths, opener, checked_at, tell, request)
                except U.StateUnreadable:   # nothing was done for it
                    action, scope, newest = request
                    U.give_back_request(paths, action and dict(scope or {}, action=action, newest=newest))
                    raise
                _come_back(paths, checked_at)
                if request == ("install", None, True):
                    result = U.load_state(paths)
                previous = request
        # Look after unlocking. A click before unlock is ours to handle; a later one
        # can start its own check. Each round takes the exact offer the caller wrote.
        if not os.path.isfile(paths.request):
            return result


def _tick(root, lx, paths, opener, now, tell, request):
    req, scope, newest = request
    cfg = config(paths)
    mode = mode_now(cfg)
    st = U.load_state(paths)
    if st.get("state") in U.UNFINISHED:
        return 0
    # A check interrupted after staging can still have a complete Linux bundle.
    U.clean_stages(paths, validate=staged_latest, intact=_intact)
    st = U.load_state(paths)
    if st.get("state") == "downloading":
        try:
            with U.file_lock(os.path.join(paths.home, "update-stage.lock"), timeout=0):
                st = U.load_state(paths)
                if st.get("state") == "downloading" and staged_latest(paths, st):   # cut short: only its last record is missing
                    st.update(state="staged", error=None)
                    U.save_state(paths, st)
        except (TimeoutError, OSError):   # (a download runs)
            pass
    # Also with a signed release, in mode "notify" a yes counts only for the release
    # it was given for, exactly its build (wanted_for): the one the request names (the Updater page
    # and install.sh send the version and build they showed), or for `cinder --update-now` the one
    # this round's check finds. A request that names none is a yes to nothing (what update.json
    # says now may not be what was on screen: a check can change it meanwhile). A wish for another
    # release or build than update.json names goes.
    bind = fresh = False
    if req in ("install", "restart") and (mode != "off" or newest):
        if scope or newest:
            fresh = True   # (tested against update.json after this round's check, which may be its first)
            st["wanted"] = "off" if mode == "off" else True   # (lets_in)
            if scope:
                st["wanted_for"] = scope
            else:
                st.pop("wanted_for", None)
                bind = True
            U.save_state(paths, st)
        else:
            _log(f"an {req} request that names no release: nothing is installed for it")
    if not fresh:
        drop_unwanted(paths, st)
    try:
        last = float(st["checked_at"])
    except (KeyError, TypeError, ValueError):
        last = None   # never checked
    # Restart acts on the exact download shown, even if a scheduled check is overdue.
    # (without "discord" the last check was an older Cinder's: linux_discord.py needs to know which builds work)
    due = req != "restart" and (req is not None or last is None or now - last >= CHECK_EVERY
                                or ("discord" not in st and st.get("state") != "failed")
                                or now < last or (st.get("state") in CUT_SHORT and now - last >= AGAIN_EVERY))
    if (mode == "off" and req != "check" and not bind) or not due:
        st["mode"] = mode
        drop_unwanted(paths, st)   # (a yes for another release than update.json names: no check to wait for)
        U.save_state(paths, st)   # (also its age, which the launcher script goes by)
        return 0
    st, m, fbase = _check(paths, root, lx, cfg, discord_build(root, lx), opener, now)
    if bind and st.get("wanted") and st.get("state") in ("available", "staged") and wish_of(st):
        st["wanted_for"] = wish_of(st)
        U.save_state(paths, st)
    drop_unwanted(paths, st)   # the check may have found another release or build
    if m and st.get("state") == "available" and not st.get("error") and lets_in(mode, st):
        try:
            stage(paths, m, fbase, opener)
        except Exception as e:   # a broken download: again at the next interval
            U.update_state(paths, lambda s: s.update(state="failed", error=f"could not download Cinder {m['version']}: {e}"))
            _log(f"could not download Cinder {m['version']}: {e}")
        st = U.load_state(paths)
    told = st.get("latest_build") or st.get("latest")   # (once per build: a wish for another one went)
    if st.get("state") in ("available", "staged") and mode == "notify" and not wanted_here(st) \
            and st.get("told") != told and not st.get("error"):
        cinder = command(root, lx)
        tell(f"Cinder {st['latest']} is available",
             f"Install it: Cinder's Updater page in Discord's settings, or `{cinder} --update-now` (installed at the next "
             f"start of Discord). `{cinder} --updates auto` installs new releases by itself.")
        U.update_state(paths, lambda s: s.__setitem__("told", s.get("latest_build") or s.get("latest")))
    return 0


def want(root, lx, opener=None, tell=None):
    """`cinder --update-now`: the newest release, checked and staged now, goes in at the next start."""
    paths = U.Paths(root)
    if not release_install(root, lx):
        raise SystemExit(f"cinder: this install is not from a release; `{command(root, lx)} --update` updates it")
    U.write_json(paths.request, {"action": "install", "at": U.now_iso(), "newest": True})
    try:
        st = _drain(root, lx, opener or U.open_url, None, tell or lx.notify)
    except U.StateUnreadable as e:   # (the request waits for the next check)
        print(f"Cinder: {e}. Try again later.")
        return 1
    if st is None:
        print("Cinder: update request queued. Another updater is busy. Check again later.")
        return 1
    if st.get("state") == "staged":
        print(f"Cinder {st.get('latest')} is ready: it goes in the next time Discord starts.")
    elif st.get("state") == "idle" and not st.get("error"):
        print(f"Cinder {st.get('current')} is up to date.")
    else:
        print(f"Cinder: {st.get('error') or st.get('state')}")
        return 1
    return 0


# ---------------------------------------------------------------- apply and roll back

def wait_exit(pid, timeout=60, sleep=time.sleep):
    """Until /proc/<pid> is gone (Discord closing after "Update and restart"), at most timeout s."""
    end = time.monotonic() + timeout
    while os.path.exists(f"/proc/{int(pid)}") and time.monotonic() < end:
        sleep(0.25)


def _backup(root):
    return os.path.join(root, "linux.json.prev")


def _aside(root, lx):
    """A free name for the app that failed. app.failed can be taken by something that isn't Cinder's, so
    then another name that the next install and an uninstall clean up, and as the last one app.kept."""
    for name in ("app.failed", "app.old", "app.new"):
        lx.tidy_up(root, name)
        if not os.path.lexists(os.path.join(root, name)):
            return name
    return os.path.basename(lx.free_kept(root))


def _put_back(root, lx):
    """The old app (app.prev), its linux.json and its version in install.conf back in place, its launcher and menu
    entries written again from this (the old) release's templates. app/ is never left missing."""
    app, prev = os.path.join(root, "app"), os.path.join(root, "app.prev")
    if os.path.isdir(prev):
        bad = _aside(root, lx)
        if os.path.isdir(app):
            os.replace(app, os.path.join(root, bad))
        os.replace(prev, app)
        if bad in lx.APP_FOLDERS:
            lx.tidy_up(root, bad)
        else:
            _log(f"the app that failed is in {os.path.join(root, bad)}: delete it yourself")
    build = installed_build(root)
    if build and lx.install_conf(root).get("version", build) != build:   # (the install was cut short after it had written it)
        try:
            set_install_conf(root, version=build)
        except OSError as e:
            _log(f"could not write Cinder {build} into install.conf: {e}")
    failed = lx.load_conf(root)
    if os.path.isfile(_backup(root)):   # (the steps above come first: _recover repeats them as long as this file is there)
        os.replace(_backup(root), os.path.join(root, "linux.json"))
    # The failed install's scan may have left the new runtime in <data>/runtime: the next start
    # scans again with the old one instead of trusting a stamp that may still match it.
    with contextlib.suppress(OSError):
        os.remove(os.path.join(root, "runtime", "stamp"))
    conf = lx.load_conf(root)
    # The failed install can have made its menu entry under another name (desktop_files). Nothing would know that one now.
    lx.remove_desktop(root, [n for n in lx.desktop_files(failed) if n not in lx.desktop_files(conf)])
    if failed.get("links_before") and not conf.get("links_before") and lx.takes_links(conf):   # (it has the links from that app already)
        conf["links_before"] = failed["links_before"]
        lx.save_conf(root, conf)
    if conf.get("python") and conf.get("cli") and conf.get("phoenix") and conf.get("runtime"):
        launcher = lx.write_launcher(conf, root)
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            lx.write_desktop(root, launcher, conf)


def _trusted(root, lx, conf):
    """Whether the release in app/ is worth going back to: it ran with this Discord. Not when it is paused for it,
    nor when Discord crashed with it too or its scan failed."""
    try:
        key = lx.stamp(conf["phoenix"], conf["runtime"])
    except (KeyError, OSError):
        return False
    return not os.path.exists(os.path.join(root, "paused")) and (lx.read_stock(root) or ("",))[0] != key \
        and lx.load_state(root)["crashes"].get(key, {}).get("count", 0) < lx.CRASH_LIMIT


def _on_trial(root, lx, version, build, before):
    """The release that just went in, until a start with it has lasted (linux.py exited)."""
    try:
        conf, st = lx.load_conf(root), lx.load_state(root)
        st["trial"] = {"key": lx.stamp(conf["phoenix"], conf["runtime"]), "version": version, "build": build, "from": before}
        lx.save_state(root, st)
    except (KeyError, OSError) as e:
        _log(f"could not note that Cinder {build} is new ({e}): a crash at start will not bring Cinder {before} back")


def _previous_back(root, lx, build, run=None):
    """_put_back for a release that was installed to the end: linux.json and install.conf name the one before it
    (build) again, and its own linux.py writes the launcher and the menu entries. Said again after an interruption.
    The one before doesn't know which maps were revoked since: it finds them among those it may not take."""
    import linux_maps
    import mapapply
    try:
        linux_maps.refuse(root, mapapply.REVOKED_MAPS)
    except OSError as e:
        _log(f"could not note the revoked maps ({e})")
    if os.path.isdir(os.path.join(root, "app.prev")):
        _put_back(root, lx)
    conf = lx.load_conf(root)
    conf["version"] = build
    lx.save_conf(root, conf)
    set_install_conf(root, version=build)
    # An older release can call its entries something else, and would never remove these.
    names = lx.desktop_files(conf)
    lx.remove_desktop(root, names)
    env = dict(os.environ, CINDER_DATA_DIR=root, PYTHONDONTWRITEBYTECODE="1")
    env.pop("LD_PRELOAD", None)
    try:
        rc = (run or _run)([sys.executable, os.path.join(root, "app", "patcher", "linux.py"), "--write-launcher"], env)
    except Exception as e:   # (OSError, a timeout)
        rc = e
    if rc != 0:   # (_put_back wrote the launcher from this release's template, which starts the same files)
        _log(f"Cinder {build} did not write its own launcher ({rc})")
        if lx.is_record(conf):   # (else nobody knows which entries are this install's: the usual ones can be another Cinder's)
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                lx.write_desktop(root, lx.launcher_path(conf), conf)
    elif lx.links_handler(conf) and "links_before" in conf:   # (one from before `cinder --links` takes no links next to another Discord)
        lx.give_links_back(conf, names)
        lx.save_conf(root, conf)


def take_back(root, lx, trial, why, now=None, tell=None, run=None):
    """The release that went in last (trial: linux_crash.py) crashes at its first starts: the one before it goes
    back in, and the release is not offered again until there is a newer one or another Discord build. Returns the
    build that is back, or None when that can't be done now (nothing has changed then)."""
    paths, prev = U.Paths(root), os.path.join(root, "app.prev")
    now = time.time() if now is None else now
    version, build, before = trial["version"], trial["build"], trial["from"]
    with _update_lock(paths, timeout=10) as acquired:
        if not acquired:
            _log(f"Cinder {build} is not taken back now: another updater is busy")
            return None
        try:
            with open(os.path.join(prev, "VERSION"), encoding="utf-8") as f:
                there = f.read().strip() == before and os.path.isfile(os.path.join(prev, "patcher", "linux.py"))
        except OSError:
            there = False
        if not there or os.path.islink(prev) or not release_install(root, lx) or installed_build(root) != build:
            _log(f"Cinder {build} is not taken back: Cinder {before} is not there any more")
            return None

        def begin(st):
            if st.get("state") in U.UNFINISHED:
                return False
            st.update(applying={"version": version, "build": build, "from": before, "at": U.now_iso(now), "swapped": True,
                                "crashed": why, "was": st.get("state")}, state="rollback-pending")
            return True
        if not U.update_state(paths, begin):   # without the record nobody could finish it after an interruption
            return None
        _log(f"{why}: taking Cinder {build} back, Cinder {before} goes in again")
        _previous_back(root, lx, before, run)
        _taken_back(paths, version, discord_build(root, lx), before, why, now)
    (tell or lx.notify)(f"Cinder {version} was taken back",
                        f"{why}. Cinder {before.split('+')[0]} is back. It updates again when there is a newer version of Cinder or of Discord.")
    return before


def _taken_back(paths, version, discord, before, why, now):
    """Record it: given up (U.given_up) like a release that could not be installed. A newer one stays offered."""
    def rec(st):
        was = (st.pop("applying", None) or {}).get("was")
        st["current"] = before
        st["last"] = {"version": version, "discord": discord, "result": "rolled-back", "crashed": True, "why": why, "at": U.now_iso(now)}
        if st.get("latest") not in (None, version):
            st["state"] = was if was in ("available", "staged") else "idle"
            return
        for k in ("wanted", "wanted_for", "restart", "attempts", "stage_sha256"):
            st.pop(k, None)
        st.update(state="idle", error=f"Cinder {version} was taken back: {why}; waiting for a newer release or Discord build")
    U.update_state(paths, rec)


def _unpause(root, s):
    """install.sh's pause (<data>/paused: the build, then the binary's stat) lifted when the new
    release lists that build (or lets unlisted ones run). Never for one that it calls bad."""
    path = os.path.join(root, "paused")
    try:
        with open(path) as f:
            build = f.readline().strip()
    except OSError:
        return
    if build not in (s.get("discord_bad") or []) and (build in (s.get("discord_builds") or []) or s.get("unlisted") == "try"):
        os.remove(path)
        _log(f"Cinder {s.get('version')} supports Discord {build}: no longer paused")


STILL_OFF = "Discord still starts without it: this version doesn't work with the Discord you have either."


def _still_paused(root, binary):
    """Whether the next start is without Cinder: the start script's rule (linux.py), the pause is for exactly this file."""
    try:
        with open(os.path.join(root, "paused")) as f:
            stamp = f.read().split("\n")[1]
        s = os.stat(binary)
    except (OSError, IndexError, TypeError, ValueError):
        return False
    return stamp == f"{s.st_size} {int(s.st_mtime)} {s.st_ino}"


def installing_elsewhere(paths):
    """Another start has update.lock and installs a release, or is about to: wait until it is done. app/ is moved meanwhile,
    so going on would mean Discord without Cinder. Not for a check, which has the lock too and may download for minutes:
    update.json says "looking" then, or not "staged". True when this start waited."""
    end = time.monotonic() + INSTALL_WAIT
    waited = False
    while time.monotonic() < end:
        try:
            st = U.load_state(paths)
            busy = (st["state"] in U.UNFINISHED or st["state"] == "staged" and not st.get("looking")) and U.lock_held(paths.lock)
        except U.StateUnreadable:
            busy = False
        if not busy:
            return waited
        waited = True
        time.sleep(0.2)
    _log(f"another start is still installing a release after {INSTALL_WAIT} s: going on without waiting")
    return waited


def apply_staged(root, lx, run=None, now=None, after_pid=None, tell=None, restart_for=None):
    """--apply-staged: install the staged release if it is due. EXIT_RELAUNCH when a new release is
    in (the launcher starts again from its new script), else 0 (Discord starts as it would have).
    restart_for: the (version, build) on the Restart button that was pressed. It comes with the
    helper and not from update-request.json, which a check may or may not have taken by now."""
    paths = U.Paths(root)
    now = time.time() if now is None else now
    tell = tell or lx.notify
    if after_pid:
        wait_exit(after_pid)
        # Auxiliary processes outlive the main PID. Give them time to exit without
        # holding up the check that consumes the page's restart request.
        phoenix = lx.load_conf(root).get("phoenix")
        end = time.monotonic() + 20
        while phoenix and lx.discord_running(phoenix) and time.monotonic() < end:
            time.sleep(0.25)
    # (the other start may have written the launcher anew: this one goes on with that)
    done = EXIT_RELAUNCH if not after_pid and installing_elsewhere(paths) else 0
    # (2: a check, or another start that only looks whether it is free, has it for a moment)
    with _update_lock(paths, timeout=10 if after_pid else 2) as acquired:
        if not acquired:
            return 0
        try:
            if U.load_state(paths).get("looking"):   # left by a check that was cut short: this start is no check (installing_elsewhere)
                U.update_state(paths, lambda st: st.pop("looking", None))
            _recover(paths, root, lx, now)
            if not release_install(root, lx):
                return done
            conf = lx.load_conf(root)
            if conf.get("phoenix") and lx.discord_running(conf["phoenix"]):
                return done   # this start only hands a link to the running Discord
            s = _due(paths, now, restart_for)
        except U.StateUnreadable as e:   # Discord starts as it is, and the next start looks again
            _log(f"{e}; nothing is installed at this start")
            return done
        return (_apply(paths, root, lx, s, run, now, tell) if s else 0) or done


def _superseded(paths, version, *, recovering=False):
    """A manual install can overtake a download or a stale recovery record. Only a
    failed install of the target itself may roll that version back to app.prev."""
    current = installed_build(paths.home)
    have, target = U.parse_version(current), U.parse_version(version)
    if not have or not target or have < target or (recovering and have == target):
        return False

    def clear(st):
        for key in ("applying", "wanted", "wanted_for", "restart", "stage_sha256", "attempts",
                    "retry_after", "retry_for", "error"):
            st.pop(key, None)
        st.update(state="idle", current=current)
    U.update_state(paths, clear)
    _log(f"keeping installed Cinder {current} instead of the pending {version}")
    return True


def _due(paths, now, restart_for=None):
    """The staged.json of the release to install now, or None: update.json says "staged", the stage
    is of exactly the build it names, and the mode or the user's yes for that build lets it in.
    restart_for names exactly that build: the user pressed Restart for it, which is a yes and skips
    the wait after a failed install (as on Windows). It counts as a try all the same. A Restart for
    any other build, or one that names none, is treated as an ordinary start."""
    st = U.load_state(paths)
    if st.get("state") != "staged" or _superseded(paths, st.get("latest")):
        return None
    if not U.parse_version(installed_build(paths.home)):
        return None
    s = staged_latest(paths, st)
    if not s:
        # Clear Ready and expire both gates. The launcher can start a background check
        # without touching a newer request from Settings or doing network I/O on restart.
        st.update(state="failed", error="The downloaded files changed. Check for updates again.")
        st.pop("checked_at", None)
        st.pop("stage_sha256", None)
        U.save_state(paths, st)
        os.utime(paths.state, (0, 0))
        return None
    mode = mode_now(config(paths))
    if mode == "off" and not lets_in(mode, st):
        return None
    if restart_for and tuple(restart_for) == (s["version"], s["build"]):
        return s
    if not lets_in(mode, st) or U.held_off(st, st["latest"], now):
        return None
    return s


def _apply(paths, root, lx, s, run, now, tell):
    version, build = s["version"], s.get("build") or s["version"]
    conf = lx.load_conf(root)
    cur = installed_build(root)
    discord, old = discord_build(root, lx), (cur or "").split("+")[0]
    bundle = os.path.join(paths.stage(version), "bundle")
    app, prev = os.path.join(root, "app"), os.path.join(root, "app.prev")

    try:   # (the app is about as big as the bundle, and the scan writes a little)
        need_room(root, 2 * sum(os.path.getsize(os.path.join(d, f)) for d, _, files in os.walk(bundle) for f in files))
    except OSError as e:
        why = f"Cinder {version} waits: {e}"
        U.update_state(paths, lambda st: st.update(error=why))
        _log(why)
        return 0

    def begin(st):
        n = U.attempts(st, version) + 1
        st.pop("looking", None)   # (left by a check that was cut short)
        st.update(state="applying", attempts={"version": version, "count": n},
                  applying={"version": version, "build": build, "from": cur, "at": U.now_iso(now), "swapped": False})
        return n
    ran = _trusted(root, lx, conf)
    tries = U.update_state(paths, begin)
    if not tries:   # without the record nobody could put the old one back
        _log(f"could not record the install of Cinder {build}: nothing was changed; trying again at the next start")
        return 0
    _log(f"installing Cinder {build} (from {cur}), try {tries} of {APPLY_TRIES}")

    def failed(why):
        rolled_back(paths, version, discord, tries, why, now)
        tell(f"Cinder {version} was not installed", f"Something went wrong, so you still have Cinder {old}. "
             + ("Cinder tries again later." if tries < APPLY_TRIES else "Cinder waits for a newer version of itself or of Discord now.")
             + f" To see why, run {command(root, lx)} --status in a terminal.")
    keep.copy(os.path.join(root, "linux.json"), _backup(root))   # (on the disk before app is moved: _put_back trusts it)
    try:
        lx.take_apart(root, "app.prev")   # (a file of the user's in it is kept)
    except OSError as e:
        _log(f"Cinder {build} was not installed: {e.filename} is in the way ({e.strerror})")
        with contextlib.suppress(OSError):
            os.remove(_backup(root))
        failed(f"{e.filename} is in the way")
        return 0
    tell(f"Cinder is updating to {version}", "Discord opens when that is done. It usually takes a few seconds.")
    os.replace(app, prev)
    U.update_state(paths, lambda st: st["applying"].__setitem__("swapped", True))
    cmd = [sys.executable, os.path.join(bundle, "patcher", "linux.py"), "--install",
           "--runtime", os.path.join(bundle, "libcinder.so")]
    if "desktop_id" in conf:   # (without it --install keeps linux.json's: the default menu entry)
        cmd += ["--desktop-id", conf["desktop_id"]]
    if conf.get("phoenix"):
        cmd += ["--phoenix", conf["phoenix"]]
    if conf.get("launcher"):
        cmd += ["--bindir", os.path.dirname(conf["launcher"])]
    env = dict(os.environ, CINDER_DATA_DIR=root, CINDER_INSTALLER="1", PYTHONDONTWRITEBYTECODE="1", **{SELF_UPDATE_ENV: "1"})
    env.pop("LD_PRELOAD", None)
    try:
        rc = (run or _run)(cmd, env)
    except Exception as e:   # (OSError, a timeout)
        _log(f"the new release's install did not run: {e}")
        rc = -1
    if rc == 0 and installed_build(root) == build:
        try:
            keep.copy(os.path.join(paths.stage(version), "install.sh"), os.path.join(root, "install.sh"))
        except OSError as e:   # (the one that is there works with this release too)
            _log(f"could not save the new install.sh: {e}")

        def done(st):
            for k in ("applying", "stage_sha256", "attempts", "wanted", "wanted_for", "restart", "retry_after", "retry_for", "error"):
                st.pop(k, None)
            st.update(state="idle", current=installed_build(root) or build,
                      last={"version": version, "discord": discord, "result": "ok", "at": U.now_iso(now)})
            return True
        try:
            set_install_conf(root, version=build)   # the manifest's build, as install.sh records it (--check-update compares)
            recorded = U.update_state(paths, done)
        except OSError:
            recorded = None
        if not recorded:
            # The record still says "applying", so the next start puts the old one back and tries again: for that
            # its linux.json and the download stay.
            _log(f"could not record that Cinder {build} is installed: the next start puts Cinder {cur} back and tries again")
            return EXIT_RELAUNCH
        with contextlib.suppress(OSError):   # (only now: the old release may not work with the Discord it was paused for)
            _unpause(root, s)
        with contextlib.suppress(OSError):
            os.remove(_backup(root))
        _drop(lx, paths.stage(version))
        if ran:
            _on_trial(root, lx, version, build, cur)
        _log(f"Cinder {build} is installed (the previous one stays in {prev} until the next update)")
        tell(f"Cinder {version} is installed", STILL_OFF if _still_paused(root, conf.get("phoenix")) else
             s.get("notes") or "Discord starts with it now.")
        return EXIT_RELAUNCH
    if _superseded(paths, version, recovering=True):
        return 0
    _log(f"the install of Cinder {build} failed (exit {rc}): putting Cinder {cur} back")
    _put_back(root, lx)
    failed(f"its install exited with {rc}" if rc != -1 else "its install did not run to its end")
    return 0


def _run(cmd, env):
    """A start waits for this. When the time is up, or somebody ends this start (a terminal that is closed), everything it
    started goes too (its scan runs in a program of its own), so nothing writes to app/ when the next start puts it back."""
    def ended(num, _frame):
        sys.exit(128 + num)
    was = [s for s in (signal.SIGTERM, signal.SIGHUP) if signal.getsignal(s) == signal.SIG_DFL]
    for s in was:
        signal.signal(s, ended)
    p = None
    try:
        p = subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, start_new_session=True)
        return p.wait(INSTALL_TIMEOUT)
    except BaseException:
        if p:
            with contextlib.suppress(OSError):
                os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        raise
    finally:
        for s in was:
            signal.signal(s, signal.SIG_DFL)


def rolled_back(paths, version, discord, tries, why, now):
    """Record a failed install: tried again after RETRY_EVERY, given up after APPLY_TRIES."""
    def rec(st):
        st.pop("applying", None)
        if tries >= APPLY_TRIES:
            st.update(state="idle", error=f"Cinder {version} could not be installed {tries} times ({why}); "
                                          "waiting for a newer release or Discord build")
            st["last"] = {"version": version, "discord": discord, "result": "rolled-back", "why": why, "at": U.now_iso(now)}
            for k in ("wanted", "wanted_for", "restart", "attempts"):
                st.pop(k, None)
        else:   # (still staged only if the stage is of the build update.json names)
            ok = st.get("latest") == version and staged_latest(paths, st)
            st.update(state="staged" if ok else "available", error=f"the install failed ({why}); "
                      f"trying again in {RETRY_EVERY // 60} minutes")
            st["last"] = {"version": version, "discord": discord, "result": "retry", "why": why, "at": U.now_iso(now)}
            U.hold_off(st, version, now)
    U.update_state(paths, rec)


def finish_interrupted(root, lx, now=None):
    """An install cut short (killed, a power cut) while update.json said "applying" and nobody holds
    update.lock: the old release goes back, and the attempt counts as a failed one."""
    paths = U.Paths(root)
    with _update_lock(paths) as acquired:
        try:
            return acquired and _recover(paths, root, lx, now)
        except U.StateUnreadable:   # the next start tries again
            return False


def _recover(paths, root, lx, now):
    """Called under update.lock, before testing for app/VERSION, which may be in app.prev."""
    st = U.load_state(paths)
    a = st.get("applying")
    if st.get("state") not in U.UNFINISHED or not isinstance(a, dict):
        return False
    conf = lx.load_conf(root)
    if conf.get("source") or conf.get("dev") or not os.path.isfile(os.path.join(root, "install.sh")):
        return False
    app, prev = os.path.join(root, "app"), os.path.join(root, "app.prev")
    # The app that failed, when the power went after _put_back had moved it aside: nothing goes back to that one.
    lx.tidy_up(root, "app.failed")
    if _superseded(paths, a.get("version"), recovering=True):
        return True
    if a.get("crashed") and a.get("from"):   # (take_back, cut short)
        _previous_back(root, lx, a["from"])
        _taken_back(paths, a.get("version"), discord_build(root, lx), a["from"], a["crashed"], time.time() if now is None else now)
        return True
    if os.path.isdir(prev):
        cut = not os.path.isdir(app) or installed_build(root) != a.get("from")
    else:   # (_put_back, cut short: the app is back, and its linux.json, launcher and menu entries are not yet)
        cut = os.path.isfile(_backup(root)) and installed_build(root) == a.get("from")
    if cut:
        _log("an install of Cinder was cut short: putting the previous release back")
        _put_back(root, lx)
    with contextlib.suppress(OSError):
        os.remove(_backup(root))
    rolled_back(paths, a.get("version"), discord_build(root, lx), U.attempts(st, a.get("version")),
                "it was cut short", time.time() if now is None else now)
    return True
