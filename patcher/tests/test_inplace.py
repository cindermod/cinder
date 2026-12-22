"""patcher/inplace.py: patching a Discord build in its own folder and undoing it exactly
(docs/in-place.md). Made-up files and a made-up key, no network, never the installed Discord.

With CINDER_TEST_INPLACE_BUILD (a stock phoenix-<ver> folder from Discord's public package) and
CINDER_TEST_INPLACE_MAP (its signed map), the last test also does it on a copy of the real files."""
import base64
import contextlib
import hashlib
import json
import os
import shutil
import stat
import struct
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import ed25519  # noqa: E402
import inplace  # noqa: E402
import mapapply  # noqa: E402

SEED = hashlib.sha256(b"made-up test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
EXPECT = {"build": "2.0.101989", "platform": "win", "arch": "x64", "channel": "stable"}
EXE, DLL, CLIPS = "Discord.exe", "media.dll", "modules/clips-0/clips.exe"
CERT = b"CERTIFICATE!" * 20
STOCK = {EXE: hashlib.shake_256(b"exe").digest(5000) + CERT, DLL: hashlib.shake_256(b"dll").digest(3000),
         CLIPS: hashlib.shake_256(b"clips").digest(2000)}
ADD = {"vpcore.dll": b"cinder runtime", "vp-symbols.json": b"{}"}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def edit(rel, off, new):
    return {"file": rel, "patch": "p", "offset": hex(off), "old": STOCK[rel][off:off + len(new)].hex(), "new": new.hex()}


def edits():
    n = len(STOCK[EXE]) - len(CERT)
    return [
        {"file": EXE, "patch": "entry-loader", "kind": "strip_cert", "offset": hex(n), "size": len(CERT),
         "file_size": len(STOCK[EXE]), "blob_sha256": sha(CERT)},
        edit(EXE, 4000, b"\x90" * 9), edit(EXE, 16, b"\xb0\x01\xc3"), edit(EXE, 19, b"\x00"),
        {"file": EXE, "patch": "entry-loader", "kind": "append_section", "name": ".vpload", "rva": "0x9000",
         "offset": hex(n + 120), "raw_size": 0x200, "characteristics": "0x60000060", "body": "4883ec28c3"},
        edit(DLL, 0, b"\xaa"), edit(DLL, 2999, b"\xbb"), edit(CLIPS, 100, b"\xcc\xcc"),
    ]


def patched(rel, eds=None):
    return mapapply.apply_file(STOCK[rel], [e for e in eds or edits() if e["file"] == rel])


def sign(m):
    m = {**m, "signature": None}
    return {**m, "signature": "ed25519:" + base64.b64encode(ed25519.sign(SEED, mapapply.signing_bytes(m))).decode()}


def make_map(eds=None, **over):
    eds = eds or edits()
    return sign({"format": 1, "status": "verified-static", "discord": dict(EXPECT), "cinder_min": "0.36.0",
                 "files": {r: {"stock_sha256": sha(STOCK[r]), "patched_sha256": sha(patched(r, eds))} for r in STOCK},
                 "edits": eds, "symbols": {}, "fields": {}, "missing": [], "checks": {}, **over})


def read(path):
    with open(path, "rb") as f:
        return f.read()


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def tree(folder):
    """{relative path: bytes} of everything in folder, leftovers included."""
    out = {}
    for root, _, names in os.walk(folder):
        for n in names:
            p = os.path.join(root, n)
            out[os.path.relpath(p, folder).replace(os.sep, "/")] = read(p)
    return out


MAP = make_map()        # signing in pure Python takes a while: once
STOCK_TREE = {**STOCK, "app.ico": b"icon"}
HASHES = {rel: sha(b) for rel, b in STOCK_TREE.items()}      # as Discord's installer.db has them
PATCHED_TREE = {**{r: patched(r) for r in STOCK}, "app.ico": b"icon", **ADD}


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(inplace.os, "fsync", lambda fd: None)      # made-up files: no need to wait for the disk
    os.mkdir(tmp_path / "temp")                                    # lock files: not in the real temp folder
    monkeypatch.setattr(inplace.tempfile, "gettempdir", lambda: str(tmp_path / "temp"))
    folder = str(tmp_path / "phoenix-2.0.101989")
    for rel, data in STOCK_TREE.items():
        write(os.path.join(folder, *rel.split("/")), data)
    return folder


def patch(folder, m=None, **kw):
    return inplace.patch(folder, m or MAP, EXPECT, add=kw.pop("add", ADD), pubkey=PUB, **kw)


def without_record(t):
    return {k: v for k, v in t.items() if k != inplace.RECORD_NAME}


def test_patch_then_restore_gives_the_same_files(app):
    assert inplace.check(app)["state"] == "no record"
    assert patch(app) == {r: "patched" for r in STOCK}
    assert without_record(tree(app)) == PATCHED_TREE
    assert inplace.check(app) == {"state": "patched", "files": {r: "patched" for r in STOCK}}
    assert patch(app) == {r: "already patched" for r in STOCK}
    assert inplace.restore(app, HASHES) == {**{r: "restored" for r in STOCK}, "app.ico": "already stock"}
    assert tree(app) == STOCK_TREE
    assert inplace.check(app)["state"] == "no record"


@pytest.mark.parametrize("chunk", [1, 7, 512, 1 << 20])
def test_same_result_as_the_reference_patcher(app, monkeypatch, chunk):
    """Edits on a chunk border too: mapapply.apply_file is the reference (docs/patch-maps.md)."""
    m = make_map()
    for rel in STOCK:
        change = inplace._forward(rel, [e for e in m["edits"] if e["file"] == rel], len(STOCK[rel]))
        monkeypatch.setattr(inplace, "CHUNK", chunk)
        got = inplace._transform(os.path.join(app, rel), *change)
        monkeypatch.undo()
        assert got == (sha(STOCK[rel]), sha(patched(rel)))


def test_the_record_holds_no_copy_of_the_files(app):
    patch(app)
    rec = json.loads(read(os.path.join(app, inplace.RECORD_NAME)))
    assert base64.b64decode(rec["files"][EXE]["stock_tail"]) == CERT
    assert rec["files"][DLL]["stock_tail"] == ""
    assert sum(len(e["stock"]) // 2 for r in rec["files"].values() for e in r["edits"]) == 17


class PowerCut(BaseException):
    """Nothing in the code under test may catch this: the process is gone."""


def stop_after(monkeypatch, n):
    """The process ends at the n-th change on disk (a rename or a delete)."""
    left = [n]

    def gate(real):
        def run(*a, **kw):
            if left[0] == 0:
                raise PowerCut
            left[0] -= 1
            return real(*a, **kw)
        return run
    for fn in ("replace", "remove", "rename", "link"):
        monkeypatch.setattr(inplace.os, fn, gate(getattr(os, fn)))
    return left


def startable(folder):
    """Every Discord file is all stock or all patched, and a patched exe has its record and Cinder."""
    t = tree(folder)
    for rel in STOCK:
        assert t[rel] in (STOCK[rel], patched(rel)), f"{rel} is half written"
    if t[EXE] != STOCK[EXE]:
        assert all(t[n] == b for n, b in ADD.items()) and t[DLL] != STOCK[DLL] and t[CLIPS] != STOCK[CLIPS]
    if any(t[r] != STOCK[r] for r in STOCK):
        assert inplace.load_record(folder)


@pytest.mark.parametrize("then", ["patch", "restore"])
@pytest.mark.parametrize("what", ["patch", "restore"])
def test_cut_short_at_every_step(app, monkeypatch, what, then):
    pristine = app + "-pristine"
    shutil.copytree(app, pristine)
    for n in range(60):
        shutil.rmtree(app)
        shutil.copytree(pristine, app)
        if what == "restore":
            patch(app)
        with monkeypatch.context() as mp:
            left = stop_after(mp, n)
            try:
                patch(app) if what == "patch" else inplace.restore(app, HASHES)
                finished = True
            except PowerCut:
                finished = False
            assert finished or left[0] == 0
        startable(app)
        if then == "patch":
            patch(app)
            assert without_record(tree(app)) == PATCHED_TREE
        elif inplace.load_record(app):
            inplace.restore(app, HASHES)
        if then == "restore":
            inplace.clean(app)      # stopped before there was a record: only unfinished files are left
            assert tree(app) == STOCK_TREE
        if finished:
            break
    assert finished and n >= len(STOCK) + len(ADD) + 1


def test_a_rename_that_fails_puts_the_stock_files_back(app, monkeypatch):
    real = os.replace

    def replace(a, b):
        if os.path.basename(b) == EXE and read(a) == patched(EXE):
            raise PermissionError(13, "in use")
        return real(a, b)
    monkeypatch.setattr(inplace.os, "replace", replace)
    with pytest.raises(inplace.InPlaceError, match="in use"):
        patch(app)
    assert tree(app) == STOCK_TREE


def test_a_full_disk_changes_nothing(app, monkeypatch):
    monkeypatch.setattr(inplace.shutil, "disk_usage", lambda p: shutil._ntuple_diskusage(10, 10, 1000))
    with pytest.raises(inplace.InPlaceError, match="disk space"):
        patch(app)
    assert tree(app) == STOCK_TREE


def test_wrong_record_is_caught_before_any_change(app, monkeypatch):
    real = inplace._entry

    def bad(*a):
        e = real(*a)
        e["edits"][0]["stock"] = "ff" * (len(e["edits"][0]["stock"]) // 2)
        return e
    monkeypatch.setattr(inplace, "_entry", bad)
    with pytest.raises(inplace.InPlaceError, match="doesn't give back"):
        patch(app)
    assert tree(app) == STOCK_TREE


@pytest.mark.parametrize("case", ["unsigned", "wrong channel", "channel unknown", "experimental", "overlap", "past the end"])
def test_refused_maps_change_nothing(app, case):
    m, expect = make_map(), dict(EXPECT)
    if case == "unsigned":
        m["signature"] = None
    elif case == "wrong channel":
        expect["channel"] = "ptb"
    elif case == "channel unknown":
        expect["channel"] = None
    elif case == "experimental":
        m = make_map(status="experimental")
    elif case == "overlap":
        first = edit(DLL, 0, b"\x01\x02")
        m = make_map([first, {**edit(DLL, 1, b"\x03"), "old": "02"}, *[e for e in edits() if e["file"] != DLL]])
    else:
        m["edits"][-1] = {**m["edits"][-1], "offset": hex(1999)}
        m = sign(m)
    with pytest.raises(inplace.InPlaceError):
        inplace.patch(app, m, expect, add=ADD, pubkey=PUB)
    assert tree(app) == STOCK_TREE


def test_a_map_with_wrong_old_bytes_changes_nothing(app):
    m = make_map()
    m["edits"][1] = {**m["edits"][1], "old": "00" * 9}
    with pytest.raises(inplace.InPlaceError, match="unexpected bytes"):
        patch(app, sign(m))
    assert tree(app) == STOCK_TREE


def test_unknown_files_are_left_alone(app):
    path = os.path.join(app, DLL)
    write(path, b"another build")
    with pytest.raises(inplace.NeedsReinstall, match=DLL):
        patch(app)
    write(path, STOCK[DLL])
    patch(app)
    write(path, b"damaged")
    before = tree(app)
    assert inplace.check(app)["state"] == "broken"
    with pytest.raises(inplace.NeedsReinstall, match=DLL):
        patch(app)
    assert tree(app) == before
    os.remove(path)
    assert inplace.check(app)["files"][DLL] == "missing"
    write(path, b"damaged")
    # the damaged file stays as it is, everything else is stock and Cinder is gone
    for _ in range(2):
        with pytest.raises(inplace.NeedsReinstall, match=DLL):
            inplace.restore(app, HASHES)
        assert without_record(tree(app)) == {**STOCK_TREE, DLL: b"damaged"}
    write(path, STOCK[DLL])             # Discord repaired it
    assert inplace.check(app)["state"] == "stock"
    patch(app)
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


def test_patched_without_its_record(app):
    patch(app)
    os.remove(os.path.join(app, inplace.RECORD_NAME))
    with pytest.raises(inplace.NeedsReinstall, match="is missing"):
        patch(app)


def test_discords_own_repair_is_an_unpatched_install(app):
    """Discord's updater puts stock files back beside Cinder's: not an error, and patch() works."""
    patch(app)
    for rel in STOCK:
        write(os.path.join(app, *rel.split("/")), STOCK[rel])
    assert inplace.check(app)["state"] == "stock"
    assert patch(app) == {r: "patched" for r in STOCK}
    write(os.path.join(app, EXE), STOCK[EXE])
    assert inplace.check(app)["state"] == "mixed"
    assert inplace.restore(app, HASHES)[EXE] == "already stock"
    assert tree(app) == STOCK_TREE


def test_another_map_needs_a_restore_first(app):
    patch(app)
    other = make_map([*edits()[:-1], edit(CLIPS, 200, b"\xdd")])
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="restore it first"):
        patch(app, other)
    assert tree(app) == before
    inplace.restore(app, HASHES)
    patch(app, other)
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


NEWER = {"vpcore.dll": b"newer runtime", "vp-symbols.json": b"{2}"}


@pytest.mark.parametrize("stuck", sorted(NEWER))
def test_a_newer_runtime_goes_in_alone(app, monkeypatch, stuck):
    patch(app)
    before, real = tree(app), os.replace

    def replace(a, b):
        if b.endswith(stuck):
            raise PermissionError(13, "in use")
        return real(a, b)
    # one of the two can't be written: both stay the old ones, and Discord stays patched
    with monkeypatch.context() as mp:
        mp.setattr(inplace.os, "replace", replace)
        with pytest.raises(inplace.InPlaceError, match="in use"):
            patch(app, add=NEWER)
    assert without_record(tree(app)) == without_record(before)
    patch(app, add=NEWER)
    assert without_record(tree(app)) == {**PATCHED_TREE, **NEWER}
    assert inplace.check(app)["state"] == "patched"
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


def test_a_runtime_update_cut_short_is_seen_and_finished(app, monkeypatch):
    patch(app)
    done = 0
    for n in range(3):      # the record, then each of the two files
        with monkeypatch.context() as mp:
            stop_after(mp, n)
            with pytest.raises(PowerCut):
                patch(app, add=NEWER)
        done += inplace.check(app)["state"] == "mixed"
        patch(app, add=NEWER)
        assert without_record(tree(app)) == {**PATCHED_TREE, **NEWER}
        patch(app)
        assert without_record(tree(app)) == PATCHED_TREE
    assert done == 2
    with monkeypatch.context() as mp:
        stop_after(mp, 2)
        with pytest.raises(PowerCut):
            patch(app, add=NEWER)
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


def test_another_programs_file_under_cinders_name_is_kept(app):
    patch(app)
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    with pytest.raises(inplace.InPlaceError, match="isn't Cinder's"):
        patch(app)
    assert inplace.restore(app, HASHES)["vpcore.dll"] == "kept: not Cinder's"
    assert tree(app) == {**STOCK_TREE, "vpcore.dll": b"someone else's"}


@pytest.mark.parametrize("record", [b"garbage", b'{"format": 2, "files": {}}', b""])
def test_an_unusable_record_beside_stock_files_does_not_block(app, record):
    """As long as nothing under Cinder's names is in doubt: here its files are the ones it would add."""
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    write(path, record)
    with pytest.raises(inplace.NeedsReinstall):
        patch(app)
    for rel in STOCK:
        write(os.path.join(app, *rel.split("/")), STOCK[rel])       # Discord repaired it
    write(path, record)
    patch(app)
    inplace.restore(app, HASHES)
    assert without_damaged(tree(app)) == STOCK_TREE


def test_discord_replaces_the_folder_midway(app, monkeypatch):
    """The updater puts a fresh stock folder there after the record was written: nothing of Cinder's
    is left in it, and the next run works."""
    real, swapped = inplace._Run.put, []

    def put(run, path, replace=True):
        if path.endswith("vpcore.dll") and not swapped:
            os.rename(run.new(path), app + "-kept")
            shutil.rmtree(app)
            for rel, stock in STOCK_TREE.items():
                write(os.path.join(app, *rel.split("/")), stock)
            os.rename(app + "-kept", run.new(path))
            swapped.append(1)
        return real(run, path, replace)
    with monkeypatch.context() as mp:
        mp.setattr(inplace._Run, "put", put)
        with pytest.raises(inplace.InPlaceError):
            patch(app)
    assert swapped and tree(app) == STOCK_TREE
    patch(app)
    assert without_record(tree(app)) == PATCHED_TREE


def test_one_run_at_a_time(app, monkeypatch):
    real, seen = inplace._Run.prepare, []

    def prepare(*a):
        with pytest.raises(inplace.InPlaceError, match="already changing"):
            inplace.restore(app, HASHES)
        with pytest.raises(inplace.InPlaceError, match="already changing"):
            patch(app)
        seen.append(1)
        return real(*a)
    with monkeypatch.context() as mp:
        mp.setattr(inplace._Run, "prepare", prepare)
        patch(app)
    assert seen
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


def test_a_disk_that_fills_up_changes_nothing(app, monkeypatch):
    room = [6]         # each new file twice: noted in the lock file, then written

    def fsync(fd):
        room[0] -= 1
        if room[0] < 0:
            raise OSError(28, "No space left on device")
    monkeypatch.setattr(inplace.os, "fsync", fsync)
    with pytest.raises(inplace.InPlaceError, match="No space left"):
        patch(app)
    assert tree(app) == STOCK_TREE


def test_a_restore_that_stops_halfway_says_so(app, monkeypatch):
    patch(app)
    real = os.replace

    def replace(a, b):
        if os.path.basename(b) == DLL:
            raise PermissionError(13, "in use")
        return real(a, b)
    with monkeypatch.context() as mp:
        mp.setattr(inplace.os, "replace", replace)
        with pytest.raises(inplace.InPlaceError, match="partly restored: run it again"):
            inplace.restore(app, HASHES)
    assert read(os.path.join(app, EXE)) == STOCK[EXE]
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE


def test_never_overwrites_a_file_that_is_not_cinders(app):
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    with pytest.raises(inplace.InPlaceError, match="isn't Cinder's"):
        patch(app)
    for name in (EXE.lower(), "../x.dll", "modules/x.dll", inplace.RECORD_NAME):
        with pytest.raises(inplace.InPlaceError):
            patch(app, add={name: b"x"})
    assert tree(app) == {**STOCK_TREE, "vpcore.dll": b"someone else's"}


@pytest.mark.parametrize("change", [
    lambda r: r.update(format=2),
    lambda r: r["added"].update({"../../outside.txt": ["00"]}),
    lambda r: r["added"].update({EXE: ["00"]}),
    lambda r: r.update(added=["vpcore.dll"]),
    lambda r: r["files"].update({"../outside.exe": r["files"][EXE]}),
    lambda r: r["files"][EXE].update(cut=-1),
    lambda r: r["files"][EXE]["edits"][0].update(offset=10 ** 9),
    lambda r: r["files"][EXE].pop("stock_tail"),
    lambda r: r.update(files=[]),
])
def test_damaged_records_are_refused(app, change):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    rec = json.loads(read(path))
    change(rec)
    write(path, json.dumps(rec).encode())
    before = tree(app)
    with pytest.raises(inplace.InPlaceError):
        inplace.restore(app, HASHES)
    assert tree(app) == before


def test_restore_checks_discords_own_stock_checksums(app):
    patch(app)
    before = tree(app)
    with pytest.raises(inplace.NeedsReinstall, match="checksum"):
        inplace.restore(app, {**HASHES, EXE: "0" * 64})
    assert tree(app) == before


@pytest.fixture
def running(app):
    """app with Cinder's patch and a program running as its Discord.exe (Windows locks it)."""
    if sys.platform != "win32":
        pytest.skip("Windows locks a running exe")
    ping = read(os.path.join(os.environ["SystemRoot"], "System32", "ping.exe"))
    patch(app)
    rec_path = os.path.join(app, inplace.RECORD_NAME)
    rec = json.loads(read(rec_path))
    write(os.path.join(app, EXE), ping)
    rec["files"][EXE] = {"stock_sha256": sha(STOCK[EXE]), "patched_sha256": sha(ping), "cut": len(ping), "stock_tail": "", "edits": []}
    write(rec_path, json.dumps(rec).encode())
    m = make_map()
    m["files"][EXE]["patched_sha256"] = sha(ping)
    p = subprocess.Popen([os.path.join(app, EXE), "-n", "60", "127.0.0.1"], stdout=subprocess.DEVNULL)
    yield app, sign(m)
    p.kill()
    p.wait()


def test_a_running_discord_is_left_alone(running):
    app, m = running
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="close Discord first"):
        inplace.restore(app, HASHES)
    with pytest.raises(inplace.InPlaceError, match="close Discord first"):
        patch(app, m, add=NEWER)
    assert patch(app, m) == {r: "already patched" for r in STOCK}       # nothing to do: no complaint
    assert tree(app) == before
    # Discord repaired only a side file: still nothing under a running Discord
    write(os.path.join(app, *CLIPS.split("/")), STOCK[CLIPS])
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="close Discord first"):
        patch(app, m)
    assert tree(app) == before


