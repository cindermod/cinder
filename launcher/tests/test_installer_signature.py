"""What install.ps1 and install.sh do with a release's signature on a machine without ssh-keygen: their own
Ed25519 against RFC 8032's test vectors, and against everything the launcher refuses. Nothing is installed, no
network: only these functions of the two scripts run. All keys are made up.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher"), str(ROOT / "install")]
import ed25519
import sign_release
import updater

SH, PS1 = ((ROOT / "install" / n).read_text(encoding="utf-8") for n in ("install.sh", "install.ps1"))
SPACE = "cinder-release-text"
DATA = b"cinder\t1\nversion\t1.0.0\n"
P, L = ed25519.p, ed25519.q


def vectors():
    """[(name, public key, message, signature)]"""
    out = []
    for block in (HERE / "rfc8032_ed25519.txt").read_text(encoding="utf-8").split("\n\n")[1:]:
        name, public, *message, signature = block.split()[1:]
        out.append((name, *(bytes.fromhex(x) for x in (public, "".join(message).strip("-"), signature))))
    assert [len(v[2]) for v in out] == [0, 1, 2, 1023, 64]
    return out


def raw_cases():
    """[(what, public key, message, signature, whether it is good)] for Ed25519 alone"""
    out = [(f"RFC 8032 {name}", public, message, sig, True) for name, public, message, sig in vectors()]
    _, public, message, sig = vectors()[1]
    s = int.from_bytes(sig[32:], "little")
    off = next(y for y in range(2, 99) if ed25519._decompress(y.to_bytes(32, "little")) is None).to_bytes(32, "little")
    one = (1).to_bytes(32, "little")     # the point (0, 1): with S = 0 it is a good R for the key that is that point too
    assert ed25519.verify(one, message, one + bytes(32))
    bad = {
        "a changed message": (public, message + b"x", sig), "another key": (vectors()[2][1], message, sig),
        "an empty signature": (public, message, b""), "63 bytes": (public, message, sig[:-1]),
        "65 bytes": (public, message, sig + b"\0"), "a key of 31 bytes": (public[:-1], message, sig),
        "a key of 33 bytes": (public + b"\0", message, sig),
        "S not reduced": (public, message, sig[:32] + (s + L).to_bytes(32, "little")),
        "S = L": (one, message, one + L.to_bytes(32, "little")),
        "R not on the curve": (public, message, off + sig[32:]), "the key not on the curve": (off, message, sig),
        "R in another form": (one, message, (P + 1).to_bytes(32, "little") + bytes(32)),
        "the key in another form": ((P + 1).to_bytes(32, "little"), message, one + bytes(32)),
        "R with a sign that isn't one": (one, message, one[:31] + b"\x80" + bytes(32)),
        "the key with a sign that isn't one": (one[:31] + b"\x80", message, one + bytes(32)),
        "R changed": (public, message, bytes([sig[0] ^ 1]) + sig[1:]), "S changed": (public, message, sig[:32] + bytes([sig[32] ^ 1]) + sig[33:]),
    }
    out += [(what, *case, False) for what, case in bad.items()]
    for what, public, message, sig, good in out:
        assert ed25519.verify(public, message, sig) == good, what      # the launcher says the same
    return out


def armor(blob):
    return b"-----BEGIN SSH SIGNATURE-----\n" + base64.encodebytes(blob) + b"-----END SSH SIGNATURE-----\n"


def fields(blob):
    return updater._ssh_strings(blob, 5)


def signed_with(seed, purpose=SPACE.encode(), reserved=b"", hashed=b"sha512", kind=b"ssh-ed25519"):
    """A signature of DATA, right in itself, with any of these fields as they shouldn't be."""
    pack = updater._ssh_string
    about = pack(purpose) + pack(reserved) + pack(hashed)
    raw = ed25519.sign(seed, b"SSHSIG" + about + pack(hashlib.new(hashed.strip(b"\0").decode(), DATA).digest()))
    return armor(b"SSHSIG\0\0\0\1" + pack(pack(b"ssh-ed25519") + pack(ed25519.public_key(seed))) + about + pack(pack(kind) + pack(raw)))


