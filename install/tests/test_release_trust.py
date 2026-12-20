"""End-to-end signature checks with a made-up key. No network or personal keys."""
import io
from pathlib import Path
import shutil
import subprocess
import sys
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "install"), str(ROOT / "launcher")]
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