def test_discord_started_while_the_files_were_prepared(app, monkeypatch):
    real, calls = inplace._need_unlocked, []

    def need(paths):
        calls.append(1)
        if len(calls) == 2:
            raise inplace.InPlaceError("close Discord first")
        return real(paths)
    monkeypatch.setattr(inplace, "_need_unlocked", need)
    with pytest.raises(inplace.InPlaceError, match="close Discord first"):
        patch(app)
    assert tree(app) == STOCK_TREE


# --- when Cinder isn't sure a file is its own, it leaves it alone and says so

@pytest.mark.parametrize("record", [b"garbage", b""])
def test_a_damaged_record_proves_no_ownership(app, record):
    """All Discord files are stock, the record is unreadable, and a file sits under one of Cinder's names."""
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    write(os.path.join(app, inplace.RECORD_NAME), record)
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="vpcore.dll.*can't tell"):
        patch(app)
    assert tree(app) == before
    os.remove(os.path.join(app, "vpcore.dll"))
    patch(app)                                              # nothing unknown in the way any more
    kept = [n for n in os.listdir(app) if n.startswith(inplace.RECORD_NAME + ".damaged")]
    assert len(kept) == 1 and read(os.path.join(app, kept[0])) == record
    inplace.restore(app, HASHES)
    assert without_damaged(tree(app)) == STOCK_TREE


