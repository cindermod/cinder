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


def sign(folder):
    sign_release.write_signatures(folder, sign_release.seed_of((folder / "test").read_text()), sign_release.pins(folder))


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
    sign(tmp_path)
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


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
def test_shell_authenticates_exact_bytes(signed):
    s = (signed / "install/install.sh").read_text()
    verify = s[s.index("can_ssh_verify() {"):s.index("load_manifest() {")]
    script = """work=$1
man=$work/manifest.txt
log=$work/log
release_key=$2
CINDER_BASE_URL=https://example.test
fetch_small() { cp "$work/source.sig" "$2"; }
die() { exit 3; }
""" + verify + "verify_manifest\n"
    sig = signed / "manifest.txt.sig"
    sig.rename(signed / "source.sig")
    cmd = ["sh", "-c", script, "--", str(signed), sign_release.pins(signed)]
    subprocess.run(cmd, check=True)
    (signed / "manifest.txt").write_bytes(b"changed")
    assert subprocess.run(cmd).returncode == 3
    assert subprocess.run(cmd[:-1] + [""]).returncode == 3      # a script without a key takes nothing


def shell(folder, text):
    s = (ROOT / "install/install.sh").read_text(encoding="utf-8")
    parts = [s[s.index("# fetch_small URL"):s.index("# asset ROLE:")]]
    script = 'work=$1 log=$1/log net_by=\nvlog() { echo "$*"; }\ndie() { echo "stopped: $*"; exit 3; }\nneed() { command -v "$1" >/dev/null; }\n'
    return subprocess.run(["sh", "-c", script + "".join(parts) + text, "sh", str(folder)], capture_output=True, text=True, timeout=60)


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
@pytest.mark.parametrize("deadline", [False, True])
def test_a_list_without_an_end_is_not_downloaded(tmp_path, deadline):
    """The download is stopped, not only refused afterwards. (Made-up curl; the last one keeps to the limit.)
    A Mac's sh counts in blocks of 1024 bytes and not of 512, so there it is stopped at twice as much."""
    stop = 16384 if sys.platform == "darwin" else 8192
    (tmp_path / "bin").mkdir()
    curl = tmp_path / "bin/curl"
    for size, good in ((40960, False), (8193, False), (8192, True)):
        curl.write_text(f'#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\nexec head -c {size} /dev/zero >"$2"\n')
        curl.chmod(0o755)
        by = "net_by=$(($(date +%s) + 30))\n" if deadline else ""
        r = shell(tmp_path, f'PATH=$work/bin:$PATH\n{by}if fetch_small https://example.test/x "$work/x" 8192; then echo taken; else echo refused; fi\n')
        assert r.stdout.split()[-1] == ("taken" if good else "refused"), r.stdout + r.stderr
        assert (tmp_path / "x").stat().st_size == min(size, stop)


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
@pytest.mark.parametrize("deadline", [False, True])
def test_a_long_log_still_gets_the_reason(tmp_path, deadline):
    """The limit is for the download. What curl says goes to a log that may be longer than that."""
    (tmp_path / "bin").mkdir()
    curl = tmp_path / "bin/curl"
    curl.write_text("#!/bin/sh\necho 'curl: (22) made up' >&2\nexit 22\n")
    curl.chmod(0o755)
    (tmp_path / "log").write_text("x" * 20000)
    by = "net_by=$(($(date +%s) + 30))\n" if deadline else ""
    r = shell(tmp_path, f'PATH=$work/bin:$PATH\n{by}fetch_small https://example.test/x "$work/x" 8192 2>>"$log"; echo "ended $?"\n')
    assert r.stdout.split()[-1] == "22", r.stdout + r.stderr
    assert (tmp_path / "log").read_text() == "x" * 20000 + "curl: (22) made up\n" and not (tmp_path / "net.txt").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
def test_the_version_has_three_numbers(tmp_path):
    for version, good in {"1.2.3": 1, "10.20.30": 1, "": 0, "1": 0, "1.2": 0, "1.2.3.4": 0, "1..3": 0, ".2.3": 0, "1.2.": 0, "1.2.x": 0, "...": 0}.items():
        (tmp_path / "source").write_text(f"cinder\t1\nversion\t{version}\nbuild\tx\n")
        r = shell(tmp_path, 'CINDER_BASE_URL=/made-up\ncheck_base() { :; }\nfetch_small() { cp "$work/source" "$2"; }\nload_manifest\necho "taken $release"\n')
        assert (f"taken {version}" if good else "stopped: Setup stopped because the release has no valid version") in r.stdout, version + r.stdout + r.stderr


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
@pytest.mark.parametrize("os_,names,good", [
    ("linux", ["linux"], True), ("linux", ["linux", "windows"], True), ("linux", ["windows"], False), ("linux", ["linux2"], False),
    ("linux", [], False),       # (the Windows releases up to 1.0.1 say nothing)
    ("macos", [], True), ("macos", ["macos", "windows"], True), ("macos", ["windows"], True)])     # (a Mac hears "no build for it yet")
