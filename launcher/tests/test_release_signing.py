"""Signing a release folder by hand (install/sign_release.py). Made-up keys and a made-up release in a
temporary folder: nothing real is signed, asked for or downloaded."""
import base64
import email.message
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import types
import urllib.error

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "install"), str(ROOT / "launcher"), str(ROOT / "patcher")]
import dl_page  # noqa: E402
import ed25519  # noqa: E402
import make_manifest  # noqa: E402
import sign_release as S  # noqa: E402
import updater  # noqa: E402

string = updater._ssh_string


def key_text(seed, cipher=b"none"):
    """An OpenSSH private key, as `ssh-keygen -t ed25519` writes it."""
    public = ed25519.public_key(seed)
    inner = b"\1\2\3\4" * 2 + string(b"ssh-ed25519") + string(public) + string(seed + public) + string(b"test")
    inner += bytes(range(1, 9))[:-len(inner) % 8]
    blob = (b"openssh-key-v1\0" + string(cipher) + string(b"none") + string(b"") + b"\0\0\0\1"
            + string(string(b"ssh-ed25519") + string(public)) + string(inner))
    return f"{S.BEGIN}\n{base64.encodebytes(blob).decode()}{S.END}\n"


def public_line(seed):
    return "ssh-ed25519 " + base64.b64encode(string(b"ssh-ed25519") + string(ed25519.public_key(seed))).decode()


@pytest.fixture
def release(tmp_path, monkeypatch):
    """A checkout with a made-up key, and the release folder make_manifest.py makes there."""
    root, seed = tmp_path / "checkout", os.urandom(32)
    shutil.copytree(ROOT / "install", root / "install", ignore=shutil.ignore_patterns("tests", "__pycache__"))
    (root / "launcher").mkdir()
    shutil.copyfile(ROOT / "launcher" / "updater.py", root / "launcher" / "updater.py")
    S.pins(root, public_line(seed))
    assert S.pins(root) == public_line(seed)
    monkeypatch.setattr(make_manifest, "HERE", str(root / "install"))
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "cindercore-windows-x86_64.dll").write_bytes(b"MZ made up")
    with tarfile.open(dist / "cinder-linux-x86_64.tar.gz", "w:gz") as t:
        t.add(root / "launcher" / "updater.py", "patcher/updater.py")
    folder = tmp_path / "dl"
    make_manifest.make(str(dist), str(folder), str(root / "install" / "compat.json"), version="1.0.0", build="1.0.0+abc")
    return types.SimpleNamespace(root=root, folder=folder, seed=seed, key=public_line(seed))


def sums_again(folder):
    """SHA256SUMS as somebody who changed a file would write it."""
    path = folder / S.SUMS
    names = [line[66:] for line in path.read_text(encoding="utf-8").splitlines()]
    path.write_bytes("".join(f"{make_manifest.sha256_file(folder / n)}  {n}\n" for n in names).encode())


def unsigned(folder):
    return not list(folder.rglob("*.sig*"))


def never():
    pytest.fail("asked for the key")


def test_a_tested_folder_is_signed_and_the_launcher_takes_it(release, monkeypatch):
    r = release
    code = S.look(r.root, r.folder)
    before = {p: p.read_bytes() for p in r.folder.rglob("*") if p.is_file()}
    with pytest.raises(ValueError, match="is not signed"):
        S.check(r.root, r.folder, code)
    S.sign(r.root, r.folder, code, ask=lambda: key_text(r.seed))
    S.check(r.root, r.folder, code)
    after = {p: p.read_bytes() for p in r.folder.rglob("*") if p.is_file()}
    assert {p.name for p in set(after) - set(before)} == {"manifest.json.sig", "manifest.txt.sig"}
    assert all(after[p] == before[p] for p in before)
    assert not any(base64.b64encode(r.seed)[:40] in data or r.seed in data for data in after.values())

    monkeypatch.setattr(updater, "RELEASE_KEY", r.key)
    m, _ = updater.read_manifest("https://example.test", lambda url: (
        io.BytesIO((r.folder / url.split("/")[-1]).read_bytes()), url))
    assert m["version"] == "1.0.0"


