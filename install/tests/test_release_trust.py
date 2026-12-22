"""End-to-end signature checks with a made-up key. No network or personal keys."""
import base64
import io
from pathlib import Path
import shutil
import subprocess
import sys
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "install"), str(ROOT / "launcher"), str(ROOT / "patcher")]
import sign_release
import updater


@pytest.fixture
def signed(tmp_path, monkeypatch):
    for name in sign_release.PINS:
        dest = tmp_path / name
        dest.parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / name, dest)
    key = tmp_path / "test"
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)], check=True)
    sign_release.pin(tmp_path, key.with_suffix(".pub"))
    monkeypatch.setattr(updater, "RELEASE_KEY", sign_release.pins(tmp_path))
    (tmp_path / "manifest.json").write_bytes(b'{"schema":1,"name":"cinder","version":"1.0.0"}\n')
    (tmp_path / "manifest.txt").write_bytes(b'cinder\t1\nversion\t1.0.0\n')
    sign_release.sign(tmp_path, tmp_path, key)
    return tmp_path


def test_updater_authenticates_exact_bytes(signed, monkeypatch):
    base = "https://example.test"
    def read():
        return updater.read_manifest(base, lambda u: (io.BytesIO((signed / u.split("/")[-1]).read_bytes()), u))
    assert read()[0]["version"] == "1.0.0"
    monkeypatch.setenv("CINDER_ALLOW_LOCAL", "1")
    path = signed / "manifest.json"
    original = path.read_bytes()
    path.write_bytes(original + b" ")
    with pytest.raises(ValueError, match="signature"):
        read()
    path.write_bytes(original)
    sig = signed / "manifest.json.sig"
    sig.write_bytes((signed / "manifest.txt.sig").read_bytes())
    with pytest.raises(ValueError, match="signature"):
        read()
    sig.unlink()
    with pytest.raises(FileNotFoundError):
        read()


def test_signing_requires_a_pin(monkeypatch, tmp_path):
    monkeypatch.setattr(sign_release, "pins", lambda root: "")
    with pytest.raises(ValueError, match="pin a public key"):
        sign_release.sign(tmp_path, tmp_path, tmp_path / "unused")


def test_unconfigured_build_warns_without_fetching_signatures(monkeypatch, caplog):
    monkeypatch.setattr(updater, "RELEASE_KEY", "")
    def read(url):
        assert url == "https://example.test/manifest.json"
        return io.BytesIO(b'{"schema":1,"name":"cinder","version":"1.0.0"}'), url
    assert updater.read_manifest("https://example.test", read)[0]["version"] == "1.0.0"
    assert "unauthenticated" in caplog.text


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
def test_shell_authenticates_exact_bytes(signed):
    s = (signed / "install/install.sh").read_text()
    verify = s[s.index("verify_manifest() {"):s.index("load_manifest() {")]
    script = """work=$1
man=$work/manifest.txt
log=$work/log
release_key=$2
CINDER_BASE_URL=https://example.test
fetch() { cp "$work/source.sig" "$2"; }
die() { exit 3; }
warn() { echo "$1" >&2; }
""" + verify + "verify_manifest\n"
    sig = signed / "manifest.txt.sig"
    sig.rename(signed / "source.sig")
    cmd = ["sh", "-c", script, "--", str(signed), sign_release.pins(signed)]
    subprocess.run(cmd, check=True)
    (signed / "manifest.txt").write_bytes(b"changed")
    assert subprocess.run(cmd).returncode == 3
    result = subprocess.run(cmd[:-1] + [""], capture_output=True, check=True)
    assert b"unauthenticated" in result.stderr


def test_signature_failure_precedes_json_decoding(signed):
    (signed / "manifest.json").write_bytes(b"not JSON")
    with pytest.raises(ValueError, match="signature"):
        updater.read_manifest("https://example.test", lambda url: (
            io.BytesIO((signed / url.split("/")[-1]).read_bytes()), url))


def test_the_launcher_starts_no_other_program(signed, monkeypatch):
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: pytest.fail("started a program"))
    data = (signed / "manifest.json").read_bytes()
    updater.verify_manifest(data, (signed / "manifest.json.sig").read_bytes())


def armor(blob):
    return b"-----BEGIN SSH SIGNATURE-----\n" + base64.encodebytes(blob) + b"-----END SSH SIGNATURE-----\n"


def test_damaged_signatures_are_refused(signed):
    data, good = (signed / "manifest.json").read_bytes(), (signed / "manifest.json.sig").read_bytes()
    blob = base64.b64decode(b"".join(good.split(b"\n")[1:-2]))
    updater.verify_manifest(data, armor(blob))
    for i in range(len(blob)):
        with pytest.raises(ValueError, match="signature"):
            updater.verify_manifest(data, armor(blob[:i] + bytes([blob[i] ^ 1]) + blob[i + 1:]))
    for bad in (b"", b"\n", b"\xff", good[:40], armor(b""), armor(blob[:-1]), armor(blob + b"x"), blob):
        with pytest.raises(ValueError, match="signature"):
            updater.verify_manifest(data, bad)


def test_another_key_is_refused(signed, tmp_path):
    other = tmp_path / "other"
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(other)], check=True)
    data = (signed / "manifest.json").read_bytes()
    sig = subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(other), "-n", "cinder-release-json"],
                         input=data, capture_output=True, check=True).stdout
    with pytest.raises(ValueError, match="another key"):
        updater.verify_manifest(data, sig)


def test_only_the_verified_offer_can_be_approved(signed):
    paths = updater.Paths(str(signed))
    Path(paths.app).mkdir()
    (Path(paths.app) / "version.txt").write_text("0.9.0")
    cfg = {"updates": "notify", "paused": "2.0.7", "update_base": "https://example.test"}
    asked = []

    def fetch(url):
        assert url.split("/")[-1] in ("manifest.json", "manifest.json.sig")
        return io.BytesIO((signed / url.split("/")[-1]).read_bytes()), url

    def tick():
        updater.tick(paths, cfg, {}, "2.0.7", opener=fetch, my_pid=1, procs={},
                     start=lambda *args: pytest.fail("unexpected launch"), ask=asked.append)

    def publish(build):
        (signed / "manifest.json").write_bytes(
            b'{"schema":1,"name":"cinder","version":"1.0.0","build":"' + build +
            b'","discord":{"windows-x86_64":{"unlisted":"try"}}}')

    publish(b"1.0.0+first")  # Still has the fixture's original signature.
    tick()
    state = updater.load_state(paths)
    assert "signature" in state["error"] and not asked
    assert "latest" not in state and "latest_build" not in state

    sign_release.sign(signed, signed, signed / "test")
    updater.write_json(paths.request, {"action": "check"})
    tick()
    assert asked == [{"version": "1.0.0", "build": "1.0.0+first", "discord": "2.0.7"}]

    # The user says yes while the same version is republished with a new, valid signature.
    updater.write_json(paths.request, {"action": "install", **asked[0]})
    publish(b"1.0.0+second")
    sign_release.sign(signed, signed, signed / "test")
    tick()
    state = updater.load_state(paths)
    assert state["state"] == "available" and not state.get("wanted")
    assert len(asked) == 2 and asked[1] == dict(asked[0], build="1.0.0+second")
    assert not Path(paths.updates).exists()