def without_damaged(t):
    return {k: v for k, v in t.items() if ".damaged" not in k}


def test_a_failure_after_a_damaged_record_puts_that_record_back(app, monkeypatch):
    write(os.path.join(app, inplace.RECORD_NAME), b"garbage")
    before = tree(app)
    with monkeypatch.context() as mp:
        fail_rename(mp, EXE)
        with pytest.raises(inplace.InPlaceError, match="in use"):
            patch(app)
    assert tree(app) == before


def fail_rename(mp, name):
    """The rename that puts a new `name` in place fails."""
    for fn in ("replace", "rename", "link"):
        real = getattr(os, fn, None)
        if real is None:
            continue

        def run(a, b, *r, real=real, **kw):
            if os.path.basename(b) == name:
                raise PermissionError(13, "in use")
            return real(a, b, *r, **kw)
        mp.setattr(inplace.os, fn, run)


@pytest.mark.parametrize("stuck", sorted(ADD))
def test_a_failed_runtime_update_keeps_the_record_that_fits(app, monkeypatch, stuck):
    patch(app)
    before, state = tree(app), inplace.check(app)
    with monkeypatch.context() as mp:
        fail_rename(mp, stuck)
        with pytest.raises(inplace.InPlaceError, match="in use"):
            patch(app, add={"vpcore.dll": b"newer runtime", "vp-symbols.json": b"{2}"})
    assert tree(app) == before                              # the record too
    assert inplace.check(app) == state and state["state"] == "patched"