@pytest.mark.parametrize("local", ["", "1"])
@pytest.mark.parametrize("key", ["", None])
def test_an_unsigned_release_from_a_server_never_counts(monkeypatch, local, key):
    """Not in a build without a key either, nor where local folders are allowed for tests."""
    monkeypatch.setenv("CINDER_ALLOW_LOCAL", local)
    if key is not None:
        monkeypatch.setattr(updater, "RELEASE_KEY", key)

    def server(url):
        return io.BytesIO(b"nothing" if url.endswith(".sig") else b'{"schema":1,"name":"cinder","version":"9.0.0"}'), url
    for base in ("https://example.test", "HTTPS://example.test/dl/"):
        with pytest.raises(ValueError, match="sign"):
            updater.read_manifest(base, server)


@pytest.mark.skipif(not shutil.which("ssh-keygen"), reason="no OpenSSH here")
def test_the_signature_is_what_openssh_makes(tmp_path):
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(tmp_path / "test")], check=True)
    seed = S.seed_of((tmp_path / "test").read_text())
    assert public_line(seed) == " ".join((tmp_path / "test.pub").read_text().split()[:2])
    theirs = subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(tmp_path / "test"), "-n", "cinder-release-json"],
                            input=b"made up\n", capture_output=True, check=True).stdout
    assert S.signature(seed, b"made up\n", b"cinder-release-json").split() == theirs.split()


@pytest.mark.parametrize("change", ["changed", "extra", "missing", "another release", "manifest.txt", "size", "script key", "bundle key"])
def test_another_folder_than_the_tested_one_is_refused_before_the_key_is_asked_for(release, change):
    r = release
    code, other = S.look(r.root, r.folder), public_line(os.urandom(32)).encode()
    dll = r.folder / "1.0.0" / "cindercore-windows-x86_64.dll"
    if change == "changed":
        dll.write_bytes(b"MZ made uq")
    elif change == "extra":
        (r.folder / "1.0.0" / "more.dll").write_bytes(b"MZ")
    elif change == "missing":
        dll.unlink()
    elif change == "another release":       # whole in itself, so only the code tells
        path = r.folder / "manifest.json"
        path.write_bytes(path.read_bytes() + b"\n")
        sums_again(r.folder)
        assert S.look(r.root, r.folder) != code
    elif change == "manifest.txt":
        path = r.folder / "manifest.txt"
        path.write_bytes(path.read_bytes().replace(b"1.0.0+abc", b"1.0.0+abd"))
        sums_again(r.folder)
        code = hashlib.sha256((r.folder / S.SUMS).read_bytes()).hexdigest()
    elif change == "size":
        dll.write_bytes(b"MZ another one")
        sums_again(r.folder)
        code = hashlib.sha256((r.folder / S.SUMS).read_bytes()).hexdigest()
    else:                                    # built with another key than the one this checkout has
        for name, var in S.PINS.items():
            path = r.root / name
            path.write_bytes(path.read_bytes().replace(r.key.encode(), other))
        if change == "bundle key":           # (the scripts are looked at first)
            for name in ("install.sh", "install.ps1"):
                path = r.folder / name
                path.write_bytes(path.read_bytes().replace(r.key.encode(), other))
            sums_again(r.folder)
            for name in ("manifest.json", "manifest.txt"):
                path = r.folder / name
                text = path.read_bytes()
                for script in ("install.sh", "install.ps1"):
                    was = hashlib.sha256((r.folder / script).read_bytes().replace(other, r.key.encode())).hexdigest()
                    text = text.replace(was.encode(), make_manifest.sha256_file(r.folder / script).encode())
                path.write_bytes(text)
            sums_again(r.folder)
            code = hashlib.sha256((r.folder / S.SUMS).read_bytes()).hexdigest()
    want = {"changed": "was changed", "extra": "other files", "missing": "other files", "another release": "not the one that was tested",
            "manifest.txt": "don't say the same", "size": "not about this", "script key": "install.*another key", "bundle key": "updater in .*another key"}
    with pytest.raises(ValueError, match=want[change]):
        S.sign(r.root, r.folder, code, ask=never)
    assert unsigned(r.folder)


def test_nothing_is_signed_before_there_is_a_public_key(release):
    r = release
    code = S.look(r.root, r.folder)
    for name in S.PINS:
        path = r.root / name
        path.write_bytes(path.read_bytes().replace(r.key.encode(), b""))
    with pytest.raises(ValueError, match="pin a public key"):
        S.sign(r.root, r.folder, code, ask=never)