def signature_cases(every_byte):
    """(key, [(what, data, signature, whether it is good)]) for a whole signature file"""
    seed = os.urandom(32)
    pack = updater._ssh_string
    key = "ssh-ed25519 " + base64.b64encode(pack(b"ssh-ed25519") + pack(ed25519.public_key(seed))).decode()
    good = sign_release.signature(seed, DATA, SPACE.encode())
    blob = base64.b64decode(b"".join(good.split(b"\n")[1:-2]))
    parts, at, places = fields(blob[10:]), 10, {"the version": 9}
    for name, part in zip(("the key", "the purpose", "reserved", "the hash", "the signature"), parts):
        places[f"the length of {name}"] = at + 3
        if part:
            places[f"{name}, its first byte"], places[f"{name}, its last byte"] = at + 4, at + 3 + len(part)
        at += 4 + len(part)
    assert at == len(blob)
    if every_byte:
        places = {f"byte {i}": i for i in range(len(blob))}
    out = [("as it is", DATA, good, True), ("with Windows' line ends", DATA, good.replace(b"\n", b"\r\n"), True)]
    out += [(f"{what} changed", DATA, armor(blob[:i] + bytes([blob[i] ^ 1]) + blob[i + 1:]), False) for what, i in places.items()]
    out += [("another file", DATA + b" ", good, False), ("the other purpose", DATA, sign_release.signature(seed, DATA, b"cinder-release-json"), False),
            ("another key", DATA, sign_release.signature(os.urandom(32), DATA, SPACE.encode()), False),
            ("empty", DATA, b"", False), ("no signature", DATA, b"<html>not found</html>", False), ("not text", DATA, b"\xff" * 80, False),
            ("nothing inside", DATA, armor(b""), False), ("cut short", DATA, armor(blob[:-1]), False),
            ("something after it", DATA, armor(blob + b"x"), False), ("without its last line", DATA, good[:-40], False),
            ("something in front", DATA, b"x\n" + good, False)]
    space = SPACE.encode()
    out += [("made again", DATA, signed_with(seed), True), ("with SHA-256", DATA, signed_with(seed, hashed=b"sha256"), True)]
    out += [(what, DATA, signed_with(seed, **field), False) for what, field in {
        "a NUL after the purpose": {"purpose": space + b"\0"}, "a NUL in the purpose": {"purpose": space[:6] + b"\0" + space[6:]},
        "a NUL after the hash": {"hashed": b"sha512\0"}, "a NUL after the kind": {"kind": b"ssh-ed25519\0"},
        "SHA-1": {"hashed": b"sha1"}, "the hash in capitals": {"hashed": b"SHA512"}, "the purpose in capitals": {"purpose": space.upper()},
        "something in reserved": {"reserved": b"abc"}, "a NUL in reserved": {"reserved": b"\0"}}.items()]
    for what, data, sig, ok in out:
        try:
            updater.verify_manifest(data, sig, SPACE.encode(), key=key)
            assert ok, what
        except ValueError:
            assert not ok, what
    return key, out


def python_part():
    code = re.search(r"^ssh_verify_py\(\) \{\n.*?<<'PY'\n(.*?)^PY\n", SH, re.M | re.S).group(1)
    names = {}
    exec(code[:code.index("\ntry:\n    check(sys.argv")], names)
    return names


def accepts(check, *args):
    try:
        check(*args)
        return True
    except ValueError:
        return False


def test_install_sh_ed25519():
    check = python_part()["ed25519"]
    assert [what for what, public, message, sig, good in raw_cases() if accepts(check, public, message, sig) != good] == []


def test_install_sh_signature_file():
    check = python_part()["check"]
    key, cases = signature_cases(True)
    assert [what for what, data, sig, good in cases if accepts(check, key, SPACE, data, sig) != good] == []


