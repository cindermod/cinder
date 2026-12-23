"""A patch map the user chose from a file (own_map.py, cinder_mac --map-file): what is taken, what is refused and
why, that a refusal changes nothing, that it ends by itself, and that nothing else takes an unsigned map.
Made-up files, no network, no Discord, and nothing is started. Runs anywhere:
`python -m pytest launcher/tests/test_own_map.py`."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import json
import os
import re
import struct
import sys

import pytest

from test_mac_maps import EXE, NAME, Mac, a_map, cm, mapapply, sha, sign
import own_map

HEAD = bytes(range(16))


def program(extra=b""):
    """A very small arm64 Mach-O: one segment, one section of code, with HEAD at 0x200, 0x210 and so on."""
    code = HEAD * 256 + extra
    size = 0x200 + len(code)
    raw = bytearray(0x200)
    struct.pack_into("<8I", raw, 0, 0xFEEDFACF, 0x0100000C, 0, 2, 1, 152, 0, 0)
    struct.pack_into("<2I16s4Q4I", raw, 32, 0x19, 152, b"__TEXT", 1 << 32, size, 0, size, 5, 5, 1, 0)
    struct.pack_into("<16s16s2Q8I", raw, 104, b"__text", b"__TEXT", (1 << 32) + 0x200, len(code), 0x200, 0, 0, 0, 0, 0, 0, 0)
    return bytes(raw) + code


BIN = program()


def own(**over):
    """An unsigned map for BIN, as tools/mappipeline.py writes it."""
    m = a_map(files={EXE: {"stock_sha256": sha(BIN), "patched_sha256": sha(BIN)}}, signature=None)
    for i, s in enumerate(m["symbols"].values()):
        s.update(rva=hex(0x200 + 16 * i), head=HEAD.hex())
    return {**m, **over}


class OwnMac(Mac):
    def __init__(self, tmp_path, monkeypatch, caplog):
        super().__init__(tmp_path, monkeypatch, caplog)
        self.discord(BIN)
        self.file = os.path.join(os.path.dirname(self.home), "Downloads", "my map.json")
        for name, path in {"OWN_MAP_PATH": "own-map.json", "PAUSED_PATH": "paused", "INSTALL_SH": "install.sh",
                           "WAIT_CANCEL_PATH": "wait-cancel"}.items():
            monkeypatch.setattr(cm, name, os.path.join(self.home, path))
        self.started = []
        monkeypatch.setattr(cm, "map_hash", lambda: "p" * 64)
        monkeypatch.setattr(cm, "start_patched", lambda *x: self.started.append(x))
        monkeypatch.setattr(cm, "with_progress", lambda text, fn: fn())
        monkeypatch.setattr(cm, "ask", lambda *x, **k: False)
        monkeypatch.setattr(cm, "prune", lambda *x, **k: None)

    def discord(self, data):
        self.write(os.path.join(self.app, "Contents", "MacOS", "Discord"), data)

    def choose(self, m):
        """The file on the user's disk. Returns its SHA-256."""
        raw = m if isinstance(m, bytes) else json.dumps(m, indent=1).encode()
        self.write(self.file, raw)
        return sha(raw)

    def cinder(self, *argv):
        """Runs the launcher. Returns (exit code, build-result.txt's code and text)."""
        a = cm.parse_args(["--source", os.path.dirname(os.path.dirname(self.app)), "--out", self.out,
                           "--runtime", self.runtime, *argv])
        rc = cm.launch(a)
        with open(cm.RESULT_PATH, encoding="utf-8") as f:
            return (rc, *f.read().split("\t", 1))

    def take(self, m=None):
        digest = self.choose(own() if m is None else m)
        return digest, self.cinder("--build-only", "--map-file", self.file)

    def state(self):
        """Every file of Cinder's that a refused map must leave as it is."""
        out = {}
        for folder, _, names in os.walk(self.home):
            for n in names:
                if n not in ("build-result.txt", "progress.txt", "launcher.log"):
                    with open(os.path.join(folder, n), "rb") as f:
                        out[os.path.join(folder, n)] = f.read()
        return out

    def built(self, file="build.json"):
        with open(os.path.join(self.out, NAME, file), encoding="utf-8") as f:
            return json.load(f)


@pytest.fixture
def mac(tmp_path, monkeypatch, caplog):
    return OwnMac(tmp_path, monkeypatch, caplog)