def test_a_key_that_is_not_cinders_signs_nothing(release):
    r = release
    code, stranger = S.look(r.root, r.folder), os.urandom(32)
    good = key_text(r.seed)
    for text, why in [(key_text(stranger), "not Cinder's release key"), (key_text(r.seed, b"aes256-ctr"), "passphrase"),
                      ("", "OpenSSH's format"), ("a password", "OpenSSH's format"), (public_line(r.seed), "OpenSSH's format"),
                      (good[:150], "OpenSSH's format"), (good.replace(S.END, ""), "OpenSSH's format"),
                      (good.replace("A", "B", 1), "OpenSSH's format"), (S.BEGIN + S.END, "OpenSSH's format")]:
        with pytest.raises(ValueError, match=why) as e:
            S.sign(r.root, r.folder, code, ask=lambda text=text: text)
        assert "a password" not in str(e.value) and good.split("\n")[2] not in str(e.value)
        assert unsigned(r.folder)


@pytest.mark.parametrize("change", ["manifest.json", "vpcore", "another release"])
def test_a_folder_that_changes_while_the_key_is_asked_for_is_not_signed(release, change):
    r = release
    code = S.look(r.root, r.folder)

    def ask():
        path = next(r.folder.rglob("cindercore*")) if change == "vpcore" else r.folder / "manifest.json"
        path.write_bytes(path.read_bytes() + b" ")
        if change == "another release":
            sums_again(r.folder)
        return key_text(r.seed)
    with pytest.raises(ValueError, match="not the one that was tested" if change == "another release" else "was changed"):
        S.sign(r.root, r.folder, code, ask=ask)
    assert unsigned(r.folder)


@pytest.mark.parametrize("when", ["signature", "check"])
def test_a_folder_that_changes_while_it_is_signed_keeps_no_signature(release, monkeypatch, when):
    """What is signed are the bytes that were checked, never what is there by then."""
    r = release
    code, path = S.look(r.root, r.folder), r.folder / "manifest.json"
    checked, signed, real = path.read_bytes(), [], getattr(S, when)

    def changed(*args):
        if when == "signature":
            signed.append(args[1])
        else:
            assert (r.folder / "manifest.json.sig").is_file()
            updater.verify_manifest(checked, (r.folder / "manifest.json.sig").read_bytes(), key=r.key)
        path.write_bytes(checked.replace(b"1.0.0+abc", b"1.0.0+bad"))
        return real(*args)
    monkeypatch.setattr(S, when, changed)
    with pytest.raises(ValueError, match="manifest.json was changed"):
        S.sign(r.root, r.folder, code, ask=lambda: key_text(r.seed))
    assert when == "check" or signed[0] == checked
    assert unsigned(r.folder)


def test_a_signature_that_can_not_be_deleted_keeps_no_other(release, monkeypatch):
    r = release
    code, real = S.look(r.root, r.folder), Path.unlink

    def unlink(path, *args, **kw):
        if path.name == "manifest.json.sig":
            raise PermissionError("in use")
        return real(path, *args, **kw)

    def changed(*args):
        raise ValueError("vpcore was changed")
    monkeypatch.setattr(S, "check", changed)
    monkeypatch.setattr(Path, "unlink", unlink)
    with pytest.raises(ValueError, match="vpcore was changed. Delete manifest.json.sig by hand"):
        S.sign(r.root, r.folder, code, ask=lambda: key_text(r.seed))
    assert [p.name for p in r.folder.rglob("*.sig*")] == ["manifest.json.sig"]


def test_a_damaged_signature_is_noticed(release):
    r = release
    code = S.look(r.root, r.folder)
    S.write_signatures(r.folder, r.seed, r.key)
    shutil.copyfile(r.folder / "manifest.txt.sig", r.folder / "manifest.json.sig")
    with pytest.raises(ValueError, match="signature"):
        S.check(r.root, r.folder, code)


def release_of(version, *names):
    """A manifest with these files, as far as whoever looks at it needs them."""
    files = [dict(zip(("os", "arch", "role"), make_manifest.classify(n)), name=n) for n in names]
    return {"schema": 1, "name": "cinder", "version": version, "files": files + [{"os": "any", "arch": "any", "role": "script", "name": "install.sh"}]}


WINDOWS = ("cinder-windows-x86_64.zip", "cindercore-windows-x86_64.dll")
LINUX, MAC = "cinder-linux-x86_64.tar.gz", "CinderInstaller-macos-arm64.zip"


