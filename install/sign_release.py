"""Signs a release folder (OUT/dl of tools/release.py) with Cinder's release key, by hand.

    python install/sign_release.py key-check                   is it the right private key? Signs and stores nothing
    python install/sign_release.py look FOLDER                  is it whole? Prints what it is and its code, for after the tests
    python install/sign_release.py sign FOLDER --tested CODE    says what it is, and signs it if it is still the folder with that code
    python install/sign_release.py check FOLDER --tested CODE   is it that folder, and signed with Cinder's key?
    python install/sign_release.py pin PUBLIC_KEY_FILE          writes a public key into the launcher and installers

`sign` takes the private key (OpenSSH's format, without a passphrase) from the clipboard or from what is
pasted, shows nothing of it and writes it nowhere. It has to be the other half of the public key that the
launcher and both installers know. What it signs are manifest.json and manifest.txt: they hold the size and
SHA-256 of every file. docs/maintaining.md, "Signing a release", has the order of the steps.

Before it asks for the key it looks at the release that FOLDER takes the place of: the one that is online at /dl, or at
/dl/linux for a Linux release (--online: at a copy of it). It stops when a system that can be installed from there is
missing in FOLDER. --drop SYSTEM is for when that is meant.
"""
import argparse
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "install"), str(ROOT / "launcher"), str(ROOT / "patcher")]
import dl_page  # noqa: E402
import ed25519  # noqa: E402
import make_manifest  # noqa: E402
import updater  # noqa: E402

PINS = {"launcher/updater.py": "RELEASE_KEY", "install/install.ps1": "$ReleaseKey",
        "install/install.sh": "release_key"}
SIGNED = {"manifest.json": b"cinder-release-json", "manifest.txt": b"cinder-release-text"}   # and what each is signed as
SUMS = "SHA256SUMS"
BEGIN, END = "-----BEGIN OPENSSH PRIVATE KEY-----", "-----END OPENSSH PRIVATE KEY-----"   # private-check: ok, only the first line of such a file, no key
MAX_KEY = 4096   # characters; an Ed25519 key has about 400


# ---- the public key in the three programs that check

def pin_in(source, var):
    match = re.search(r"^" + re.escape(var) + r" *= *'([^'\r\n]*)'", source, re.M)
    if not match:
        raise ValueError("no release key in it")
    return match


def pins(root, replacement=None):
    keys = set()
    for name, var in PINS.items():
        path = root / name
        source = path.read_bytes().decode("utf-8")
        match = pin_in(source, var)
        keys.add(match[1])
        if replacement:
            path.write_bytes((source[:match.start(1)] + replacement + source[match.end(1):]).encode())
    if len(keys) != 1:
        raise ValueError("the launcher and installer release keys differ")
    return keys.pop()


def pin(root, public):
    fields = public.read_text().split()
    if len(fields) < 2 or fields[0] != "ssh-ed25519" or not re.fullmatch(r"[a-zA-Z0-9+/]+=*", fields[1]):
        raise ValueError("expected an Ed25519 OpenSSH public key")
    subprocess.run(["ssh-keygen", "-lf", str(public)], check=True)
    pins(root)
    pins(root, " ".join(fields[:2]))


# ---- the folder

def look(root, folder):
    """The folder's code: the SHA-256 of its SHA256SUMS. ValueError unless every file is there, unchanged and
    listed in it, both manifests say the same about them, and the programs in it know this checkout's key."""
    return examine(root, folder)[0]