def kept():
    with open(cm.OWN_MAP_PATH, encoding="utf-8") as f:
        return json.load(f)


def test_a_map_that_fits_is_used_without_a_scan(mac):
    digest, result = mac.take()
    assert result == (0, "ok", NAME) and mac.scans == 0
    assert mac.built("vp-symbols.json") == {**mapapply.symbol_map(own(), "mac-2.0.7"), "own_map": digest}
    assert mac.built()["own_map"] == digest and "patch_map" not in mac.built()
    assert f"from your own patch map (experimental, not signed), sha256 {digest}; no scan" in mac.caplog.text
    r = kept()
    assert (r["version"], r["program_sha256"], r["map_sha256"], r["replaces"]) == ("2.0.7", sha(BIN), digest, None)
    # The next start: the same build, and the file itself isn't needed any more.
    os.remove(mac.file)
    mac.caplog.clear()
    assert mac.cinder() == (0, "ok", NAME) and len(mac.started) == 1 and mac.scans == 0
    assert f"symbols in use: from your own patch map (experimental, not signed), sha256 {digest}" in mac.caplog.text


def test_it_may_lack_what_cinder_can_do_without(mac):
    m = own()
    m["checks"] = {**m["checks"], "scanner": "another finder"}     # a map from other finders is fine here
    spare = [n for n in m["symbols"] if n not in cm.REQUIRED]
    for n in spare[:1]:
        del m["symbols"][n]
        m["missing"] = [*m["missing"], n]
    assert mac.take(m)[1][1] == "ok" and mac.scans == 0


def without(name):
    m = own()
    del m["symbols"][name]
    m["missing"] = [*m["missing"], name]
    return m


def moved(**at):
    m = own()
    m["symbols"][cm.REQUIRED[0]].update(at)
    return m


D = own()["discord"]
REFUSED = {
    "not JSON": (b"hello", "isn't a patch map"),
    "not UTF-8": (b"\xff\xfe{}", "isn't a patch map"),
    "deep": (b"[" * 200000, "isn't a patch map"),
    "a list": (b"[]", "isn't a patch map"),
    "Windows": (own(discord={**D, "platform": "win", "arch": "x64"}), "it is for Windows, not for a Mac"),
    "strange platform": (own(discord={**D, "platform": ["osx"]}), "it is for another system"),
    "other build": (own(discord={**D, "build": "2.0.8"}), "it is for Discord 2.0.8, and this Mac has Discord 2.0.7"),
    "strange build": (own(discord={**D, "build": "2\x1b[2J"}), "it is for Discord"),
    "build is a list": (own(discord={**D, "build": ["2.0.7"]}), "it is for Discord"),
    "other channel": (own(discord={**D, "channel": "canary"}), "it is for channel canary"),
    "Intel": (own(discord={**D, "arch": "x64"}), "it is for arch x64"),
    "edits": (own(edits=[{"file": EXE, "patch": "x", "rva": "0x200", "offset": "0x200", "old": "00", "new": "01"}]),
              "changes Discord's files"),
    "patched hash": (own(files={EXE: {"stock_sha256": sha(BIN), "patched_sha256": "ab" * 32}}), ""),
    "other program": (own(files={EXE: {"stock_sha256": "ab" * 32, "patched_sha256": "ab" * 32}}),
                      "another copy of Discord 2.0.7"),
    "other file": (own(files={"../x": {"stock_sha256": sha(BIN), "patched_sha256": sha(BIN)}}), ""),
    "newer Cinder": (own(cinder_min="99.0.0"), ""),
    "not checked": (own(status="experimental"), "status"),
    "unknown symbol": (own(symbols={**own()["symbols"], "made_up": {"rva": "0x200", "head": HEAD.hex()}}), "made_up"),
    "unknown field": (own(fields={"made_up_field": 1}), "made_up_field"),
    "more in it": (own(more=1), ""),
    "required missing": (without(cm.REQUIRED[0]), f"can't start without: {cm.REQUIRED[0]}"),
    "outside": (moved(rva="0x7fff0000"), "is outside Discord's program"),
    "past the end": (moved(rva=hex(len(BIN) - 8)), "fit Discord's program"),
    "other bytes": (moved(head="ff" * 16), "doesn't fit Discord's program"),
}