def test_a_system_that_would_be_left_out():
    online = release_of("1.0.0", *WINDOWS, "CinderInstaller-windows-x86_64.exe")
    [said] = S.left_out(release_of("1.1.0", MAC), online)
    assert said.startswith("windows-x86_64: Cinder 1.0.0, which is online, has the files for it, and this release doesn't.")
    assert "offered an update that fails" in said and "--drop windows-x86_64" in said
    assert len(S.left_out(release_of("1.1.0", LINUX, WINDOWS[0]), online)) == 1         # half of what an install needs
    assert S.left_out(release_of("1.1.0", MAC), online, ["windows-x86_64"]) == []
    assert len(S.left_out(release_of("1.1.0", MAC), online, ["linux-x86_64"])) == 1    # another one was meant
    assert S.left_out(release_of("1.1.0", LINUX, *WINDOWS), online) == []               # one more, and no window for it
    assert S.left_out(release_of("1.1.0", MAC), release_of("1.0.0", WINDOWS[0])) == []    # nobody could install that one
    assert dl_page.address(release_of("1.1.0", LINUX)) == "https://cinder.inimi.dev/dl/linux"
    assert {dl_page.address(release_of("1.1.0", *names)) for names in (WINDOWS, (MAC,), (*WINDOWS, LINUX))} == {"https://cinder.inimi.dev/dl"}
    assert [x.split(":")[0] for x in S.left_out(release_of("1.2.0", *WINDOWS), release_of("1.1.0", *WINDOWS, LINUX, MAC))] == ["linux-x86_64", "macos-arm64"]


def test_a_release_at_the_wrong_address():
    """One folder too high in the upload, or the wrong copy: --drop is not the answer to that."""
    windows, linux = release_of("1.1.0", *WINDOWS), release_of("1.1.1", LINUX)
    for new, online, says in ((windows, linux, "Cinder 1.1.1, is the one for Linux, and this one is for Windows and macOS"),
                              (linux, windows, "Cinder 1.1.0, is the one for Windows and macOS, and this one is for Linux")):
        [said] = S.left_out(new, online, ["windows-x86_64", "linux-x86_64"])
        assert says in said and "--drop" not in said


def test_what_is_online(tmp_path, monkeypatch):
    seed = os.urandom(32)
    data = json.dumps(release_of("1.0.0", *WINDOWS)).encode()
    web: dict = {"manifest.json": data, "manifest.json.sig": S.signature(seed, data, b"cinder-release-json")}

    def server(url):
        name = url.rpartition("/")[2]
        if name not in web:
            raise urllib.error.HTTPError(url, 404, "Not Found", email.message.Message(), None)
        if isinstance(web[name], Exception):
            raise web[name]
        return io.BytesIO(web[name]), url
    monkeypatch.setattr(updater, "RELEASE_KEY", public_line(seed))
    assert (S.online_manifest("https://example.test/dl/", server) or {})["version"] == "1.0.0"
    signature = web.pop("manifest.json.sig")
    with pytest.raises(ValueError, match="could not read which release is online"):     # there is one, and it can't be trusted
        S.online_manifest("https://example.test/dl", server)
    web = {"manifest.json.sig": signature}
    assert S.online_manifest("https://example.test/dl", server) is None                 # the first release there
    web["manifest.json"] = urllib.error.URLError("no route")
    with pytest.raises(ValueError, match="could not read .*no route"):
        S.online_manifest("https://example.test/dl", server)
    with pytest.raises(ValueError, match="could not read"):                             # a copy has to have one
        S.online_manifest(tmp_path)
    (tmp_path / "manifest.json").write_bytes(data)
    assert (S.online_manifest(tmp_path) or {})["version"] == "1.0.0"


def test_a_folder_that_would_take_a_system_away_is_not_signed(release, tmp_path, monkeypatch, capsys):
    """The /dl folder can go online without a draft, so the signing asks too."""
    r, online = release, tmp_path / "online"
    online.mkdir()
    (online / "manifest.json").write_text(json.dumps(release_of("0.9.0", *WINDOWS, LINUX)), encoding="utf-8")
    monkeypatch.setattr(S, "ROOT", r.root)
    monkeypatch.setattr(S.sign, "__defaults__", (never,))
    sign = ["sign", str(r.folder), "--tested", S.look(r.root, r.folder), "--online"]
    assert S.main([*sign, str(online)]) == 1            # (the made-up release has half of the Windows files)
    said = capsys.readouterr().out
    assert said.startswith("STOP: windows-x86_64: Cinder 0.9.0, which is online,") and "linux" not in said and unsigned(r.folder)
    assert S.main([*sign, str(tmp_path / "nothing")]) == 1
    assert "say --online FOLDER with a copy of what is online" in capsys.readouterr().out and unsigned(r.folder)
    monkeypatch.setattr(S.sign, "__defaults__", (lambda: key_text(r.seed),))
    assert S.main([*sign, str(online), "--drop", "windows-x86_64"]) == 0
    assert capsys.readouterr().out.splitlines()[-1].startswith("ALL GOOD: signed")