def examine(root, folder):
    """look's code, and the bytes of both manifests that were checked for it."""
    folder = Path(folder)
    if not (folder / SUMS).is_file():
        raise ValueError(f"{folder} is not a release folder (it has no {SUMS})")
    raw = (folder / SUMS).read_bytes()
    listed = {}
    for line in raw.decode("utf-8").splitlines():
        sha, name = line[:64], line[66:]
        if not re.fullmatch(r"[0-9a-f]{64}", sha) or line[64:66] != "  " or not name or name in listed:
            raise ValueError(f"{SUMS} has a line that is no checksum")
        listed[name] = sha
    there = set()
    for base, folders, files in os.walk(folder):
        for name in folders + files:
            path = os.path.join(base, name)
            if os.path.islink(path) or getattr(os.path, "isjunction", lambda p: False)(path):
                raise ValueError(f"{name} is a link")
        there |= {os.path.relpath(os.path.join(base, name), folder).replace(os.sep, "/") for name in files}
    there -= {SUMS} | {name + ".sig" for name in SIGNED}
    if there != set(listed):
        raise ValueError(f"other files than {SUMS} lists: {', '.join(sorted(there ^ set(listed)))}")
    manifests = {name: (folder / name).read_bytes() for name in SIGNED}
    for name, sha in listed.items():
        if (hashlib.sha256(manifests[name]).hexdigest() if name in manifests else make_manifest.sha256_file(folder / name)) != sha:
            raise ValueError(f"{name} was changed")

    m = json.loads(manifests["manifest.json"].decode("utf-8"))
    if manifests["manifest.txt"] != make_manifest.manifest_text(m).encode("utf-8"):
        raise ValueError("manifest.txt and manifest.json don't say the same")
    for f in m["files"]:
        if listed.get(f["url"]) != f["sha256"] or (folder / f["url"]).stat().st_size != f["size"]:
            raise ValueError(f"the manifest is not about this {f['name']}")

    key = pins(root)
    if not key:
        raise ValueError("no release key: pin a public key before the release is built")
    for name, var in PINS.items():
        if name.startswith("install/") and pin_in((folder / os.path.basename(name)).read_bytes().decode("utf-8"), var)[1] != key:
            raise ValueError(f"{os.path.basename(name)} in it knows another key than this checkout")
    for f in m["files"]:
        if f["role"] == "bundle":
            with tarfile.open(folder / f["url"]) as t:
                source = t.extractfile("patcher/updater.py").read().decode("utf-8")
            if pin_in(source, "RELEASE_KEY")[1] != key:
                raise ValueError(f"the updater in {f['name']} knows another key than this checkout")
    return hashlib.sha256(raw).hexdigest(), manifests


def same(root, folder, tested):
    """The bytes of both manifests, once the folder is the one that was tested."""
    code, manifests = examine(root, folder)
    if code != tested.strip().lower():
        raise ValueError(f"this is a whole release, but not the one that was tested (its code is {code})")
    return manifests


def about(manifests):
    """What the folder is, in lines for the person who signs it: from the bytes that get signed."""
    m = json.loads(manifests["manifest.json"].decode("utf-8"))
    lines = [f"Cinder {m['version']}, build {m['build']}, for {', '.join(m['systems'])}, released {m['released']}",
             *(f"  {f['sha256']}  {f['url']} ({f['os']}-{f['arch']}, {f['role']}, {f['size']} bytes)" for f in m["files"])]
    return "\n".join("".join(c if c.isprintable() else ascii(c)[1:-1] for c in line) for line in lines)


# ---- the release that is online

def online_manifest(where, opener=updater.open_url):
    """The manifest at this address, or in this folder with a copy of what is there. None when the address has no
    release yet. ValueError when nobody can tell."""
    try:
        if str(where).lower().startswith("https://"):
            return updater.read_manifest(str(where).rstrip("/"), opener)[0]
        return json.loads((Path(where) / "manifest.json").read_bytes().decode("utf-8"))
    except (OSError, ValueError, http.client.HTTPException) as e:
        if isinstance(e, urllib.error.HTTPError) and e.code == 404 and str(e.url).endswith("/manifest.json"):   # (not its signature)
            return None
        raise ValueError(f"could not read which release is online ({where}: {e})") from e