@pytest.mark.parametrize("case", REFUSED)
def test_anything_else_is_refused_and_changes_nothing(mac, case):
    m, why = REFUSED[case]
    assert mac.cinder("--build-only")[1] == "ok" and mac.scans == 1      # a normal Cinder is there
    before = mac.state()
    _, (rc, code, text) = mac.take(m)
    print(case, "->", text)
    assert (rc, code) == (1, "mapfile") and text and why in text and text.isprintable()
    assert mac.state() == before and mac.scans == 1
    assert mac.cinder() == (0, "ok", NAME) and mac.scans == 1 and len(mac.started) == 1


def test_a_refused_one_leaves_the_own_map_in_use(mac):
    digest, _ = mac.take()
    before = mac.state()
    assert mac.take(own(cinder_min="99.0.0"))[1][1] == "mapfile"
    assert mac.state() == before
    assert mac.cinder("--build-only")[1] == "ok" and mac.built()["own_map"] == digest


def test_a_revoked_map_is_refused_here_too(mac, monkeypatch):
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", frozenset({sha(mapapply.signing_bytes(own()))}))
    assert mac.take()[1][1] == "mapfile"


def test_a_failed_build_keeps_the_old_choice(mac, monkeypatch):
    assert mac.cinder("--build-only")[1] == "ok"
    before = mac.state()
    monkeypatch.setattr(cm, "own_symbols", lambda own: 1 / 0)
    assert mac.take()[1][:2] == (1, "failed")
    assert mac.state() == before and mac.cinder("--build-only") == (0, "ok", NAME) and mac.scans == 1


def test_files_that_cannot_be_read(mac, monkeypatch):
    for path in (mac.file, mac.home):          # not there, a folder
        rc, code, text = mac.cinder("--build-only", "--map-file", path)
        assert (rc, code) == (1, "mapfile") and "file" in text
    monkeypatch.setattr(mapapply, "MAX_MAP_BYTES", 100)
    assert "too large" in mac.take()[1][2]


def test_the_normal_map_again_is_one_step(mac):
    mac.take()
    assert mac.cinder("--build-only", "--no-map-file") == (0, "ok", NAME)
    assert mac.scans == 1 and not os.path.exists(cm.OWN_MAP_PATH) and "own_map" not in mac.built()
    assert "own_map" not in mac.built("vp-symbols.json")
    assert mac.cinder("--build-only", "--no-map-file")[1] == "ok" and mac.scans == 1      # nothing left to do


def test_the_normal_map_again_while_cinder_is_paused(mac, monkeypatch):
    mac.take()
    with monkeypatch.context() as paused:
        paused.setattr(cm, "is_paused", lambda name: True)
        assert mac.cinder("--build-only", "--no-map-file")[1] == "paused" and not os.path.exists(cm.OWN_MAP_PATH)
    assert mac.cinder("--build-only")[1] == "ok" and mac.scans == 1 and "own_map" not in mac.built()


def test_the_normal_map_again_when_its_build_fails(mac, monkeypatch):
    mac.take()
    with monkeypatch.context() as broken:
        broken.setattr(cm, "scan_symbols", lambda app: 1 / 0)
        assert mac.cinder("--build-only", "--no-map-file")[1] == "failed" and not os.path.exists(cm.OWN_MAP_PATH)
        assert mac.cinder()[1] == "failed" and mac.started == []         # the old build with the map isn't used
    assert mac.cinder() == (0, "ok", NAME) and "own_map" not in mac.built() and len(mac.started) == 1


def stuck(monkeypatch):
    real = os.remove

    def remove(path, *a, **k):
        if path == cm.OWN_MAP_PATH:
            raise PermissionError(13, "made up")
        real(path, *a, **k)
    monkeypatch.setattr(cm.os, "remove", remove)


def test_the_normal_map_again_says_when_the_map_cannot_be_removed(mac, monkeypatch):
    digest, _ = mac.take()
    before = mac.state()
    stuck(monkeypatch)
    rc, code, text = mac.cinder("--build-only", "--no-map-file")
    assert (rc, code) == (1, "mapfile") and "stays in use" in text and mac.state() == before
    assert mac.cinder("--build-only")[1] == "ok" and mac.built()["own_map"] == digest