def test_a_record_too_big_to_read_back_is_never_written(app, monkeypatch):
    monkeypatch.setattr(inplace, "MAX_RECORD_BYTES", 400)
    with pytest.raises(inplace.InPlaceError, match="record"):
        patch(app)
    assert tree(app) == STOCK_TREE


@pytest.mark.parametrize("shas", [{"0" * 64: 1}, [], ["00"], ["g" * 64], "0" * 64, None, [None]])
def test_a_record_with_odd_digests_is_refused(app, shas):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    rec = json.loads(read(path))
    rec["added"]["vpcore.dll"] = shas
    write(path, json.dumps(rec).encode())
    before = tree(app)
    for use in (inplace.check, lambda d: inplace.restore(d, HASHES), patch):
        with pytest.raises(inplace.NeedsReinstall):
            use(app)
    assert tree(app) == before


STRANGERS = {"Discord.exe.cinder-new": b"not Cinder's", "vpcore.dll.cinder-new": b"mine", "modules/notes.cinder-new": b"notes",
             inplace.RECORD_NAME + ".cinder-new": b"other"}


def test_staging_never_touches_files_it_did_not_make(app, monkeypatch):
    for rel, data in STRANGERS.items():
        write(os.path.join(app, *rel.split("/")), data)
    patch(app)
    assert without_record(tree(app)) == {**PATCHED_TREE, **STRANGERS}
    inplace.restore(app, HASHES)
    assert tree(app) == {**STOCK_TREE, **STRANGERS}
    with monkeypatch.context() as mp:
        fail_rename(mp, EXE)
        with pytest.raises(inplace.InPlaceError):
            patch(app)
    inplace.clean(app)
    assert tree(app) == {**STOCK_TREE, **STRANGERS}


@pytest.mark.parametrize("kind", ["symlink", "link"])
def test_staging_does_not_write_through_a_link(app, tmp_path, kind):
    outside = str(tmp_path / "outside.txt")
    write(outside, b"outside")
    names = [n + ".cinder-new" for n in (EXE, "vpcore.dll", inplace.RECORD_NAME)]
    try:
        for n in names:
            getattr(os, kind)(outside, os.path.join(app, n))
    except OSError:
        pytest.skip("no right to make links here")
    patch(app)
    inplace.restore(app, HASHES)
    inplace.clean(app)
    assert read(outside) == b"outside"
    assert all(os.path.samefile(os.path.join(app, n), outside) for n in names)


def test_leftovers_of_a_cut_run_are_removed_and_nothing_else(app, monkeypatch):
    """The lock file names them. A tampered or torn note removes nothing."""
    for rel, data in STRANGERS.items():
        write(os.path.join(app, *rel.split("/")), data)
    with monkeypatch.context() as mp:
        stop_after(mp, 0)
        with pytest.raises(PowerCut):
            patch(app)
    left = {n for n in tree(app) if n.endswith(".cinder-new")} - set(STRANGERS)
    assert len(left) == len(STOCK) + len(ADD) + 1      # all of them and the record, none in place yet
    with inplace._Run(app + "-other"):                 # another folder's run has nothing to do with it
        pass
    assert left <= set(tree(app))
    inplace.clean(app)
    assert tree(app) == {**STOCK_TREE, **STRANGERS}
    token = "0" * 32
    here, lock = os.path.realpath(app), lock_path(app)
    files = [os.path.join(app, EXE + f".{t}.cinder-new") for t in ("mine", token)]
    for path in files:
        write(path, b"x")
    mine, other = ([os.stat(p).st_dev, os.stat(p).st_ino] for p in files)

    def note(**kw):
        return json.dumps({"cinder-inplace": 1, "folder": here, "token": token, "file": EXE, "id": other, **kw}).encode()
    for bad in (note(token="mine", id=mine), note(folder=here + "-other"), note(file="../outside"), note(id=mine), note(id=None),
                note(file=[EXE]), note()[:-9], b'{"cinder-inplace": 1, "file": "Discord.exe"}'):
        write(lock, bad + b"\n")
        inplace.clean(app)
        assert all(read(path) == b"x" for path in files), bad
    write(lock, note(id=mine) + b"\n" + note() + b"\n" + note()[:40])       # the middle one fits in every way
    inplace.clean(app)
    assert os.path.exists(files[0]) and not os.path.exists(files[1])


def lock_path(app):
    key = hashlib.sha256(os.path.normcase(os.path.realpath(app)).encode()).hexdigest()[:24]
    return os.path.join(inplace.tempfile.gettempdir(), f"cinder-inplace-{key}.lock")


def test_a_new_file_never_reuses_an_existing_one(app, tmp_path, monkeypatch):
    """Even if a run's random name were taken already."""
    outside = str(tmp_path / "outside.txt")
    write(outside, b"outside")
    taken = os.path.join(app, EXE + "." + "a" * 32 + ".cinder-new")
    os.link(outside, taken)
    for again in range(4):          # a refusal must not make it look like ours the next time
        with monkeypatch.context() as mp:
            mp.setattr(inplace.secrets, "token_hex", lambda n: "a" * (2 * n))
            with pytest.raises(inplace.InPlaceError):
                patch(app)
        for use in (lambda: inplace.clean(app), lambda: inplace.clean(app), lambda: inplace.unload(app)):
            use()
            assert read(outside) == b"outside" and os.path.samefile(taken, outside), again
        assert {k: v for k, v in tree(app).items() if "cinder-new" not in k} == STOCK_TREE
    patch(app)
    inplace.restore(app, HASHES)
    assert read(outside) == b"outside" and os.path.samefile(taken, outside)