def left_out(new, online, drop=()):
    """What this release would do to people when it takes the place of the one that is online: a line for each system
    that can be installed from there and not from here. drop: the ones that are meant to go."""
    if dl_page.for_linux(new) != dl_page.for_linux(online):
        kinds = "Windows and macOS", "Linux"
        return [f"the release that is online there, Cinder {online['version']}, is the one for {kinds[dl_page.for_linux(online)]}, and this one is for "
                f"{kinds[dl_page.for_linux(new)]}. Either this is the wrong address or copy, or somebody uploaded a release to the wrong "
                "folder: then put the right one back first (docs/maintaining.md)"]
    def whole(m):
        roles = {}
        for f in m["files"]:
            roles.setdefault(f"{f['os']}-{f['arch']}", set()).add(f["role"])
        return {s for s, there in roles.items() if s in make_manifest.OS_ARCHES and dl_page.NEEDED[s.split("-")[0]] <= there}
    return [f"{s}: Cinder {online['version']}, which is online, has the files for it, and this release doesn't. Everybody with "
            "Cinder on such a system would be offered an update that fails, and new installs there would stop with \"not available "
            f"yet\". Add the files, or say --drop {s} if that is meant"
            for s in sorted(whole(online) - whole(new) - set(drop))]


def belongs(folder):
    """The address that this folder is uploaded to."""
    return dl_page.address(json.loads((Path(folder) / "manifest.json").read_bytes().decode("utf-8")))


def keeps_every_system(folder, where=None, drop=()):
    """ValueError when the folder would take a system away that is online. where: not at the address the folder is for."""
    new = json.loads((Path(folder) / "manifest.json").read_bytes().decode("utf-8"))
    try:
        online = online_manifest(where or dl_page.address(new))
    except ValueError as e:
        raise ValueError(f"{e}. Without a connection, say --online FOLDER with a copy of what is online") from e
    if not online:
        print(f"There is no release at {where or dl_page.address(new)} yet, so this one takes nothing away.")
    lost = online and left_out(new, online, drop)
    if lost:
        raise ValueError(". ".join(lost))


# ---- the private key

def _hidden_line(prompt):
    """What is typed or pasted until Enter, or a whole key of several lines. Nothing is shown, and nothing of
    it stays behind for the shell, which would run it and keep it in its history."""
    print(prompt, end="", flush=True)
    text = ""

    def whole():
        return text.endswith(("\r", "\n")) and (BEGIN not in text or END in text)
    try:
        if os.name == "nt":
            import msvcrt
            try:
                while not whole() and len(text) < MAX_KEY:
                    c = msvcrt.getwch()
                    if c == "\x03":
                        raise KeyboardInterrupt
                    text = text[:-1] if c == "\b" else text + c
            finally:
                quiet = time.monotonic() + 0.3
                while time.monotonic() < quiet:
                    if msvcrt.kbhit():
                        msvcrt.getwch()
                        quiet = time.monotonic() + 0.3
                    else:
                        time.sleep(0.01)
        else:
            import termios
            with open("/dev/tty", encoding="utf-8", errors="replace") as tty:
                before = termios.tcgetattr(tty)
                silent = before[:3] + [before[3] & ~termios.ECHO] + before[4:]
                termios.tcsetattr(tty, termios.TCSAFLUSH, silent)
                try:
                    while not whole() and len(text) < MAX_KEY:
                        line = tty.readline()
                        if not line:
                            break
                        text += line
                finally:
                    time.sleep(0.3)
                    termios.tcsetattr(tty, termios.TCSAFLUSH, before)   # (drops what was not read)
    finally:
        print()
    return text.strip()


def _clipboard():
    """The text in the clipboard, which is emptied."""
    try:
        import tkinter
        window = tkinter.Tk()
    except Exception:                                  # noqa: BLE001  (no tkinter, no screen)
        raise ValueError("the clipboard can't be read here: paste the key instead") from None
    try:
        window.withdraw()
        text = window.clipboard_get()
        if BEGIN in text:
            window.clipboard_clear()
            window.update()
        return text
    except tkinter.TclError:
        return ""
    finally:
        window.destroy()