@pytest.mark.parametrize("revoked", [False, True])
def test_a_map_that_cannot_be_removed_does_not_stop_a_start(mac, monkeypatch, revoked):
    mac.take()
    if revoked:
        monkeypatch.setattr(mapapply, "REVOKED_MAPS", frozenset({sha(mapapply.signing_bytes(own()))}))
        monkeypatch.setattr(cm, "rules_hash", lambda: "changed")
    else:
        mac.discord(program(b"\0" * 16))
    stuck(monkeypatch)
    for _ in range(2):                          # nor is Cinder built again at every start
        assert mac.cinder() == (0, "ok", NAME) and mac.scans == 1 and "own_map" not in mac.built()
    assert len(mac.started) == 2 and "can't be removed" in mac.caplog.text


def test_only_the_bytes_the_installer_read(mac):
    """The copy in Cinder's folder may be swapped between picking and Install."""
    picked = mac.choose(own())
    assert mac.cinder("--build-only")[1] == "ok"
    before = mac.state()
    args = ("--build-only", "--map-file", mac.file, "--map-sha256", picked)
    mac.choose(own(made=5))
    assert mac.cinder(*args) == (1, "mapfile", "it changed after you chose it") and mac.state() == before
    mac.choose(own())
    assert mac.cinder(*args)[1] == "ok" and kept()["map_sha256"] == picked


def test_cinder_trusts_its_own_folder(mac):
    """A complete own-map.json counts as the user's choice, whoever wrote it. That takes a program that runs as the
    same user already, which could change Cinder itself; SECURITY.md says so. It is checked like any other."""
    digest = mac.choose(own())
    assert mac.cinder("--build-only")[1] == "ok"
    with open(mac.file, "rb") as f:
        own_map.save(cm.OWN_MAP_PATH, own_map.Own(f.read(), digest, "2.0.7", sha(BIN)))
    assert mac.cinder("--build-only")[1] == "ok" and mac.built()["own_map"] == digest


def test_discord_changes_and_cinder_goes_back_to_normal(mac):
    mac.take()
    mac.discord(program(b"\0" * 16))           # the same version, another program
    assert mac.cinder() == (0, "ok", NAME)
    assert mac.scans == 1 and not os.path.exists(cm.OWN_MAP_PATH) and "own_map" not in mac.built()
    assert "goes back to normal: Discord's program has changed" in mac.caplog.text


def test_a_kept_map_is_for_its_version_only(mac):
    mac.take()
    with pytest.raises(own_map.Refused, match="it was for Discord 2.0.7, and this is Discord 2.0.8"):
        own_map.kept(cm.OWN_MAP_PATH, "2.0.8", lambda: sha(BIN))


def test_a_new_cinder_checks_the_kept_map_again(mac, monkeypatch):
    digest, _ = mac.take()
    mac.write(mac.runtime, b"a new runtime")
    assert mac.cinder("--build-only")[1] == "ok" and mac.built()["own_map"] == digest and mac.scans == 0
    monkeypatch.setattr(mapapply, "REVOKED_MAPS", frozenset({sha(mapapply.signing_bytes(own()))}))
    monkeypatch.setattr(cm, "rules_hash", lambda: "changed")
    assert mac.cinder("--build-only")[1] == "ok"
    assert mac.scans == 1 and not os.path.exists(cm.OWN_MAP_PATH) and "own_map" not in mac.built()


@pytest.mark.parametrize("change", [lambda r: {**r, "map": r["map"] + " "}, lambda r: {}, lambda r: [],
                                    lambda r: {**r, "map": 5}, lambda r: own()])
def test_a_changed_kept_file_is_not_used(mac, change):
    """The last one: a bare map with the kept file's name."""
    mac.take()
    mac.write(cm.OWN_MAP_PATH, json.dumps(change(kept())).encode())
    assert mac.cinder("--build-only")[1] == "ok" and mac.scans == 1 and "own_map" not in mac.built()


def test_the_user_hears_of_the_signed_map_it_replaces(mac):
    signed = sign(a_map(files={EXE: {"stock_sha256": sha(BIN), "patched_sha256": sha(BIN)}}))
    theirs = mac.offer(signed)
    digest, result = mac.take()
    assert result[1] == "ok" and mac.built()["own_map"] == digest
    assert "2.0.7" in kept()["replaces"]
    assert "instead of the signed patch map" in mac.caplog.text and theirs in mac.caplog.text
    mac.cinder("--build-only", "--no-map-file")
    assert mac.scans == 0 and mac.built()["patch_map"]["sha256"] == theirs