def test_a_release_for_another_system_is_refused(tmp_path, os_, names, good):
    """One key signs all of them, so a good signature doesn't say for whom a release is. Only Linux has its own address."""
    (tmp_path / "source").write_text("cinder\t1\nversion\t1.2.3\nbuild\tx\n" + "".join(f"system\t{n}\n" for n in names))
    r = shell(tmp_path, f'os={os_}\nCINDER_BASE_URL=/made-up\ncheck_base() {{ :; }}\nfetch_small() {{ cp "$work/source" "$2"; }}\n'
                        'load_manifest\necho "taken $release"\n')
    assert ("taken 1.2.3" if good else "stopped: The release at /made-up is for another system. That is") in r.stdout, r.stdout + r.stderr


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
def test_the_note_of_a_check_has_the_real_reason(tmp_path):
    """`cinder --status` said "no connection" about a release that was read and refused."""
    note = tmp_path / "check-failed"
    for source, dry, says in (("cinder\t1\nversion\t1.2.3\nsystem\twindows\n", "", "is for another system"), ("<html>", "", "is not a Cinder manifest"),
                              ("cinder\t1\nversion\tx\nsystem\tlinux\n", "", "no valid version number"), ("<html>", "1", "no connection"),
                              (None, "", "no connection")):
        note.write_text("no connection\n")
        (tmp_path / "source").unlink(missing_ok=True)
        if source is not None:
            (tmp_path / "source").write_text(source)
        shell(tmp_path, f'os=linux dry_run={dry} cu_note=$work/check-failed\nCINDER_BASE_URL=/made-up\ncheck_base() {{ :; }}\n'
                        'fetch_small() { cp "$work/source" "$2"; }\nload_manifest\n')
        assert says in note.read_text() and len(note.read_text().splitlines()) == 1, (source, note.read_text())
    note.unlink()
    shell(tmp_path, 'os=linux cu_note=$work/check-failed\nCINDER_BASE_URL=/made-up\ncheck_base() { :; }\nfetch_small() { echo x >"$2"; }\nload_manifest\n')
    assert not note.exists()        # (a check by hand leaves none)


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX installer")
@pytest.mark.parametrize("says,fits", [
    ('Unsupported operation for -Y: "x"', True), ("ssh-keygen: unknown option -- Y", False),
    ("ssh-keygen: invalid option -- 'Y'", False), (None, False)])
def test_an_old_ssh_keygen_counts_as_missing(tmp_path, says, fits):
    tool = tmp_path / "ssh-keygen"
    if says:
        tool.write_text(f"#!/bin/sh\ncat >&2 <<'E'\n{says}\nusage: ssh-keygen [-O option]\nE\nexit 1\n")
        tool.chmod(0o755)
    s = (ROOT / "install/install.sh").read_text(encoding="utf-8")
    text = s[s.index("can_ssh_verify() {"):s.index("load_manifest() {")].replace("/usr/bin/ssh-keygen", str(tool))
    script = 'release_key=x man=/made-up log=/dev/null net_by= CINDER_BASE_URL=https://example.test\nfetch_small() { echo asked; exit 0; }\ndie() { echo "stopped: $*"; exit 3; }\n'
    out = subprocess.run(["sh", "-c", script + text + "verify_manifest\n"], capture_output=True, text=True).stdout
    assert out == "asked\n" if fits else out.startswith("stopped: Setup stopped because there is no ssh-keygen"), out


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

    sign(signed)
    updater.write_json(paths.request, {"action": "check"})
    tick()
    assert asked == [{"version": "1.0.0", "build": "1.0.0+first", "discord": "2.0.7"}]

    # The user says yes while the same version is republished with a new, valid signature.
    updater.write_json(paths.request, {"action": "install", **asked[0]})
    publish(b"1.0.0+second")
    sign(signed)
    tick()
    state = updater.load_state(paths)
    assert state["state"] == "available" and not state.get("wanted")
    assert len(asked) == 2 and asked[1] == dict(asked[0], build="1.0.0+second")
    assert not Path(paths.updates).exists()