def test_a_file_that_took_the_place_of_a_leftover_stays(app, monkeypatch):
    """A cut run wrote its files down; before the next one, someone puts another file at that name."""
    with monkeypatch.context() as mp:
        stop_after(mp, 0)
        with pytest.raises(PowerCut):
            patch(app)
    left = [n for n in tree(app) if n.endswith(".cinder-new")]
    mine = os.path.join(app, *left[0].split("/"))
    os.rename(mine, mine + ".was")                          # keeps the old file's identity in use
    write(mine, b"not Cinder's")
    for _ in range(3):
        inplace.clean(app)
        assert read(mine) == b"not Cinder's"
    assert not [n for n in tree(app) if n.endswith(".cinder-new") and n != left[0]]


@pytest.mark.parametrize("content", [b"someone's notes", b"{}", b'{"folder": "x"}'])
def test_a_file_under_the_lock_files_name_is_never_written_to(app, tmp_path, monkeypatch, content):
    monkeypatch.setattr(inplace.tempfile, "gettempdir", lambda: str(tmp_path / "t"))
    os.mkdir(tmp_path / "t")
    inplace.clean(app)
    lock = lock_path(app)
    write(lock, content)
    for _ in range(3):
        for use in (lambda: patch(app), lambda: inplace.clean(app)):
            with pytest.raises(inplace.InPlaceError, match="lock file"):
                use()
        assert read(lock) == content and tree(app) == STOCK_TREE
    for torn in (b"", b"\0" * 300, inplace.LOCK_HEAD[:5], b"\n" + inplace.LOCK_HEAD + b'1, "fold',      # after a power cut
                 inplace.LOCK_HEAD + b'2, "other": true}'):                             # or from a later Cinder
        write(lock, torn)
        inplace.clean(app)


REFUSALS = ["stranger", "stranger, damaged record", "changed dll", "wrong bytes in record", "no checksum"]


@pytest.mark.parametrize("why", REFUSALS)
def test_a_refusal_stays_a_refusal(app, why):
    """However often it is tried, by whatever way in, the file in doubt stays as it is."""
    patch(app)
    doubt = "vpcore.dll" if why.startswith("stranger") else DLL
    if doubt == "vpcore.dll":
        if why.endswith("record"):
            for rel in STOCK:
                write(os.path.join(app, *rel.split("/")), STOCK[rel])
            write(os.path.join(app, inplace.RECORD_NAME), b"garbage")
        write(os.path.join(app, doubt), b"in doubt")
    elif why == "changed dll":
        write(os.path.join(app, doubt), b"in doubt")
    elif why == "wrong bytes in record":
        change_record(app, lambda r: r["files"][DLL]["edits"][0].update(stock="00"))
    known = {**HASHES, DLL: "0" * 64} if why == "no checksum" else HASHES
    was = read(os.path.join(app, doubt))
    ways = [lambda: inplace.restore(app, known), lambda: patch(app), lambda: inplace.clean(app), lambda: inplace.unload(app),
            lambda: patch(app, add={"vpcore.dll": b"newer", "vp-symbols.json": b"{3}"})]
    for n in range(3):
        for use in ways[n:] + ways[:n]:
            try:
                use()
            except inplace.InPlaceError:
                pass
            if why == "no checksum" and inplace.check(app)["state"] == "patched":
                continue        # patched and whole: a newer runtime may go in
            assert read(os.path.join(app, doubt)) == was, (n, why)


def test_a_strange_lock_file_is_not_used(app, tmp_path, monkeypatch):
    monkeypatch.setattr(inplace.tempfile, "gettempdir", lambda: str(tmp_path / "t"))
    os.mkdir(tmp_path / "t")
    inplace.clean(app)
    lock = os.path.join(str(tmp_path / "t"), os.listdir(tmp_path / "t")[0])
    os.remove(lock)
    write(str(tmp_path / "mine.txt"), b"mine")
    os.link(str(tmp_path / "mine.txt"), lock)
    with pytest.raises(inplace.InPlaceError, match="lock file"):
        patch(app)
    assert read(str(tmp_path / "mine.txt")) == b"mine" and tree(app) == STOCK_TREE


# --- "stock" is only ever said after comparing with Discord's own checksums

def change_record(app, change):
    path = os.path.join(app, inplace.RECORD_NAME)
    rec = json.loads(read(path))
    change(rec)
    write(path, json.dumps(rec).encode())


def test_restore_needs_discords_checksums(app):
    patch(app)
    before = tree(app)
    for known in ({}, None, {EXE: HASHES[EXE]}):            # none, or not for every recorded file
        with pytest.raises(inplace.NeedsReinstall, match="checksum"):
            inplace.restore(app, known)
        assert tree(app) == before


def test_an_edited_record_cannot_change_or_delete_other_files(app):
    """A record that says app.ico is a patched file, or that Cinder added it."""
    patch(app)
    evil = {"stock_sha256": sha(b"evil"), "patched_sha256": sha(b"icon"), "cut": 0, "stock_tail": base64.b64encode(b"evil").decode(),
            "edits": []}
    good = read(os.path.join(app, inplace.RECORD_NAME))
    for change in (lambda r: r["files"].update({"app.ico": evil}), lambda r: r["added"].update({"app.ico": [sha(b"icon")]}),
                   lambda r: r["files"][DLL].update(stock_sha256=sha(b"evil"), cut=0, edits=[], stock_tail=base64.b64encode(b"evil").decode())):
        write(os.path.join(app, inplace.RECORD_NAME), good)
        change_record(app, change)
        before = tree(app)
        with pytest.raises(inplace.NeedsReinstall):
            inplace.restore(app, HASHES)
        assert tree(app) == before