def shell(tmp_path, body):
    """install.sh's own functions for the signature, with a stand-in for the download."""
    s = SH[SH.index("can_ssh_verify() {"):SH.index("load_manifest() {")].replace("/usr/bin/ssh-keygen", "./ssh-keygen")
    bin_ = tmp_path / "bin"
    bin_.mkdir(exist_ok=True)
    (bin_ / "python3").write_text(f'#!/bin/sh\nexec "{Path(sys.executable).as_posix()}" "$@"\n', newline="\n")
    os.chmod(bin_ / "python3", 0o755)
    (tmp_path / "run.sh").write_text('PATH=$PWD/bin:$PATH work=. man=./m log=./log CINDER_BASE_URL=https://example.test os=linux net_by=\n'
        'need() { command -v "$1" >/dev/null 2>&1; }\nvlog() { echo "$1"; }\ndie() { echo "stopped: $1"; exit 3; }\n'
        'fetch_small() { cp ./sig "$2"; }\n' + s + body, encoding="utf-8", newline="\n")
    return subprocess.run([shutil.which("sh"), "run.sh"], cwd=tmp_path, capture_output=True, text=True, timeout=60,
                          stdin=subprocess.DEVNULL)


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
def test_install_sh_without_ssh_keygen(tmp_path):
    key, cases = signature_cases(False)
    for what, data, sig, good in cases[:1] + [c for c in cases if c[0] in ("another file", "the other purpose", "another key", "empty")]:
        (tmp_path / "m").write_bytes(data)
        (tmp_path / "sig").write_bytes(sig)
        r = shell(tmp_path, f"release_key='{key}'\nverify_manifest\necho taken\n")
        assert "python3 checks the release signature" in r.stdout, r.stdout + r.stderr
        assert ("taken" in r.stdout, "Release signature verification failed" in r.stdout) == (good, not good), what + r.stdout + r.stderr
    for program in ("exit 0", "echo", "echo the signature is good; exit 1"):      # a python3 that says yes to everything
        (tmp_path / "bin/fake").write_text(f"#!/bin/sh\n{program}\n", newline="\n")
        os.chmod(tmp_path / "bin/fake", 0o755)
        r = shell(tmp_path, f"release_key='{key}'\npython3() {{ ./bin/fake; }}\nverify_manifest\necho taken\n")
        assert "stopped: Release signature verification failed" in r.stdout and "taken" not in r.stdout, program + r.stdout
    for last in ("os=macos", "need() { return 1; }"):      # neither is there: it stops
        r = shell(tmp_path, f"release_key='{key}'\n{last}\nverify_manifest\necho taken\n")
        assert "stopped: Setup stopped because there is no ssh-keygen" in r.stdout and "taken" not in r.stdout


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh")
@pytest.mark.parametrize("says,fits", [
    ('Unsupported operation for -Y: "x"', True), ("ssh-keygen: unknown option -- Y", False),
    ("ssh-keygen: invalid option -- 'Y'", False)])
def test_install_sh_knows_an_old_ssh_keygen(tmp_path, says, fits):
    (tmp_path / "ssh-keygen").write_text(f"#!/bin/sh\ncat >&2 <<'E'\n{says}\nusage: ssh-keygen [-O option]\nE\nexit 1\n", newline="\n")
    os.chmod(tmp_path / "ssh-keygen", 0o755)
    r = shell(tmp_path, "if can_ssh_verify; then echo fits; else echo old; fi\n")
    assert r.stdout.split() == ["fits" if fits else "old"], r.stderr