def ask():
    text = _hidden_line("Copy the private release key, then press Enter here (or paste it; nothing is shown): ")
    return text or _clipboard()


def seed_of(text):
    """The 32-byte seed in an OpenSSH private key. The error never says anything of the key."""
    bad = ValueError("that is no private key in OpenSSH's format (it begins with " + BEGIN + ")")
    text = text.strip()
    if not text.startswith(BEGIN) or not text.endswith(END):
        raise bad
    try:
        blob = base64.b64decode("".join(text[len(BEGIN):-len(END)].split()), validate=True)
        if not blob.startswith(b"openssh-key-v1\0"):
            raise bad
        cipher, _, _, rest = _take(blob[15:], 3)
        if cipher != b"none":
            raise ValueError("this key has a passphrase, which this program can't open")
        if rest[:4] != b"\0\0\0\1":
            raise bad
        public, private, _ = _take(rest[4:], 2)
        if private[:4] != private[4:8]:
            raise bad
        kind, again, secret, _ = _take(private[8:], 3)
        if kind != b"ssh-ed25519" or len(secret) != 64 or secret[32:] != again:
            raise ValueError("not an Ed25519 key")
        if ed25519.public_key(secret[:32]) != again or updater._ssh_strings(public, 2) != [kind, again]:
            raise bad
    except ValueError as e:
        raise (e if "key" in str(e) else bad) from None
    return secret[:32]


def _take(blob, count):
    """count length-prefixed fields, then the rest."""
    out = []
    for _ in range(count):
        n = int.from_bytes(blob[:4], "big")
        if len(blob) < 4 + n:
            raise ValueError
        out.append(blob[4:4 + n])
        blob = blob[4 + n:]
    return out + [blob]


# ---- signing

def signature(seed, data, namespace):
    """What `ssh-keygen -Y sign -n NAMESPACE` makes of data (OpenSSH's PROTOCOL.sshsig)."""
    string, kind = updater._ssh_string, b"ssh-ed25519"
    about = string(namespace) + string(b"") + string(b"sha512")
    raw = ed25519.sign(seed, b"SSHSIG" + about + string(hashlib.sha512(data).digest()))
    blob = b"SSHSIG\0\0\0\1" + string(string(kind) + string(ed25519.public_key(seed))) + about + string(string(kind) + string(raw))
    text = base64.b64encode(blob).decode()
    lines = [text[i:i + 70] for i in range(0, len(text), 70)]
    return "\n".join(["-----BEGIN SSH SIGNATURE-----", *lines, "-----END SSH SIGNATURE-----", ""]).encode()