@pytest.mark.parametrize("rel", [EXE, DLL])
@pytest.mark.parametrize("how", ["wrong bytes", "wrong place"])
def test_a_readable_record_that_gives_wrong_bytes(app, rel, how):
    """That file needs a reinstall. The others go back, and nothing of Cinder is loaded any more."""
    patch(app)
    change_record(app, lambda r: r["files"][rel]["edits"][0].update({"stock": "00" * (len(r["files"][rel]["edits"][0]["stock"]) // 2)}
                                                                    if how == "wrong bytes" else {"patched": "00" * (len(r["files"][rel]["edits"][0]["patched"]) // 2)}))
    with pytest.raises(inplace.NeedsReinstall, match=rel):
        inplace.restore(app, HASHES)
    t = tree(app)
    assert t[rel] == patched(rel) and all(t[r] == STOCK[r] for r in STOCK if r != rel)
    assert not any(n in t for n in ADD)


@pytest.mark.parametrize("left_out", [EXE, DLL, CLIPS])
def test_success_only_after_comparing_every_file(app, left_out):
    """A record that no longer names a patched file: the others go back, but that isn't success, and
    the record stays."""
    patch(app)
    change_record(app, lambda r: r["files"].pop(left_out))
    for _ in range(2):
        with pytest.raises(inplace.NeedsReinstall, match=left_out):
            inplace.restore(app, HASHES)
        t = tree(app)
        assert t[left_out] == patched(left_out) and inplace.RECORD_NAME in t
        assert all(t[r] == STOCK[r] for r in STOCK if r != left_out) and not any(n in t for n in ADD)
    write(os.path.join(app, "app.ico"), b"changed")         # a file no record or map names counts too
    write(os.path.join(app, *left_out.split("/")), STOCK[left_out])
    with pytest.raises(inplace.NeedsReinstall, match="app.ico"):
        inplace.restore(app, HASHES)


def test_restore_without_a_record(app):
    """Nothing to undo when Discord is stock by its own checksums; else it says so."""
    assert inplace.restore(app, HASHES) == {rel: "already stock" for rel in HASHES}
    patch(app)
    os.remove(os.path.join(app, inplace.RECORD_NAME))
    before = tree(app)
    with pytest.raises(inplace.NeedsReinstall, match="is missing"):
        inplace.restore(app, HASHES)
    with pytest.raises(inplace.NeedsReinstall, match="checksum"):
        inplace.restore(app, {})
    assert tree(app) == before


@pytest.mark.parametrize("record", ["missing", "unreadable"])
@pytest.mark.parametrize("exe", ["there", "gone", "changed"])
def test_the_message_says_what_is_wrong_and_what_to_do(app, record, exe):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    os.remove(path) if record == "missing" else write(path, b"garbage")
    if exe == "gone":
        os.remove(os.path.join(app, EXE))
    elif exe == "changed":
        write(os.path.join(app, EXE), b"something else")
    ways = {"patch": lambda: patch(app), "restore": lambda: inplace.restore(app, HASHES), "unload": lambda: inplace.unload(app)}
    for name, use in ways.items():
        with pytest.raises(inplace.InPlaceError) as e:
            use()
        text = str(e.value)
        if name != "unload":
            assert isinstance(e.value, inplace.NeedsReinstall)
        # patch() has the map's checksums of the patched Discord.exe; the others can't know that much
        unsure = "can't tell whether Discord still starts"
        assert {"there": "should still start" if name == "patch" else unsure, "gone": "Discord can't start", "changed": unsure}[exe] in text, (name, text)
        assert "reinstall Discord" in text, (name, text)
        assert ("missing" if record == "missing" else "can't be read") in text or (name == "patch" and exe != "there"), (name, text)
        assert "Error" not in text and "{" not in text and "None" not in text, (name, text)      # for people


def test_the_signed_map_in_the_record_is_enough_to_restore_offline(app):
    """Its checksums are Cinder's signature's word, not the record's."""
    patch(app)
    assert inplace.restore(app, pubkey=PUB) == {r: "restored" for r in STOCK}
    assert tree(app) == STOCK_TREE


@pytest.mark.parametrize("change", [
    lambda r: r["map"]["files"][DLL].update(stock_sha256=sha(b"evil")),                 # not what was signed
    lambda r: r["map"].update(signature=None), lambda r: r.pop("map"), lambda r: r.update(map=[1]),
    lambda r: r.update(map=make_map(discord={**EXPECT, "build": "2.0.1"}))])            # signed, for another build
def test_an_unsigned_word_is_no_checksum(app, change):
    patch(app)
    change_record(app, change)
    before = tree(app)
    with pytest.raises(inplace.NeedsReinstall):
        inplace.restore(app, pubkey=PUB)
    assert tree(app) == before


@pytest.mark.parametrize("lost", ["gone", "garbage", "newer"])
def test_a_second_copy_of_the_record_is_the_way_back_offline(app, lost):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    copy = read(path)
    if lost == "gone":
        os.remove(path)
    elif lost == "garbage":
        write(path, b"garbage")
    else:
        change_record(app, lambda r: r.update(format=2))
    was = tree(app).get(inplace.RECORD_NAME)
    assert inplace.recover_record(app, copy) is True and inplace.recover_record(app, copy) is False
    kept = [v for k, v in tree(app).items() if ".damaged-" in k]
    assert kept == ([was] if was else [])
    inplace.restore(app, pubkey=PUB)
    assert without_damaged(tree(app)) == STOCK_TREE


def test_a_copy_of_the_record_that_does_not_fit_is_not_used(app):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    copy = read(path)
    os.remove(path)
    other = json.loads(copy)            # of another patch: none of the files is as it says
    for r in other["files"].values():
        r["patched_sha256"] = "0" * 64
    for bad in (b"", b"garbage", json.dumps(other).encode(), None):
        assert inplace.recover_record(app, bad) is False and not os.path.exists(path)
    write(os.path.join(app, EXE), b"something else")        # one file is neither: still the way back for the rest
    assert inplace.recover_record(app, copy) is True
    os.remove(path)
    for rel in STOCK:
        write(os.path.join(app, *rel.split("/")), STOCK[rel])
    assert inplace.recover_record(app, copy) is False       # all stock: nothing to undo


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' read-only attribute")
def test_a_read_only_file_is_called_that(app):
    patch(app)
    dll = os.path.join(app, DLL)
    os.chmod(dll, 0o400)
    try:
        before = tree(app)
        for use in (lambda: inplace.restore(app, HASHES), lambda: patch(app, add=NEWER)):
            with pytest.raises(inplace.InPlaceError, match="read-only") as e:
                use()
            assert DLL in str(e.value) and "close Discord" not in str(e.value)
        assert tree(app) == before
    finally:
        os.chmod(dll, 0o600)


@pytest.mark.parametrize("kind", ["symlink", "junction"])
@pytest.mark.parametrize("when", ["before patching", "after patching"])
def test_a_folder_that_leads_out_of_the_build_is_refused(app, tmp_path, kind, when):
    """modules is swapped for a link to a folder elsewhere that has the very same files in it."""
    from test_mapapply import link_folder
    if when == "after patching":
        patch(app)
    copy = read(os.path.join(app, inplace.RECORD_NAME)) if when == "after patching" else b""
    elsewhere = str(tmp_path / "elsewhere")
    os.rename(os.path.join(app, "modules"), elsewhere)
    link_folder(kind, elsewhere, os.path.join(app, "modules"))
    outside, inside = tree(elsewhere), {n: read(os.path.join(app, n)) for n in os.listdir(app) if n != "modules"}
    for use in (lambda: patch(app), lambda: inplace.restore(app, HASHES), lambda: inplace.check(app), lambda: inplace.not_stock(app, HASHES)):
        if when == "before patching" and use.__code__.co_names[-1:] == ("check",):
            continue
        try:
            use()
        except inplace.InPlaceError as e:
            assert "outside" in str(e)
        else:
            assert when == "before patching" and inplace.load_record(app) is None      # only check(): "no record"
        assert tree(elsewhere) == outside and {n: read(os.path.join(app, n)) for n in os.listdir(app) if n != "modules"} == inside
    inplace.clean(app)
    if copy:
        os.remove(os.path.join(app, inplace.RECORD_NAME))
        with pytest.raises(inplace.InPlaceError, match="outside"):
            inplace.recover_record(app, copy)
    assert tree(elsewhere) == outside


@contextlib.contextmanager
def held(path, how):
    """A file as Windows really refuses it: read-only, or open in another program that shares it for
    nothing ("locked") or only for reading ("scanned", as an antivirus or a backup does)."""
    if how == "read-only":
        os.chmod(path, stat.S_IREAD)
        try:
            yield
        finally:
            for p in [path, *(os.path.join(os.path.dirname(path), n) for n in os.listdir(os.path.dirname(path)))]:
                if os.path.isfile(p):       # an unreadable record was moved aside meanwhile
                    os.chmod(p, stat.S_IREAD | stat.S_IWRITE)
    else:
        import _winapi
        handle = _winapi.CreateFile(path, _winapi.GENERIC_READ, 1 if how == "scanned" else 0, 0, _winapi.OPEN_EXISTING, 0, 0)
        try:
            yield
        finally:
            _winapi.CloseHandle(handle)


def cut(app, monkeypatch, use, n):
    with monkeypatch.context() as mp:
        stop_after(mp, n)
        with pytest.raises(PowerCut):
            use()


HELD_OPS = ["patch", "restore", "newer runtime", "finish a patch", "undo a cut patch", "finish a restore", "recover the record"]


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' own locks and read-only attribute")
@pytest.mark.parametrize("how", ["read-only", "locked", "scanned"])
@pytest.mark.parametrize("op", HELD_OPS)
def test_a_held_file_during_every_operation(app, monkeypatch, op, how):
    """For each file in turn: the run says which file, nothing is lost, and once the file is free the
    same step ends exactly where it should. (All real: no simulated errors.)"""
    pristine, end = app + "-pristine", STOCK_TREE
    shutil.copytree(app, pristine)
    names = [EXE, DLL, CLIPS] + ([] if op == "patch" else [*ADD, inplace.RECORD_NAME])
    told = 0
    for rel in names:
        shutil.rmtree(app)
        shutil.copytree(pristine, app)
        use = lambda: inplace.restore(app, HASHES)
        path = os.path.join(app, *rel.split("/"))
        if op in ("patch", "finish a patch"):
            use, end = (lambda: patch(app)), PATCHED_TREE
            if op == "finish a patch":
                cut(app, monkeypatch, use, 4)       # the record, Cinder's two files and one of Discord's are in
        elif op == "undo a cut patch":
            cut(app, monkeypatch, lambda: patch(app), 4)
        else:
            patch(app)
            if op == "newer runtime":
                use, end = (lambda: patch(app, add=NEWER)), {**PATCHED_TREE, **NEWER}
            elif op == "finish a restore":
                cut(app, monkeypatch, use, 1)       # only Discord.exe is back
            elif op == "recover the record":
                copy = read(os.path.join(app, inplace.RECORD_NAME))
                write(os.path.join(app, inplace.RECORD_NAME), b"garbage")
                use = lambda: (inplace.recover_record(app, copy), inplace.restore(app, HASHES))
        before, refused = tree(app), False
        with held(path, how):
            try:
                use()
            except inplace.InPlaceError as e:
                told, refused = told + 1, True
                text = str(e)
                assert os.path.basename(rel) in text and "WinError" not in text, (rel, text)
                assert ("read-only" in text) == (how == "read-only"), (rel, text)
                if how == "read-only":
                    assert "close Discord" not in text, (rel, text)
        t = tree(app)
        for r in STOCK:
            assert t[r] in (STOCK[r], patched(r)), (rel, r)
        assert t["app.ico"] == b"icon"
        if refused and op != "recover the record":      # (two steps: the first may have been done)
            # found out before the first change; only what a cut run left unfinished may be gone
            assert t == {k: v for k, v in before.items() if not k.endswith(inplace.TMP_SUFFIX)}, rel
        use()
        t = tree(app)
        assert {k: v for k, v in t.items() if k != inplace.RECORD_NAME and ".damaged-" not in k} == end, rel
        assert not [k for k in t if k.endswith(inplace.TMP_SUFFIX)], rel
    assert told >= 3        # Discord's own three files at the least


@pytest.mark.skipif(sys.platform != "win32", reason="Windows' own locks and read-only attribute")
@pytest.mark.parametrize("how", ["read-only", "locked", "scanned"])
@pytest.mark.parametrize("op", ["patch", "restore"])
@pytest.mark.parametrize("stays", [False, True])
def test_a_file_held_between_two_renames(app, monkeypatch, op, how, stays):
    """After the last look, before its own rename, a file is locked for real. stays: also while the run
    is being undone."""
    if op == "restore":
        patch(app)
    use, end = ((lambda: patch(app)), PATCHED_TREE) if op == "patch" else ((lambda: inplace.restore(app, HASHES)), STOCK_TREE)
    real, open_now = inplace._Run.put, []
    for rel in (EXE, DLL, CLIPS):
        def put(run, path, replace=True, rel=rel):
            if path.endswith(os.path.basename(rel)) and not open_now:
                hold = held(path, how)
                hold.__enter__()
                open_now.append(hold)
                try:
                    return real(run, path, replace)
                finally:
                    if not stays:
                        open_now.pop().__exit__(None, None, None)
            return real(run, path, replace)
        with monkeypatch.context() as mp:
            mp.setattr(inplace._Run, "put", put)
            with pytest.raises(inplace.InPlaceError) as e:
                use()
        while open_now:
            open_now.pop().__exit__(None, None, None)
        t = tree(app)
        for r in STOCK:
            assert t[r] in (STOCK[r], patched(r)), (rel, r)
        if op == "patch" and not stays:
            assert t == STOCK_TREE, rel             # undone at once
        elif len({t[r] == STOCK[r] for r in STOCK}) == 2:       # half and half
            assert inplace.load_record(app) and "run it again" in str(e.value), (rel, str(e.value))
        assert os.path.basename(rel) in str(e.value) and "WinError" not in str(e.value), (rel, str(e.value))
        use()
        t = tree(app)
        assert {k: v for k, v in t.items() if k != inplace.RECORD_NAME} == end, rel
        if op == "patch":
            inplace.restore(app, HASHES)
        else:
            patch(app)


def test_the_list_of_unfinished_files_survives_a_cut_while_it_is_written(app, monkeypatch):
    """Whatever of the last write to the lock file reached the disk, what was noted before counts."""
    with monkeypatch.context() as mp:
        stop_after(mp, 0)
        with pytest.raises(PowerCut):
            patch(app)
    lock, left = lock_path(app), {n for n in tree(app) if n.endswith(".cinder-new")}
    lines = [n for n in read(lock).split(b"\n") if n]
    assert len(left) == len(lines) == len(STOCK) + len(ADD) + 1
    last = json.loads(lines[-1])
    write(lock, b"\n".join(lines[:-1]) + b"\n" + lines[-1][:-20] + b"\0" * 20)
    inplace.clean(app)
    assert {n for n in tree(app) if n.endswith(".cinder-new")} == {f"{last['file']}.{last['token']}.cinder-new"}


def test_a_leftover_that_cannot_be_removed_yet_is_not_forgotten(app, monkeypatch):
    with monkeypatch.context() as mp:
        stop_after(mp, 0)
        with pytest.raises(PowerCut):
            patch(app)
    with monkeypatch.context() as mp:
        mp.setattr(inplace.os, "remove", lambda p: (_ for _ in ()).throw(PermissionError(13, "scanned")))
        inplace.clean(app)
    assert [n for n in tree(app) if n.endswith(".cinder-new")]
    inplace.clean(app)
    assert tree(app) == STOCK_TREE


@pytest.mark.parametrize("name", ["vp-symbols.json", "VP-Symbols.JSON", "VPCORE.dll", "Cinder-Unpatch.json"])
def test_what_discords_checksums_name_is_discords(app, name):
    """Discord ships a file under a name Cinder uses: nothing is written or deleted, by any way."""
    patch(app)
    before = tree(app)
    theirs = {**HASHES, name: sha(before.get(name, before["vp-symbols.json"]))}
    for use in (lambda: inplace.restore(app, theirs), lambda: inplace.unload(app, theirs)):
        with pytest.raises(inplace.InPlaceError, match="file of its own"):
            use()
        assert tree(app) == before
    m = make_map()
    m["files"][name] = {"stock_sha256": theirs[name], "patched_sha256": theirs[name]}
    with pytest.raises(inplace.InPlaceError, match="file of its own"):
        patch(app, sign(m))
    change_record(app, lambda r: r.update(map=sign(m)))     # known from the signed map alone, offline
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="file of its own"):
        inplace.restore(app, pubkey=PUB)
    assert tree(app) == before


UNREADABLE = [EXE, DLL, CLIPS, "app.ico", "vpcore.dll", "vp-symbols.json", inplace.RECORD_NAME]


@pytest.mark.parametrize("rel", UNREADABLE)
def test_a_file_that_cannot_be_read_is_never_in_order(app, monkeypatch, rel):
    """No way in may call the build patched, stock or startable, nor change anything; the file is named."""
    patch(app)
    path, before, real = os.path.realpath(os.path.join(app, *rel.split("/"))), tree(app), open

    def no(p, *a, **kw):
        if isinstance(p, str) and os.path.realpath(p) == path:
            raise PermissionError(13, "Permission denied")
        return real(p, *a, **kw)
    ways = {"check": lambda: inplace.check(app), "patch": lambda: patch(app), "restore": lambda: inplace.restore(app, HASHES),
            "unload": lambda: inplace.unload(app), "not_stock": lambda: inplace.not_stock(app, HASHES)}
    not_involved = {"app.ico": {"check", "patch", "unload"}, "vpcore.dll": {"not_stock"}, "vp-symbols.json": {"not_stock"},
                    inplace.RECORD_NAME: {"not_stock"}}.get(rel, {"unload"})
    for name, use in ways.items():
        if name in not_involved:
            continue
        for rel2, data in before.items():
            write(os.path.join(app, *rel2.split("/")), data)
        with monkeypatch.context() as mp:
            mp.setattr("builtins.open", no)
            with pytest.raises(inplace.InPlaceError) as e:
                use()
        assert os.path.basename(rel) in str(e.value) and "can't read" in str(e.value), (name, str(e.value))
        assert "in order" not in str(e.value) and tree(app) == before, name


def test_the_advice_claims_only_what_was_checked(app, monkeypatch):
    good = sha(STOCK[EXE])
    say = lambda *a: inplace._way_out(app, *a)
    assert "should still start" in say([None, good]) and "itself is in order" in say([good])
    assert "may keep Discord from starting" in say([good], True)
    for unknown in ([None], [None, "0" * 64], []):
        assert "can't tell" in say(unknown) and "in order" not in say(unknown)
    monkeypatch.setattr(mapapply, "_sha256", lambda p: (_ for _ in ()).throw(PermissionError(13, "Permission denied")))
    assert "can't read Discord.exe" in say([None, good]) and "in order" not in say([None, good])


def test_a_bad_record_is_not_built_on(app):
    """Finishing a half patched folder checks what the record says about the files done before."""
    patch(app)
    change_record(app, lambda r: r["files"][DLL]["edits"][0].update(stock="00"))
    write(os.path.join(app, EXE), STOCK[EXE])
    before = tree(app)
    with pytest.raises(inplace.NeedsReinstall, match=DLL):
        patch(app)
    assert tree(app) == before


def test_a_strangers_file_is_named_and_can_be_set_aside(app):
    """It blocks patching, but not for good: the user can have it moved, never deleted."""
    patch(app)
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    with pytest.raises(inplace.NotOurs) as e:
        patch(app)
    assert e.value.names == ["vpcore.dll"]
    kept = inplace.set_aside(app, e.value.names)
    assert read(os.path.join(app, kept["vpcore.dll"])) == b"someone else's"
    assert patch(app) == {r: "already patched" for r in STOCK}
    assert inplace.check(app)["state"] == "patched"
    inplace.restore(app, HASHES)
    assert tree(app) == {**STOCK_TREE, kept["vpcore.dll"]: b"someone else's"}
    assert inplace.set_aside(app, [EXE, "app.ico", "../x", "nothing.dll"]) == {}       # Cinder's names only


@pytest.mark.parametrize("name", ["app2.dll", "version.dll", "vpcore.DLL2"])
def test_only_cinders_two_names_are_ever_added(app, name):
    with pytest.raises(inplace.InPlaceError, match="not a name"):
        patch(app, add={name: b"x"})
    assert tree(app) == STOCK_TREE


def test_a_stock_file_put_back_never_looks_like_the_patched_one(app):
    """Same size, and Discord keeps the times of its package: the patched file must have its own."""
    old = 1_700_000_000_000_000_000
    for rel in STOCK:
        os.utime(os.path.join(app, *rel.split("/")), ns=(old, old))
    patch(app)
    for rel in STOCK:
        assert os.stat(os.path.join(app, *rel.split("/"))).st_mtime_ns != old, rel


def test_unload_takes_cinder_out_without_any_disk_space(app, monkeypatch):
    patch(app)
    with monkeypatch.context() as mp:
        mp.setattr(inplace.shutil, "disk_usage", lambda p: shutil._ntuple_diskusage(10, 10, 0))
        with pytest.raises(inplace.InPlaceError, match="disk space"):
            inplace.restore(app, HASHES)
        inplace.unload(app)
        t = tree(app)
        assert not any(n in t for n in ADD) and t[EXE] == patched(EXE) and inplace.check(app)["state"] == "mixed"
    inplace.restore(app, HASHES)
    assert tree(app) == STOCK_TREE
    patch(app)
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    with pytest.raises(inplace.NotOurs, match="vpcore.dll"):    # it stays, and the caller knows
        inplace.unload(app)


def test_real_build(tmp_path, monkeypatch):
    src, where = os.environ.get("CINDER_TEST_INPLACE_BUILD"), os.environ.get("CINDER_TEST_INPLACE_MAP")
    if not src or not where:
        pytest.skip("no CINDER_TEST_INPLACE_BUILD and CINDER_TEST_INPLACE_MAP")
    m = json.loads(read(where))
    os.mkdir(tmp_path / "temp")
    monkeypatch.setattr(inplace.tempfile, "gettempdir", lambda: str(tmp_path / "temp"))
    folder = str(tmp_path / os.path.basename(os.path.normpath(src)))
    for rel in m["files"]:
        dst = os.path.join(folder, *rel.split("/"))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(os.path.join(src, *rel.split("/")), dst)
    done = inplace.patch(folder, m, m["discord"], add=ADD)          # Cinder's real public key
    assert set(done.values()) == {"patched"}
    for rel, h in m["files"].items():
        assert mapapply._sha256(os.path.join(folder, *rel.split("/"))) == h["patched_sha256"]
    exe = next(r for r in m["files"] if "/" not in r and r.endswith(".exe"))
    with open(os.path.join(folder, exe), "rb") as f:
        f.seek(0x3C)
        f.seek(struct.unpack("<I", f.read(4))[0])
        assert f.read(4) == b"PE\0\0"
    assert os.path.getsize(os.path.join(folder, inplace.RECORD_NAME)) < 100_000
    inplace.restore(folder, {rel: h["stock_sha256"] for rel, h in m["files"].items()})
    for rel, h in m["files"].items():
        assert mapapply._sha256(os.path.join(folder, *rel.split("/"))) == h["stock_sha256"]
    assert sorted(tree_names(folder)) == sorted(m["files"])


def tree_names(folder):
    return [os.path.relpath(os.path.join(r, n), folder).replace(os.sep, "/") for r, _, ns in os.walk(folder) for n in ns]