def test_the_command_says_what_happened_and_never_the_key(release, monkeypatch, capsys):
    r = release
    monkeypatch.setattr(S, "ROOT", r.root)
    monkeypatch.setattr(S.sign, "__defaults__", (lambda: key_text(r.seed),))
    assert S.main(["look", str(r.folder)]) == 0
    looked = capsys.readouterr().out
    code = looked.split()[-1]
    asked = []
    monkeypatch.setattr(S, "online_manifest", lambda where: asked.append(where))
    assert S.main(["sign", str(r.folder), "--tested", "0" * 64]) == 1
    assert capsys.readouterr().out.startswith("STOP: ") and unsigned(r.folder)
    assert S.main(["sign", str(r.folder), "--tested", code]) == 0
    out = capsys.readouterr()
    assert out.out.startswith("There is no release at https://cinder.inimi.dev/dl yet")     # (said, not only passed over)
    assert out.out.splitlines()[-1].startswith("ALL GOOD: signed") and not out.err
    # both say which release it is, and each file that the signature is for
    m = json.loads((r.folder / "manifest.json").read_bytes())
    for said in (looked, out.out):
        assert f"Cinder 1.0.0, build 1.0.0+abc, for {', '.join(m['systems'])}, released {m['released']}\n" in said
        assert all(f"  {make_manifest.sha256_file(r.folder / f['url'])}  {f['url']} (" in said for f in m["files"])
    # what stands in for a release there has files for two systems, so it is no Linux release
    assert asked == ["https://cinder.inimi.dev/dl"] and out.out.endswith(" It belongs at https://cinder.inimi.dev/dl.\n")
    assert not any(line in out.out for line in key_text(r.seed).splitlines())
    assert S.main(["check", str(r.folder), "--tested", code]) == 0
    assert capsys.readouterr().out.startswith("ALL GOOD: ")


def test_what_is_said_of_a_release_is_all_shown():
    """A character that moves the cursor is written out, so that no line can cover another one."""
    m = {"version": "1.0.0", "build": "1.0.0\x1b[2K", "systems": ["linux"], "released": "now\r", "files": []}
    assert S.about({"manifest.json": json.dumps(m).encode()}) == r"Cinder 1.0.0, build 1.0.0\x1b[2K, for linux, released now\r"


def test_a_reserved_field_that_is_not_empty_is_refused():
    """OpenSSH keeps it for later. With something in it, a signature could mean something else by then."""
    seed, data, kind = os.urandom(32), b"{}", b"ssh-ed25519"
    for reserved, good in ((b"", True), (b"x", False), (b"\0", False)):
        about = string(b"cinder-release-json") + string(reserved) + string(b"sha512")
        raw = ed25519.sign(seed, b"SSHSIG" + about + string(hashlib.sha512(data).digest()))
        blob = b"SSHSIG\0\0\0\1" + string(string(kind) + string(ed25519.public_key(seed))) + about + string(string(kind) + string(raw))
        sig = b"-----BEGIN SSH SIGNATURE-----\n" + base64.encodebytes(blob) + b"-----END SSH SIGNATURE-----\n"
        if good:
            updater.verify_manifest(data, sig, key=public_line(seed))
        else:
            with pytest.raises(ValueError, match="made for something else"):
                updater.verify_manifest(data, sig, key=public_line(seed))


def test_key_check_only_says_whether_it_is_the_right_key(release, monkeypatch, capsys):
    r = release
    monkeypatch.setattr(S, "ROOT", r.root)
    before = {p: p.read_bytes() for p in r.root.parent.rglob("*") if p.is_file()}
    for text, code in ((key_text(r.seed), 0), (key_text(os.urandom(32)), 1), ("a password", 1)):
        monkeypatch.setattr(S.key_check, "__defaults__", (lambda text=text: text,))
        assert S.main(["key-check"]) == code
        out = capsys.readouterr().out
        assert out.startswith("STOP: " if code else "ALL GOOD: ") and "a password" not in out
        assert not any(line in out for line in text.splitlines())
    assert {p: p.read_bytes() for p in r.root.parent.rglob("*") if p.is_file()} == before