@pytest.mark.skipif(sys.platform != "linux", reason="about Linux")
def test_install_sh_gets_python_first_when_nothing_can_check(tmp_path):
    """No python3 and no ssh-keygen: the needed packages come first. The signature is checked all the same."""
    def run(more, name="a"):
        home = tmp_path / name
        (home / "work").mkdir(parents=True)
        (home / "run.sh").write_text(SH.rstrip("\n").rsplit("\n", 1)[0] + """
os=linux action=install home=$HOME work=$HOME/work log=$HOME/work/log state_dir=$HOME/none dry_run= verbose= yes=1 gui= win= tty_out= net_by=
prev_phoenix= phoenix_arg= c_bad= c_reset= c_ok= c_bold= g_bad=x g_ok=+ CINDER_BASE_URL=https://x.example py= keygen=
: >"$log"
need() { case $1 in python3) [ -n "$py" ] ;; brotli | node) false ;; *) command -v "$1" >/dev/null 2>&1 ;; esac; }
python3() { case $* in *"import brotli"*) false ;; esac; }
can_ssh_verify() { [ -n "$keygen" ]; }
pkg_mgr() { echo apt; }
fixed_system() { :; }
banner() { :; }
discord_can_run() { :; }
can_sudo() { [ -n "$sudo" ]; }
run_sudo() { echo "RUN $1"; py=1; }
load_manifest() { echo LIST; verify_manifest; }
verify_manifest() { echo "CHECKED by ${py:+python}${keygen:+ssh}"; exit 0; }
""" + more + "\ndo_install\n", encoding="utf-8", newline="\n")
        r = subprocess.run(["sh", "run.sh"], cwd=home, env={"HOME": str(home), "PATH": os.environ["PATH"]}, capture_output=True, text=True, timeout=60)
        return " ".join((r.stdout + r.stderr).split())
    assert "x Cinder needs: python3 brotli. Install it with: sudo apt install python3 brotli then run this installer again." in run("sudo=")
    assert "LIST" not in run("sudo=", "b")
    said = run("sudo=1", "c")
    assert said.index("Cinder needs python3 brotli.") < said.index("RUN apt-get install -y python3 brotli") < said.index("LIST CHECKED by python"), said
    assert "Cinder needs: python3. Install it" in run("sudo= prev_phoenix=/x/discord", "d")
    assert run("sudo= py=1", "e") == "LIST CHECKED by python"
    assert run("sudo= keygen=1", "f") == "LIST CHECKED by ssh"       # (python3 is asked for later, with what else is missing)


RUN_PS = r"""param([string]$Folder)
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
. (Join-Path $Folder 'functions.ps1')
function Bytes($x) { return , [byte[]][Convert]::FromBase64String($x) }
$c = [IO.File]::ReadAllText((Join-Path $Folder 'cases.json')) | ConvertFrom-Json
foreach ($r in $c.raw) { "raw $([int](Test-Ed25519 (Bytes $r[0]) (Bytes $r[1]) (Bytes $r[2])))" }
foreach ($s in $c.files) { try { Assert-SshSignature (Bytes $s[0]) (Bytes $s[1]) $c.space $c.key; 'file 1' } catch { 'file 0' } }
"exe $([int](Can-SshVerify (Join-Path $Folder 'no such program.exe')))"
"""


@pytest.mark.skipif(sys.platform != "win32", reason="install.ps1 is Windows'")
@pytest.mark.parametrize("exe", ["powershell.exe", "pwsh.exe"])
def test_install_ps1(tmp_path, exe):
    if not shutil.which(exe):
        pytest.skip(f"no {exe}")
    b = lambda x: base64.b64encode(x).decode()      # noqa: E731
    raw, (key, files) = raw_cases(), signature_cases(False)
    (tmp_path / "functions.ps1").write_text(PS1[PS1.index("function Ed-Int("):PS1.index("function Get-VerifiedManifest {")], encoding="ascii")
    (tmp_path / "cases.json").write_text(json.dumps({"key": key, "space": SPACE, "raw": [[b(x) for x in c[1:4]] for c in raw],
                                                     "files": [[b(x) for x in c[1:3]] for c in files]}))
    (tmp_path / "run.ps1").write_text(RUN_PS)
    try:
        r = subprocess.run([exe, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(tmp_path / "run.ps1"), "-Folder", str(tmp_path)],
                           capture_output=True, text=True, timeout=300, stdin=subprocess.DEVNULL)
    except OSError as e:        # the Store's alias for PowerShell 7 doesn't start everywhere
        pytest.skip(f"{exe} doesn't start here: {e}")
    want = [(f"raw {int(c[4])}", c[0]) for c in raw] + [(f"file {int(c[3])}", c[0]) for c in files] + [("exe 0", "no ssh-keygen")]
    got = r.stdout.split("\n")[:-1]
    assert len(got) == len(want), r.stdout + r.stderr
    assert [what for (line, what), g in zip(want, got) if g.strip() != line] == []


def test_the_installers_only_check_themselves_without_ssh_keygen():
    ps = PS1[PS1.index("function Get-VerifiedManifest {"):PS1.index("function Load-Manifest {")]
    assert ps.index("if (-not (Can-SshVerify $verifier)) {") < ps.index("Assert-SshSignature") < ps.index("-Y verify")