def verify(key, data, sig, namespace):
    """ValueError unless sig is key's: checked by the launcher's own code, and by OpenSSH where it is there."""
    updater.verify_manifest(data, sig, namespace, key=key)
    program = shutil.which("ssh-keygen")
    if not program:
        return
    with tempfile.TemporaryDirectory() as tmp:         # (public things only)
        allowed, file = Path(tmp) / "allowed", Path(tmp) / "sig"
        allowed.write_text(f"cinder {key}\n", encoding="ascii")
        file.write_bytes(sig)
        r = subprocess.run([program, "-Y", "verify", "-I", "cinder", "-f", str(allowed), "-n", namespace.decode(),
                            "-s", str(file)], input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if r.returncode:
        raise ValueError("OpenSSH doesn't accept the signature")


def compare(seed, key):
    if updater._ssh_string(b"ssh-ed25519") + updater._ssh_string(ed25519.public_key(seed)) != base64.b64decode(key.split()[1]):
        raise ValueError("this is not Cinder's release key")


def write_signatures(folder, seed, key, manifests=None):
    """manifest.json.sig and manifest.txt.sig, once both are checked. manifests: their bytes, if not what is there now."""
    compare(seed, key)
    done = {}
    for name, namespace in SIGNED.items():
        data = manifests[name] if manifests else (folder / name).read_bytes()
        done[name + ".sig"] = signature(seed, data, namespace)
        verify(key, data, done[name + ".sig"], namespace)
    for name, sig in done.items():
        new = folder / (name + ".new")
        new.write_bytes(sig)
        os.replace(new, folder / name)


def check(root, folder, tested):
    same(root, folder, tested)
    for name, namespace in SIGNED.items():
        if not (folder / (name + ".sig")).is_file():
            raise ValueError(f"{name} is not signed")
        verify(pins(root), (folder / name).read_bytes(), (folder / (name + ".sig")).read_bytes(), namespace)


def key_check(root, ask=ask):
    key = pins(root)
    if not key:
        raise ValueError("no release key: pin a public key first")
    compare(seed_of(ask()), key)


def sign(root, folder, tested, ask=ask):
    manifests = same(root, folder, tested)
    print(f"{about(manifests)}\nThe folder is exactly the one that was tested.")
    seed = seed_of(ask())
    try:
        manifests = same(root, folder, tested)         # again: somebody may have changed it in the meantime
        try:
            write_signatures(folder, seed, pins(root), manifests)
            check(root, folder, tested)
        except BaseException as e:                     # nothing signed stays behind
            left = []
            for name in [name + end for name in SIGNED for end in (".sig", ".sig.new")]:
                try:
                    (folder / name).unlink(missing_ok=True)
                except OSError:                        # the others still have to go
                    left.append(name)
            if left:
                raise ValueError(f"{e or 'cancelled'}. Delete {' and '.join(left)} by hand, it could not be removed") from e
            raise
    finally:
        del seed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    cmd = parser.add_subparsers(dest="action", required=True)
    cmd.add_parser("pin", help="write a public key into the launcher and both installers").add_argument("public", type=Path)
    cmd.add_parser("key-check", help="ask for the private key and say whether it is Cinder's. Signs and stores nothing")
    for action, what in (("look", "check a folder, print what it is and its code"), ("sign", "sign a tested folder"),
                         ("check", "check a signed folder")):
        p = cmd.add_parser(action, help=what)
        p.add_argument("folder", type=Path)
        if action != "look":
            p.add_argument("--tested", required=True, metavar="CODE", help="what `look` printed for the tested folder")
        if action == "sign":
            p.add_argument("--online", metavar="WHERE", help="the release that this one replaces: an address, or "
                           f"a folder with a copy of it (default: {dl_page.BASE}, or {dl_page.LINUX_BASE} for a Linux release)")
            p.add_argument("--drop", metavar="SYSTEM", action="append", default=[], choices=make_manifest.OS_ARCHES,
                           help="sign although this system can be installed now and not from this release (such as windows-x86_64)")
    a = parser.parse_args(argv)
    try:
        if a.action == "pin":
            pin(ROOT, a.public)
        elif a.action == "key-check":
            key_check(ROOT)
            print("ALL GOOD: that is Cinder's release key. Nothing was signed or stored.")
        elif a.action == "look":
            code, manifests = examine(ROOT, a.folder)
            print(f"{about(manifests)}\nThe folder is whole. Its code: {code}")
        elif a.action == "sign":
            same(ROOT, a.folder, a.tested)
            keeps_every_system(a.folder, a.online, a.drop)
            sign(ROOT, a.folder, a.tested)
            print(f"ALL GOOD: signed with Cinder's release key, and checked. It belongs at {belongs(a.folder)}.")
        else:
            check(ROOT, a.folder, a.tested)
            print(f"ALL GOOD: the tested release, signed with Cinder's release key. It belongs at {belongs(a.folder)}.")
    except KeyboardInterrupt:
        print("\nSTOP: cancelled. Nothing was signed.")
        return 1
    except (ValueError, KeyError, OSError, subprocess.SubprocessError, tarfile.TarError) as e:
        print(f"STOP: {e}.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