@pytest.mark.skipif(os.name != "nt", reason="the Windows console")
@pytest.mark.parametrize("pasted", [True, False])
def test_nothing_that_was_pasted_is_left_for_the_shell(monkeypatch, capsys, pasted):
    """A shell would run what is left over, and keep it in its history."""
    key = key_text(os.urandom(32))
    # a whole key and what comes after it, or the lines without the first one: the first Enter ends that
    waiting = list((key if pasted else key.split("\n", 1)[1]).replace("\n", "\r") + "\rmore\r")
    monkeypatch.setitem(sys.modules, "msvcrt", types.SimpleNamespace(
        getwch=lambda: waiting.pop(0), kbhit=lambda: bool(waiting)))
    got = S._hidden_line("Key: ")
    assert not waiting
    assert (S.seed_of(got) if pasted else got) == (S.seed_of(key) if pasted else key.split("\n")[1])
    assert capsys.readouterr().out == "Key: \n"


PS_CHECK = r"""param([string]$Folder, [string]$ReleaseKey)
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2
. (Join-Path $Folder 'functions.ps1')
$script:Work = Join-Path $Folder 'work'; $CinderBaseUrl = 'https://example.test'
function Join-Url($Rel) { return Join-Path $Folder "dl\$Rel" }
function Get-Bytes($Path, $Max) { return , [IO.File]::ReadAllBytes($Path) }
function Fail($Text) { throw [System.OperationCanceledException]::new($Text) }
function Log($Text) { }
if (Test-Path -LiteralPath (Join-Path $Folder 'no-ssh')) { function Ssh-Keygen { return Join-Path $Folder 'no such program.exe' } }
$before = [Console]::InputEncoding.CodePage
try { Load-Manifest; $r = "taken $($script:Release)" } catch { $r = "refused: $($_.Exception.Message)" }
"$before $([Console]::InputEncoding.CodePage) $r"
"""


@pytest.mark.skipif(os.name != "nt", reason="install.ps1 is Windows'")
@pytest.mark.parametrize("folder", ["System32", "SysWOW64"])
@pytest.mark.parametrize("codepage", [437, 65001])
def test_install_ps1_takes_a_signed_release_in_every_console(release, tmp_path, folder, codepage):
    """.NET puts a byte order mark before what a program reads when the console is set to UTF-8, and the 32-bit
    PowerShell sees another System32."""
    r, windows = release, Path(os.environ["SystemRoot"])
    if not (windows / "System32/OpenSSH/ssh-keygen.exe").is_file():
        pytest.skip("this Windows has no ssh-keygen")
    S.write_signatures(r.folder, r.seed, r.key)
    text = (ROOT / "install/install.ps1").read_bytes().decode("utf-8")
    (tmp_path / "functions.ps1").write_text(text[text.index("function Ed-Int("):text.index("function Asset(")]
                                            + "function Check-Base { }\n", encoding="ascii")
    (tmp_path / "check.ps1").write_text(PS_CHECK, encoding="ascii")
    (tmp_path / "work").mkdir()
    exe = windows / folder / "WindowsPowerShell/v1.0/powershell.exe"

    def run():
        command = (f'chcp {codepage} >nul & "{exe}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{tmp_path / "check.ps1"}"'
                   f' -Folder "{tmp_path}" -ReleaseKey "{r.key}"')
        out = subprocess.run(f'cmd /d /s /c "{command}"', capture_output=True, timeout=120, stdin=subprocess.DEVNULL,
                             creationflags=subprocess.CREATE_NO_WINDOW)      # (a console of its own)
        return out.stdout.decode("utf-8", "replace").strip().splitlines()[-1]
    assert run() == f"{codepage} {codepage} taken 1.0.0"
    manifest = r.folder / "manifest.json"
    good = manifest.read_bytes()
    manifest.write_bytes(good + b" ")
    assert "Release signature verification failed" in run()
    manifest.write_bytes(good)
    (tmp_path / "no-ssh").touch()
    assert run() == f"{codepage} {codepage} taken 1.0.0"        # (checked by install.ps1 itself)
    manifest.write_bytes(good + b" ")
    assert "Release signature verification failed: not made for this release" in run()
