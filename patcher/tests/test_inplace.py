"""patcher/inplace.py: patching a Discord build in its own folder and undoing it exactly
(docs/in-place.md). Made-up files and a made-up key, no network, never the installed Discord.

With CINDER_TEST_INPLACE_BUILD (a stock phoenix-<ver> folder from Discord's public package) and
CINDER_TEST_INPLACE_MAP (its signed map), the last test also does it on a copy of the real files."""
import base64
import hashlib
import json
import os
import shutil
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
PATCHED_TREE = {**{r: patched(r) for r in STOCK}, "app.ico": b"icon", **ADD}


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(inplace.os, "fsync", lambda fd: None)      # made-up files: no need to wait for the disk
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
    assert inplace.restore(app, stock={r: sha(b) for r, b in STOCK.items()}) == {r: "restored" for r in STOCK}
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
    monkeypatch.setattr(inplace.os, "replace", gate(os.replace))
    monkeypatch.setattr(inplace.os, "remove", gate(os.remove))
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
                patch(app) if what == "patch" else inplace.restore(app)
                finished = True
            except PowerCut:
                finished = False
            assert finished or left[0] == 0
        startable(app)
        if then == "patch":
            patch(app)
            assert without_record(tree(app)) == PATCHED_TREE
        elif inplace.load_record(app):
            inplace.restore(app)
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
            inplace.restore(app)
        assert without_record(tree(app)) == {**STOCK_TREE, DLL: b"damaged"}
    write(path, STOCK[DLL])             # Discord repaired it
    assert inplace.check(app)["state"] == "stock"
    patch(app)
    inplace.restore(app)
    assert tree(app) == STOCK_TREE


def test_patched_without_its_record(app):
    patch(app)
    os.remove(os.path.join(app, inplace.RECORD_NAME))
    with pytest.raises(inplace.NeedsReinstall, match="record is missing"):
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
    assert inplace.restore(app)[EXE] == "already stock"
    assert tree(app) == STOCK_TREE


def test_another_map_needs_a_restore_first(app):
    patch(app)
    other = make_map([*edits()[:-1], edit(CLIPS, 200, b"\xdd")])
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="restore it first"):
        patch(app, other)
    assert tree(app) == before
    inplace.restore(app)
    patch(app, other)
    inplace.restore(app)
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
    inplace.restore(app)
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
    inplace.restore(app)
    assert tree(app) == STOCK_TREE


def test_another_programs_file_under_cinders_name_is_kept(app):
    patch(app)
    write(os.path.join(app, "vpcore.dll"), b"someone else's")
    with pytest.raises(inplace.InPlaceError, match="isn't Cinder's"):
        patch(app)
    inplace.restore(app)
    assert tree(app) == {**STOCK_TREE, "vpcore.dll": b"someone else's"}


@pytest.mark.parametrize("record", [b"garbage", b'{"format": 2, "files": {}}', b""])
def test_an_unusable_record_beside_stock_files_does_not_block(app, record):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    write(path, record)
    with pytest.raises(inplace.NeedsReinstall):
        patch(app)
    for rel in STOCK:
        write(os.path.join(app, *rel.split("/")), STOCK[rel])       # Discord repaired it
    write(path, record)
    patch(app, add=NEWER)
    inplace.restore(app)
    assert tree(app) == STOCK_TREE


def test_discord_replaces_the_folder_midway(app, monkeypatch):
    """The updater puts a fresh stock folder there after the record was written: nothing of Cinder's
    is left in it, and the next run works."""
    real, swapped = os.replace, []

    def replace(a, b):
        if b.endswith("vpcore.dll") and not swapped:
            data = read(a)
            shutil.rmtree(app)
            for rel, stock in STOCK_TREE.items():
                write(os.path.join(app, *rel.split("/")), stock)
            write(a, data)
            swapped.append(1)
        return real(a, b)
    with monkeypatch.context() as mp:
        mp.setattr(inplace.os, "replace", replace)
        with pytest.raises(inplace.InPlaceError):
            patch(app)
    assert swapped and tree(app) == STOCK_TREE
    patch(app)
    assert without_record(tree(app)) == PATCHED_TREE


def test_one_run_at_a_time(app, monkeypatch):
    real, seen = inplace._prepare, []

    def prepare(*a):
        with pytest.raises(inplace.InPlaceError, match="already changing"):
            inplace.restore(app)
        with pytest.raises(inplace.InPlaceError, match="already changing"):
            patch(app)
        seen.append(1)
        return real(*a)
    monkeypatch.setattr(inplace, "_prepare", prepare)
    patch(app)
    assert seen
    monkeypatch.undo()
    inplace.restore(app)
    assert tree(app) == STOCK_TREE


def test_a_disk_that_fills_up_changes_nothing(app, monkeypatch):
    room = [2]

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
            inplace.restore(app)
    assert read(os.path.join(app, EXE)) == STOCK[EXE]
    inplace.restore(app)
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
        inplace.restore(app)
    assert tree(app) == before


def test_wrong_original_bytes_in_the_record_change_nothing(app):
    patch(app)
    path = os.path.join(app, inplace.RECORD_NAME)
    rec = json.loads(read(path))
    rec["files"][DLL]["edits"][0]["stock"] = "00"
    write(path, json.dumps(rec).encode())
    before = tree(app)
    with pytest.raises(inplace.InPlaceError, match="wrong sha256"):
        inplace.restore(app)
    assert tree(app) == before


def test_restore_checks_discords_own_stock_checksums(app):
    patch(app)
    before = tree(app)
    with pytest.raises(inplace.NeedsReinstall, match="another build"):
        inplace.restore(app, stock={EXE: "0" * 64})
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
        inplace.restore(app)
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


def test_real_build(tmp_path):
    src, where = os.environ.get("CINDER_TEST_INPLACE_BUILD"), os.environ.get("CINDER_TEST_INPLACE_MAP")
    if not src or not where:
        pytest.skip("no CINDER_TEST_INPLACE_BUILD and CINDER_TEST_INPLACE_MAP")
    m = json.loads(read(where))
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
    inplace.restore(folder)
    for rel, h in m["files"].items():
        assert mapapply._sha256(os.path.join(folder, *rel.split("/"))) == h["stock_sha256"]
    assert sorted(tree_names(folder)) == sorted(m["files"])


def tree_names(folder):
    return [os.path.relpath(os.path.join(r, n), folder).replace(os.sep, "/") for r, _, ns in os.walk(folder) for n in ns]