# --- no other way in

@pytest.mark.parametrize("argv", [
    ["--build-only", "--map-sha256", "00"], ["--build-only", "--no-map-file", "--map-sha256", "00"],
    ["--map-file", "x.json"], ["--no-map-file"],                                              # a normal start
    ["--build-only", "--map-file", "x.json", "discord://-/x"], ["discord://-/x", "--map-file=x.json"],
    ["--build-only", "--map-file", "x.json", "--no-map-file"], ["--build-only", "--map-file", "x.json", "--", "y"]])
def test_only_a_build_by_the_installer_takes_a_file(argv, capsys):
    with pytest.raises(SystemExit):
        cm.parse_args(argv)
    assert "--map-" in capsys.readouterr().err


def test_a_link_is_never_an_option():
    a = cm.parse_args(["discord://-/x --map-file=/tmp/x.json", "discord://--map-file"])
    assert a.map_file is None and not a.no_map_file


def test_a_file_that_lies_somewhere_is_not_picked_up(mac, monkeypatch):
    raw = json.dumps(own()).encode()
    for path in ("own-map.json", "chosen-map.json", "maps/stable-osx-arm64-2.0.7.json", "map-file", "maps/own-map.json"):
        mac.write(os.path.join(mac.home, *path.split("/")), raw)
    mac.choose(raw)
    for env in (mac.file, os.path.dirname(mac.file), os.path.join(mac.home, "maps")):
        monkeypatch.setenv(mapapply.MAP_URL_ENV, env)
        monkeypatch.setenv("CINDER_MAP_FILE", mac.file)
        scans = mac.scans
        assert mac.cinder("--build-only", "--force")[1] == "ok"
        assert mac.scans == scans + 1 and not {"own_map", "patch_map"} & set(mac.built())


def test_nothing_else_uses_a_map_without_its_signature():
    """check_content is check_map less the signature: for check_map itself and own_map.py only. And own_map.py is
    for the launcher only: not for the updater, the pipeline or the signer."""
    for word, allowed in ((r"\bcheck_content\(", {"patcher/mapapply.py", "launcher/own_map.py"}),
                          (r"\bimport own_map|\bown_map\.(?!py)", {"launcher/cinder_mac.py", "installer/mac/build.sh"})):
        found = set()
        for top in ("patcher", "launcher", "tools", "install", "installer"):
            for folder, folders, names in os.walk(os.path.join(cm.REPO, top)):
                folders[:] = [f for f in folders if f not in ("tests", "out", "__pycache__")]
                for n in names:
                    if n.endswith((".py", ".sh", ".ps1")) and not n.startswith("test_"):
                        path = os.path.join(folder, n)
                        with open(path, encoding="utf-8", errors="replace") as f:
                            if re.search(word, f.read()):
                                found.add(os.path.relpath(path, cm.REPO).replace(os.sep, "/"))
        assert found == allowed, word


def test_the_app_has_the_list_of_fields(tmp_path, monkeypatch):
    import mapshape
    clear = getattr(mapshape.runtime_names, "cache_clear", lambda: None)
    clear()
    names = mapshape.runtime_names()
    Mac.write(str(tmp_path / "patcher" / "map-names.txt"), "\n".join(sorted(names)).encode())
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    clear()
    try:
        assert mapshape.runtime_names() == names and len(names) > 100
    finally:
        clear()
    with open(os.path.join(cm.REPO, "installer", "mac", "build.sh"), encoding="utf-8") as f:
        sh = f.read()
    assert '"$PYI/map-names.txt:patcher"' in sh and "--hidden-import own_map --hidden-import mapshape" in sh


def test_the_installer_and_the_launcher_agree():
    with open(os.path.join(cm.REPO, "installer", "mac", "CinderInstaller.swift"), encoding="utf-8") as f:
        swift = f.read()
    for text in ('"/own-map.json"', '["--map-file", chosenMapPath, "--map-sha256", map!.sha256]', "ownMap()?.sha256 == map!.sha256", '["--no-map-file"]', '"map_sha256"', '"mapfile"',
                 "16 << 20", 'o["own_map"] as? String', "builtWith(build) == own.sha256"):
        assert text in swift, text
    assert mapapply.MAX_MAP_BYTES == 16 << 20 and os.path.basename(cm.OWN_MAP_PATH) == "own-map.json"
