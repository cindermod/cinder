"""Signed patch maps on the Mac (cinder_mac.signed_map and build): when one is taken instead of the scan, and
when it isn't. Made-up files, a made-up key, no network, no Discord, and nothing is started. Runs anywhere:
`python -m pytest launcher/tests/test_mac_maps.py`."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import base64, hashlib, json, logging, os, shutil, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_mac as cm  # noqa: E402
import buildinfo  # noqa: E402
import ed25519  # noqa: E402
import map_pubkey  # noqa: E402
import mapapply  # noqa: E402

SEED = hashlib.sha256(b"made-up test key, not Cinder's").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
PROGRAM = b"a made-up Discord program"
EXE = "Discord.app/Contents/MacOS/Discord"
NAME = "phoenix-2.0.7"
FINDERS = buildinfo.mac_finders_hash()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def sign(m):
    m = {k: v for k, v in m.items() if k != "signature"}
    return {**m, "signature": "ed25519:" + base64.b64encode(ed25519.sign(SEED, mapapply.signing_bytes(m))).decode()}


def a_map(**over):
    known = cm.cinder_symbols.declared("m")
    symbols = {n: {"rva": hex(0x1000 + 16 * i), "head": "90" * 16} for i, n in enumerate(cm.REQUIRED)}
    m = {"format": 1, "status": "verified-static", "cinder_min": "0.39.0", "made": 1790000000, "edits": [],
         "discord": {"build": "2.0.7", "platform": "osx", "arch": "arm64", "channel": "stable"},
         "files": {EXE: {"stock_sha256": sha(PROGRAM), "patched_sha256": sha(PROGRAM)}},
         "symbols": symbols, "fields": {"row_message_id": 2040}, "missing": [n for n in known if n not in symbols],
         "checks": {"static": "static gate passed: made up", "scanner": f"python mac finders patcher:{'0' * 64} finders:{FINDERS}"}}
    return {**m, **over}


class Mac:
    """A made-up Mac: Discord's folder, Cinder's folder, and what the launcher logged."""

    def __init__(self, tmp_path, monkeypatch, caplog):
        self.home, self.caplog, self.scans = str(tmp_path / "Cinder"), caplog, 0
        self.app = str(tmp_path / "discord" / NAME / "Discord.app")
        self.out, self.runtime = os.path.join(self.home, "builds"), str(tmp_path / "libcinder.dylib")
        self.write(os.path.join(self.app, "Contents", "MacOS", "Discord"), PROGRAM)
        self.write(os.path.join(self.app, "Contents", "Info.plist"), cm.plistlib.dumps({"CFBundleShortVersionString": "2.0.7"}))
        self.write(self.runtime, b"runtime")
        for name, path in {"CINDER_HOME": "", "MAPS_DIR": "maps", "PROGRESS_PATH": "progress.txt",
                           "DETAIL_PATH": "progress-detail.txt", "RESULT_PATH": "build-result.txt"}.items():
            monkeypatch.setattr(cm, name, os.path.join(self.home, path) if path else self.home)
        os.makedirs(self.home)
        monkeypatch.setenv(mapapply.MAP_URL_ENV, "off")            # no server
        monkeypatch.setattr(map_pubkey, "PUBLIC_KEY", PUB)
        monkeypatch.setattr(cm, "run", lambda cmd, **kw: type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})())
        monkeypatch.setattr(cm, "clone_tree", lambda src, dst: shutil.copytree(src, dst) and "copy")
        monkeypatch.setattr(cm, "scan_symbols", self.scan)
        caplog.set_level(logging.INFO, logger="cinder")

    @staticmethod
    def write(path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)

    def scan(self, app):
        self.scans += 1
        return {"version": "mac-2.0.7", "symbols": {n: {"rva": 1, "head": "00"} for n in cm.REQUIRED}, "fields": {}}, [], {"found": 1}

    def offer(self, m, name="stable-osx-arm64-2.0.7.json"):
        raw = json.dumps(m, indent=1).encode()
        self.write(os.path.join(self.home, "maps", name), raw)
        return sha(raw)

    def build(self):
        """(the build's vp-symbols.json, its build.json)"""
        assert cm.build(NAME, self.app, self.out, self.runtime, "p" * 64) == (True, "")
        return [json.load(open(os.path.join(self.out, NAME, f), encoding="utf-8")) for f in ("vp-symbols.json", "build.json")]

    def stale(self):
        return cm.check_build(os.path.join(self.out, NAME), self.app, runtime=self.runtime, patcher_hash="p" * 64)


@pytest.fixture
def mac(tmp_path, monkeypatch, caplog):
    return Mac(tmp_path, monkeypatch, caplog)


def test_a_signed_map_takes_the_place_of_the_scan(mac):
    m = sign(a_map())
    digest = mac.offer(m)
    symbols, info = mac.build()
    assert mac.scans == 0 and symbols == mapapply.symbol_map(m, "mac-2.0.7")
    assert symbols["symbols"][cm.REQUIRED[0]] == {"rva": 0x1000, "head": "90" * 16}
    assert info["patch_map"]["sha256"] == digest and info["scan"] is None and info["source_sha256"] == sha(PROGRAM)
    assert "from the signed patch map" in mac.caplog.text and digest in mac.caplog.text
    assert mac.stale() is None


def test_without_a_map_it_scans_and_says_so(mac):
    symbols, info = mac.build()
    assert mac.scans == 1 and "patch_map" not in info and symbols["version"] == "mac-2.0.7"
    assert "symbols: from Cinder's own scan, no patch map" in mac.caplog.text and mac.stale() is None


OTHER = {"build": "2.0.7", "platform": "osx", "arch": "arm64", "channel": "stable"}
BAD = {
    "not signed": (lambda: a_map(), "signature doesn't verify"),
    "changed after signing": (lambda: {**sign(a_map()), "fields": {"row_message_id": 1}}, "signature doesn't verify"),
    "other program": (lambda: sign(a_map(files={EXE: {"stock_sha256": "ab" * 32, "patched_sha256": "ab" * 32}})), "not for this Discord program"),
    "other file too": (lambda: sign(a_map(files={**a_map()["files"], "x": {"stock_sha256": "ab" * 32}})), "not for this Discord program"),
    "with edits": (lambda: sign(a_map(edits=[{"file": EXE, "patch": "entry-loader", "rva": "0x1", "offset": "0x1", "old": "00", "new": "01"}])), "changes no files"),
    "other finders": (lambda: sign(a_map(checks={"scanner": f"python mac finders patcher:{'0' * 64} finders:{'1' * 64}"})), "made by other Mac finders"),
    "from before the hash": (lambda: sign(a_map(checks={"scanner": f"python mac finders patcher:{FINDERS}"})), "does not say which"),
    "no checks": (lambda: sign(a_map(checks={})), "does not say which"),
    "too little in it": (lambda: sign(a_map(symbols={})), "it lacks"),
    "a symbol without a place": (lambda: sign(a_map(symbols={**a_map()["symbols"], cm.REQUIRED[0]: {"head": "90" * 16}})), "can't be read"),
    "an address that is no number": (lambda: sign(a_map(symbols={**a_map()["symbols"], cm.REQUIRED[0]: {"rva": "here", "head": ""}})), "can't be read"),
    "a symbol that is no table": (lambda: sign(a_map(symbols={**a_map()["symbols"], cm.REQUIRED[0]: None})), "can't be read"),
    "newer Cinder": (lambda: sign(a_map(cinder_min="99.0.0")), "newer Cinder"),
    "Linux": (lambda: sign(a_map(discord={**OTHER, "platform": "linux"})), "the map is for platform"),
    "other build": (lambda: sign(a_map(discord={**OTHER, "build": "2.0.8"})), "the map is for build"),
}


@pytest.mark.parametrize("case", BAD)
def test_any_other_map_is_passed_over_with_its_reason(mac, case):
    make, why = BAD[case]
    mac.offer(make())
    _, info = mac.build()
    assert mac.scans == 1 and "patch_map" not in info
    said = [r.getMessage() for r in mac.caplog.records if "signed patch map passed over" in r.getMessage()]
    assert len(said) == 1 and why in said[0]


def test_a_fault_in_the_map_code_only_means_a_scan(mac, monkeypatch):
    mac.offer(sign(a_map()))
    monkeypatch.setattr(buildinfo, "mac_finders_hash", lambda root: 1 / 0)
    mac.build()
    assert mac.scans == 1 and "ZeroDivisionError" in mac.caplog.text


def test_a_build_from_a_map_is_made_again_when_the_rules_change(mac, monkeypatch):
    """A new Cinder may revoke a map or have another key. A build from a scan has nothing to do with that."""
    mac.offer(sign(a_map()))
    mac.build()
    monkeypatch.setattr(cm, "rules_hash", lambda: "changed")
    assert "patch map changed" in mac.stale()
    shutil.rmtree(os.path.join(mac.home, "maps"))
    mac.build()
    assert mac.stale() is None


def test_the_finders_hash_is_the_same_for_every_line_ending(tmp_path):
    """Maps can be made on Windows, whose checkout has CRLF; the app is built on a Mac."""
    for folder, end in (("lf", b"\n"), ("crlf", b"\r\n")):
        os.makedirs(tmp_path / folder)
        for n in buildinfo.MAC_FINDERS:
            with open(os.path.join(cm.PATCHER_DIR, n), "rb") as f:
                (tmp_path / folder / n).write_bytes(f.read().replace(b"\r\n", b"\n").replace(b"\n", end))
    lf, crlf = (buildinfo.mac_finders_hash(str(tmp_path / d)) for d in ("lf", "crlf"))
    assert (tmp_path / "lf" / "macho.py").read_bytes() != (tmp_path / "crlf" / "macho.py").read_bytes()
    assert lf == crlf == FINDERS
    with open(tmp_path / "lf" / "macho.py", "ab") as f:
        f.write(b"# more\n")
    assert buildinfo.mac_finders_hash(str(tmp_path / "lf")) != FINDERS


def test_the_app_knows_its_version_for_maps_that_need_a_newer_one(tmp_path, monkeypatch):
    """build.sh writes it to Cinder.app/Contents/Resources."""
    contents = tmp_path / "Cinder.app" / "Contents"
    Mac.write(str(contents / "Resources" / "version.txt"), b"1.2.3+abc1234-dirty\n")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(sys, "executable", str(contents / "MacOS" / "Cinder"))
    assert mapapply._client_version() == (1, 2, 3)


def test_the_app_is_built_with_everything_maps_need():
    sh = open(os.path.join(cm.REPO, "installer", "mac", "build.sh"), encoding="utf-8").read()
    data = next(line for line in sh.splitlines() if line.startswith("for f in mac_symbols.py"))
    assert {*buildinfo.MAC_FINDERS, *cm.MAP_RULES} <= set(data.replace(";", " ").split())
    for module in ("mapapply", "map_pubkey", "ed25519", "net", "truststore", "mac_ui_symbols"):
        assert f"--hidden-import {module}" in sh, module
    assert '> "$APP/Contents/Resources/version.txt"' in sh
