"""Fake release, fake Discord packages and a fake Discord API for the installers' --dry-run tests.

  python install/tests/make_fixtures.py [OUT]

OUT must be new or empty: nothing is ever deleted here, so a folder with anything in it is refused.
Without OUT a new temporary folder is made; the last line says where.

OUT/release        a release made by make_manifest.py from fake assets (CINDER_BASE_URL for the test)
OUT/fixtures       stand-ins for Discord's servers (CINDER_FIXTURES): <host>/<path> per URL, and
                   api/<query>.json for the latest-build API
OUT/home-*         fake home folders (CINDER_TEST_HOME / -TestHome); home-*-gui: Cinder installed
                   without this script (the GUI installer, install-linux.sh)
OUT/scan-detail*.txt  a scan's records (CINDER_TEST_SCAN), written by the patcher's own ScanReport:
                   every declared function, two optional ones missing; -required.txt: one
                   required function missing and no optional one

The fake Phoenix packages are real .distro files (a brotli-compressed tar with files/...), so the
installers' download, SHA-256 check and unpacking run for real; only the install steps are dry.
Needs the pip brotli module, the brotli command (Git Bash has it), node or PowerShell 7 to compress them.

On Windows the release's Cinder.exe is a small GUI-subsystem stub (compiled with .NET Framework's
csc.exe) that runs `python launcher/cinder.py --expand-brotli IN OUT` (needs the pip brotli
module): install.ps1's last-resort unpacker, tested with CINDER_TEST_NO_DECODER=1.
"""
import functools, hashlib, io, json, os, shutil, struct, subprocess, sys, tarfile, tempfile, time, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
INSTALL = os.path.dirname(HERE)
sys.path.insert(0, INSTALL)
import make_manifest  # noqa: E402

PINNED = "2.0.101652"
LATEST = "2.0.101700"   # newer than anything the fake release supports
PAUSED_BUILD = "2.0.20261218000000"   # a Phoenix of the user's own, paused for, that this release supports
SUPPORTED = "2.0.101680"   # Windows: newer than the pin, supported, not pinned (-Update must not move to it)
PLATFORMS = {"linux-x86_64": ("linux", "x64"), "macos-arm64": ("osx", "arm64"), "windows-x86_64": ("win", "x64")}


@functools.lru_cache(maxsize=None)
def starts(ps):
    """Does this PowerShell start? A pwsh from the Store can be on the PATH and still be refused (access denied) or hang.
    Each is tried once."""
    quiet = dict.fromkeys(("stdin", "stdout", "stderr"), subprocess.DEVNULL)
    try:
        return bool(ps) and subprocess.run([ps, "-NoProfile", "-Command", "exit 7"], timeout=60, **quiet).returncode == 7
    except (OSError, subprocess.TimeoutExpired):
        return False


def brotli(raw):
    try:
        import brotli as mod
        return mod.compress(raw, quality=5)
    except ImportError:
        pass
    for cmd in (["brotli", "-c", "-q", "5"],
                ["node", "-e", "process.stdout.write(require('zlib').brotliCompressSync(require('fs').readFileSync(0)))"]):
        if shutil.which(cmd[0]):
            return subprocess.run(cmd, input=raw, capture_output=True, check=True).stdout
    ps = shutil.which("pwsh")
    if starts(ps):
        script = ("$i=[Console]::OpenStandardInput();$m=New-Object IO.MemoryStream;$i.CopyTo($m);$o=[Console]::OpenStandardOutput();"
                  "$b=New-Object IO.Compression.BrotliStream($o,[IO.Compression.CompressionLevel]::Fastest);"
                  "$b.Write($m.ToArray(),0,$m.Length);$b.Dispose()")
        return subprocess.run([ps, "-NoProfile", "-Command", script], input=raw, capture_output=True, check=True).stdout
    sys.exit("needs the brotli command, node or a pwsh that starts to make the fake Discord packages")


def tar_bytes(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
        man = json.dumps({"fake": True}).encode()
        info = tarfile.TarInfo("delta_manifest.json")
        info.size = len(man)
        t.addfile(info, io.BytesIO(man))
        for name, (data, mode) in files.items():
            info = tarfile.TarInfo("files/" + name)
            info.size = len(data)
            info.mode = mode
            t.addfile(info, io.BytesIO(data))
    return buf.getvalue()


ELF_X64 = b"\x7fELF\x02\x01\x01" + b"\0" * 9 + b"\x02\x00\x3e\x00" + b"\0" * 200


def elf_sections(data, contents):
    """Adds a section table to an ELF64 fixture: contents is [(name, type, link, bytes)], numbered from 1."""
    names = b"\0" + b"".join(name.encode() + b"\0" for name, *_ in contents) + b".shstrtab\0"
    heads = bytes(64)
    for name, kind, link, body in [*contents, (".shstrtab", 3, 0, names)]:
        heads += struct.pack("<IIQQQQIIQQ", names.index(name.encode() + b"\0"), kind, 0, 0, len(data), len(body), link, 0, 1, 0)
        data += body
    struct.pack_into("<Q", data, 40, len(data))
    struct.pack_into("<HHH", data, 58, 64, len(contents) + 2, len(contents) + 1)
    data += heads


def linux_elf(template=ELF_X64, *, library=False, machine=62, interp=False, needed=None, stack=6, build=b"one build", debug=False,
              versions=b"GLIBC_2.35\0GLIBCXX_3.4.30\0CXXABI_1.3.13", exports=("_exit", "execvp", "flock", "posix_spawnp", "sigaction", "signal", "vp_init")):
    """An ELF64 that nothing can run, with what the release checks read: runtime/tools/check_linux_abi.py. What the
    template has after ELF_X64 (a build marker) stays at the end. build makes the build id; debug: its debug data inside.
    needed: the libraries it asks for. stack: the flags of its stack (1 = code can run on it)."""
    data = bytearray(template[:64])
    dynamic = library or bool(needed)
    needed = ("libstdc++.so.6", "libc.so.6") if needed is None else needed
    count = 1 + dynamic + interp + library
    struct.pack_into("<HHI", data, 16, 3 if dynamic else 2, machine, 1)
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HHH", data, 52, 64, 56, count)
    data += bytes(56)  # executable PT_LOAD, filled after the final size is known
    base, table, strings = 0x400000, b"", b""
    if dynamic:
        offset = 64 + count * 56
        strings = b"\0" + versions + b"\0" + b"".join(n.encode() + b"\0" for n in needed)
        table = b"".join(struct.pack("<QQ", 1, strings.index(b"\0" + n.encode() + b"\0") + 1) for n in needed)
        table += struct.pack("<QQQQQQ", 5, base + offset + len(table) + 48, 10, len(strings), 0, 0)
        data += struct.pack("<IIQQQQQQ", 2, 4, offset, base + offset, 0, len(table), len(table), 8)
    if interp:
        data += struct.pack("<IIQQQQQQ", 3, 4, 0, 0, 0, 1, 1, 1)
    if library:
        data += struct.pack("<IIQQQQQQ", 0x6474E551, stack, 0, 0, 0, 0, 0, 16)
    data += table + strings
    if library:
        note = struct.pack("<III", 4, 20, 3) + b"GNU\0" + hashlib.sha1(build).digest()
        names = b"\0" + b"".join(n.encode() + b"\0" for n in ("malloc", "_ZWeak", *exports))
        # (name, info: weak or global function, other, section: 0 is a library's below): malloc is wanted, _ZWeak a C++ template
        symbols = bytes(24) + b"".join(struct.pack("<IBBHQQ", names.index(b"\0" + n.encode() + b"\0") + 1, 0x22 if n == "_ZWeak" else 0x12, 0, n != "malloc", 0, 0)
                                       for n in ("malloc", "_ZWeak", *exports))
        elf_sections(data, [(".note.gnu.build-id", 7, 0, note), (".dynsym", 11, 3, symbols), (".dynstr", 3, 0, names)]
                     + [(".debug_info", 1, 0, b"debug data")] * debug)
    data += template[len(ELF_X64):]
    struct.pack_into("<IIQQQQQQ", data, 64, 1, 5, 0, base, 0, len(data), len(data), 4096)
    return bytes(data)


def version_js(built):
    """What libcinder.so has inside to say which build it is (runtime/tools/embed_js.py): built is "1.2.3+1a2b3c4"."""
    version, _, commit = built.partition("+")
    return f'\0export const version = "{version}";\nexport const gitHash = "{commit}";\n\0'.encode()


PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.hnc.Discord</string>
<key>CFBundleShortVersionString</key><string>{v}</string></dict></plist>
"""


def phoenix_files(osarch, version):
    if osarch.startswith("linux"):
        return {"Discord": (b"#!/bin/sh\nexec \"$(dirname \"$0\")/bin/discord-phoenix\" \"$@\"\n", 0o755),
                # with the release id real builds carry (install.sh's build id for a foreign Phoenix)
                "bin/discord-phoenix": (ELF_X64 + b"fake phoenix " + version.encode() +
                                        b"\0discord-desktop-phoenix@2.0.20261217224052.105+gc0d8104\0", 0o755),
                "discord-packaging.json": (json.dumps({"version": version}).encode(), 0o644)}
    if osarch.startswith("macos"):
        return {"Discord.app/Contents/Info.plist": (PLIST.format(v=version).encode(), 0o644),
                "Discord.app/Contents/MacOS/Discord": (b"\xcf\xfa\xed\xfe fake arm64 phoenix", 0o755)}
    return {"Discord.exe": (b"MZ fake phoenix " + version.encode(), 0o644)}


def write(path, data, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode())
    if mode:
        os.chmod(path, mode)
    return path


def new_folder(out=None):
    """The folder to fill: OUT, made here or empty, or a new temporary one."""
    if out is None:
        return tempfile.mkdtemp(prefix="cinder-fixtures-")
    out = os.path.abspath(out)
    if os.path.lexists(out):
        if not os.path.isdir(out):
            sys.exit(f"{out} is not a folder. Name a new or an empty one.")
        if os.listdir(out):
            sys.exit(f"{out} is not empty, and this script deletes nothing. Name a new or an empty folder.")
    os.makedirs(out, exist_ok=True)
    return out


def main(out=None):
    out = new_folder(out)
    fix, dist = os.path.join(out, "fixtures"), os.path.join(out, "dist")
    compat = {"_doc": ["fake compat for the dry-run tests"]}
    for osarch, (plat, cdn) in PLATFORMS.items():
        pins = {}
        for v in (PINNED, LATEST):
            files = phoenix_files(osarch, v)
            # 2 MB that does not compress, so a slowed-down download shows its progress bar
            files["resources/padding.bin"] = (os.urandom(2_000_000), 0o644)
            pkg = brotli(tar_bytes(files))
            url = f"https://stable.dl2.discordapp.net/distro/phoenix/stable/{plat}/{cdn}/{v}/full.distro"
            write(os.path.join(fix, url[len("https://"):]), pkg)
            sha = make_manifest.sha256_file(os.path.join(fix, url[len("https://"):]))
            pins[v] = (url, sha, len(pkg))
        url, sha, size = pins[PINNED]
        compat[osarch] = {"pin": PINNED, "builds": {
            PINNED: {"status": "partial" if osarch.startswith("windows") else "ok", "cinder": "0.8.0",
                     "gate": False, "url": url, "sha256": sha, "size": size,
                     **({"built": int(time.time()) - 86400} if osarch.startswith("linux") else {})}}}   # (Discord stops a build after 14 days)
        if osarch.startswith("windows"):
            del compat[osarch]["builds"][PINNED]["gate"]   # not known, as in install/compat.json
            compat[osarch]["builds"]["2.0.101321"] = {"status": "ok", "cinder": "0.1.0", "gate": True}
            files = phoenix_files(osarch, SUPPORTED)
            pkg = brotli(tar_bytes(files))
            surl = f"https://stable.dl2.discordapp.net/distro/phoenix/stable/{plat}/{cdn}/{SUPPORTED}/full.distro"
            write(os.path.join(fix, surl[len("https://"):]), pkg)
            compat[osarch]["builds"][SUPPORTED] = {"status": "ok", "cinder": "0.8.0", "gate": False, "url": surl,
                "sha256": make_manifest.sha256_file(os.path.join(fix, surl[len("https://"):])), "size": len(pkg)}
        if osarch == "linux-x86_64":   # the Phoenix of home-linux-paused (its release id)
            compat[osarch]["builds"][PAUSED_BUILD] = {"status": "ok", "cinder": "0.8.0", "gate": False}
        for ch in ("stable", "ptb", "canary"):
            lurl, lsha, _ = pins[LATEST]
            if ch != "stable" and osarch.startswith("windows"):   # as at Discord: a channel's packages have its name in their address
                latest = os.path.join(fix, lurl[len("https://"):])
                lurl = lurl.replace("stable", ch)
                with open(latest, "rb") as f:
                    write(os.path.join(fix, lurl[len("https://"):]), f.read())
            v = [int(x) for x in LATEST.split(".")]
            api = {"modules": {}, "full": {"host_version": v, "package_sha256": lsha, "url": lurl}, "deltas": []}
            q = f"channel={ch}&platform={plat}&arch={cdn}"
            write(os.path.join(fix, "api", "".join(c if c.isalnum() else "-" for c in q) + ".json"), json.dumps(api))
    compat_path = write(os.path.join(out, "compat.json"), json.dumps(compat, indent=2))

    # fake release assets, as make_manifest.py --collect would name them
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("Cinder.exe", cinder_stub(out) if os.name == "nt" else b"MZ fake Cinder launcher")
        zf.writestr("_internal/base_library.zip", b"fake")
        zf.writestr(make_manifest.APP_LIST, make_manifest.app_list(["Cinder.exe", "_internal/base_library.zip"]))
    write(os.path.join(dist, "cinder-windows-x86_64.zip"), z.getvalue())
    write(os.path.join(dist, "cindercore-windows-x86_64.dll"), b"MZ fake vpcore")
    t = io.BytesIO()
    with tarfile.open(fileobj=t, mode="w:gz") as tf:
        for name, data in (("libcinder.so", ELF_X64), ("cinder-scan", ELF_X64),
                           ("patcher/linux.py", b"# fake linux.py\n"), ("VERSION", b"0.9.0+fake\n")):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755
            tf.addfile(info, io.BytesIO(data))
    write(os.path.join(dist, "cinder-linux-x86_64.tar.gz"), t.getvalue())
    z = io.BytesIO()
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("Cinder Installer.app/Contents/MacOS/CinderInstaller", b"fake installer")
        zf.writestr("Cinder Installer.app/Contents/Info.plist", PLIST.format(v="0.9.0"))
    write(os.path.join(dist, "CinderInstaller-macos-arm64.zip"), z.getvalue())
    make_manifest.make(dist, os.path.join(out, "release"), compat_path, version="0.9.0", build="0.9.0+fake",
                       now="2026-12-18T00:00:00Z")

    # homes: Linux with no Phoenix, Linux with Phoenix (not Cinder's), macOS with nothing, Windows
    os.makedirs(os.path.join(out, "home-linux-empty"), exist_ok=True)
    p = os.path.join(out, "home-linux-phoenix", "Applications", "discord-phoenix")
    for name, (data, mode) in phoenix_files("linux-x86_64", "2.0.101321").items():
        write(os.path.join(p, name), data, mode)
    os.makedirs(os.path.join(out, "home-macos-empty"), exist_ok=True)
    # a regular Discord app (its menu entry), no Phoenix: install.sh picks alongside on its own
    write(os.path.join(out, "home-linux-stock", ".local", "share", "applications", "discord.desktop"),
          "[Desktop Entry]\nName=Discord\nExec=/usr/bin/discord\n")
    installed_homes(out)
    for name, how in (("home-linux-several", None), ("home-linux-several-owned", "owned"),
                      ("home-linux-several-last", "last")):
        several_phoenix(os.path.join(out, name), how)
    # Installed by the script for a Phoenix that is gone, with others in the searched folders
    moved = os.path.join(out, "home-linux-moved")
    several_phoenix(moved)
    write(os.path.join(moved, ".local", "share", "cinder", "install.conf"), "version=0.8.1+old\nmode=replace\nphoenix=/gone/bin/discord-phoenix\n")
    for how in OFFICIAL:
        official_phoenix(os.path.join(out, "home-linux-official-" + how), how)
    # Discord's own package, with nothing else there: Phoenix is there, or only half of it
    official_discord(os.path.join(out, "home-linux-package"))
    official_discord(os.path.join(out, "home-linux-package-half"), versions=(), half=(OFFICIAL_NEW,))
    scan_records(out)
    # installed some other way: by the GUI installer (macOS) or install-linux.sh (no install.conf)
    write(os.path.join(out, "home-macos-gui", "Applications", "Cinder.app", "Contents", "Info.plist"),
          PLIST.format(v="0.8.0"))
    write(os.path.join(out, "home-linux-gui", ".local", "share", "cinder", "linux.json"),
          json.dumps({"version": "0.8.0", "phoenix": "/opt/discord-phoenix/discord-phoenix"}, indent=2))
    write(os.path.join(out, "home-windows-gui", "AppData", "Local", "Cinder", "app", "version.txt"), "0.8.0\n")
    os.makedirs(os.path.join(out, "home-windows-gui", "AppData", "Roaming"), exist_ok=True)
    # a patch map (CINDER_MAP_URL) for the map runs: format 1, unsigned (a real run would refuse it
    # and scan; a dry run only says which way it would go)
    write(os.path.join(fix, "patch-map.json"), json.dumps({
        "format": 1, "status": "supported", "discord": {"build": "2.0.101989", "platform": "win", "arch": "x64",
                                                        "channel": "stable"},
        "cinder_min": "0.36.0", "files": {}, "edits": [], "symbols": {}, "fields": {}, "missing": [], "checks": {},
        "signature": None}, indent=1))
    print(f"fixtures in {out}")


STUB = r"""using System; using System.Diagnostics;
class CinderStub {
    static int Main(string[] a) {
        if (a.Length != 3 || a[0] != "--expand-brotli") { Console.Error.WriteLine("stub Cinder.exe: only --expand-brotli IN OUT"); return 2; }
        var psi = new ProcessStartInfo(@"PYTHON", "\"" + @"CINDER" + "\" --expand-brotli \"" + a[1] + "\" \"" + a[2] + "\"");
        psi.UseShellExecute = false; psi.CreateNoWindow = true; psi.RedirectStandardError = true;
        var p = Process.Start(psi); Console.Error.Write(p.StandardError.ReadToEnd()); p.WaitForExit(); return p.ExitCode;
    }
}
"""


@functools.lru_cache
def cinder_stub(out):
    """Cinder.exe for the fixture release: a windowed exe (like the real one) whose --expand-brotli
    is launcher/cinder.py's, run by this Python."""
    try:
        import brotli  # noqa: F401
    except ImportError:
        sys.exit(f"{sys.executable} needs the brotli module (pip install brotli) for the stub Cinder.exe")
    csc = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
    if not os.path.isfile(csc):
        sys.exit(f"no {csc} to compile the stub Cinder.exe")
    d = os.path.join(out, "stub")
    os.makedirs(d, exist_ok=True)
    launcher = os.path.join(os.path.dirname(INSTALL), "launcher", "cinder.py")
    src = STUB.replace("PYTHON", sys.executable.replace('"', '""')).replace("CINDER", launcher.replace('"', '""'))
    write(os.path.join(d, "stub.cs"), src)
    exe = os.path.join(d, "Cinder.exe")
    subprocess.run([csc, "/nologo", "/target:winexe", f"/out:{exe}", os.path.join(d, "stub.cs")], check=True, capture_output=True)
    return open(exe, "rb").read()


def scan_records(out):
    """What the patcher writes to progress-detail.txt during a scan (patcher/progress_text.py),
    so the installers' live list reads the real format."""
    sys.path.insert(0, os.path.join(os.path.dirname(INSTALL), "patcher"))
    import cinder_symbols, progress_text
    names = [n for n, _, _ in cinder_symbols.DECLS]
    for path, missing in (("scan-detail.txt", {"spotify_auto_pause_poll": True, "rtc_status_label": True}),
                          ("scan-detail-required.txt", {"settings_sidebar": False}),
                          ("scan-detail-reused.txt", {})):   # found before: nothing is looked for
        r = progress_text.ScanReport(os.path.join(out, path))
        reused = path == "scan-detail-reused.txt"
        r.start(names, reused=reused)
        for i, n in enumerate(names):
            if not reused:
                r.look(i, len(names), n)
            if n not in missing:
                r.hit(n, 0x140001000 + 0x1a37 * i * 7)
        for n, optional in missing.items():
            r.miss(n, "no unique match", optional=optional)
        r.done()


# Binary mtimes of several_phoenix's installs: far in the future, so no Phoenix of the machine's own
# (/opt is searched too) is newer.
SEVERAL_OLD, SEVERAL_NEW = 4_000_000_000, 4_000_100_000


def several_phoenix(h, how=None):
    """A home with several Phoenix installs, for how install.sh find_phoenix and linux.py
    choose_phoenix pick one (install/tests/run_sh.sh and patcher/tests/test_linux_install.py both
    use it). Returns the path, relative to h, of the binary both must pick:
      None     a search: the newest binary by whole seconds, ties by path. ~/opt/phoenix-x and
               ~/Downloads/phoenix-y tie (x is half a second newer, which does not count), and
               ~/Downloads sorts first; ~/Applications/discord-phoenix is older, though found first.
      "owned"  also ~/.local/opt/cinder-phoenix, the folder the installer downloads to (marker),
               older than all: it comes before the search.
      "last"   also the last install: linux.json names ~/Applications/discord-phoenix, install.conf
               ~/.local/share/phoenix-z; linux.json's comes first (linux.py writes it on every
               install, the checkout's too)."""
    h = h.replace("\\", "/")
    def phoenix(rel, mtime):
        for name, (data, mode) in phoenix_files("linux-x86_64", "2.0.101321").items():
            write(os.path.join(h, rel, name), data, mode)
        exe = os.path.join(h, rel, "bin", "discord-phoenix")
        os.utime(exe, (mtime, mtime))
        return os.path.join(rel, "bin", "discord-phoenix")
    phoenix("Applications/discord-phoenix", SEVERAL_OLD)
    phoenix("opt/phoenix-x", SEVERAL_NEW + 0.5)
    newest = phoenix("Downloads/phoenix-y", SEVERAL_NEW)
    phoenix(".local/share/phoenix-z", SEVERAL_NEW - 1)
    if how == "owned":
        owned = phoenix(".local/opt/cinder-phoenix", SEVERAL_OLD - 1)
        write(os.path.join(h, ".local/opt/cinder-phoenix/.cinder-phoenix"), "2.0.101321\nstable\n")
        return owned
    if how == "last":
        data = os.path.join(h, ".local", "share", "cinder")
        write(os.path.join(data, "linux.json"), json.dumps(
            {"phoenix": os.path.join(h, "Applications/discord-phoenix/bin/discord-phoenix")}, indent=2))
        write(os.path.join(data, "install.conf"), "".join(f"{k}={v}\n" for k, v in (
            ("version", "0.8.1+old"), ("mode", "replace"),
            ("phoenix", os.path.join(h, ".local/share/phoenix-z/bin/discord-phoenix")))))
        return "Applications/discord-phoenix/bin/discord-phoenix"
    return newest


# Builds of Discord's own package (official_discord). As text 2.0.99999 sorts after 2.0.101989, as a version before it.
OFFICIAL_OLD, OFFICIAL_NEW = "2.0.99999", "2.0.101989"
OFFICIAL = ("found", "last", "deleted", "garbled", "half", "electron", "table", "channels", "canary")


def elf(version, whole=True):
    """A stand-in Phoenix with its section table at the end, as in a real one, or a copy that was cut off."""
    body = bytearray(ELF_X64 + b"fake phoenix " + version.encode() + b"\0discord-desktop-phoenix@2.0.20261217224052.105+gc0d8104\0")
    body[40:48] = len(body).to_bytes(8, "little")
    body[58:62] = (64).to_bytes(2, "little") + (2).to_bytes(2, "little")
    data = bytes(body) + b"\0" * 128
    return data if whole else data[:-100]


def official_discord(h, versions=(OFFICIAL_OLD, OFFICIAL_NEW), nxt: "str | bytes | None" = OFFICIAL_NEW,
                     distribution: "str | None" = "phoenix", half=(), folder="discord"):
    """What Discord's own package keeps in ~/.config: the layout of package 1:1.0.174 (launcher 0.1.3, December 2026),
    with stand-in programs. nxt: the build phoenix.toml names (None: no such file; bytes: the whole file). half: builds
    whose copy is not complete. Returns {version: the binary}."""
    cfg = os.path.join(h, ".config", folder)
    out = {}
    for v in (*versions, *half):
        d = os.path.join(cfg, f"phoenix-{v}")
        out[v] = write(os.path.join(d, "bin", "discord-phoenix"), elf(v, v not in half), 0o755)
        write(os.path.join(d, "Discord"), '#!/bin/sh\nexec "$(dirname "$0")/bin/discord-phoenix" "$@"\n', 0o755)
        write(os.path.join(d, "discord-packaging.json"),
              json.dumps({"channel": "stable", "platform": "linux", "runtime_executable": "Discord", "version": 2}))
        write(os.path.join(d, "lib", "discord-phoenix", "integrity.json"), "{}")
    if nxt is not None:
        write(os.path.join(cfg, "install-state", "phoenix.toml"), nxt if isinstance(nxt, bytes) else f'next = "{nxt}"\n')
    write(os.path.join(cfg, "install-state", "app.toml"), 'next = "1.0.176"\n')
    write(os.path.join(cfg, "installer.db"), b"SQLite format 3\0" + bytes(84))
    if distribution:   # (no such file before Discord has written one)
        write(os.path.join(cfg, "launcher_settings.toml"), f'distribution = "{distribution}"\n')
    write(os.path.join(cfg, "phoenix", "app.lock"), "")                                # the data all builds share
    write(os.path.join(cfg, "app-1.0.176", "Discord"), ELF_X64 + b"fake regular app", 0o755)
    return out


def official_phoenix(h, how):
    """A home with Discord's own package beside newer Phoenix folders (several_phoenix), for how install.sh and linux.py
    find it. Returns the binary, relative to h, that both must pick:
      "found"     no install yet: the build phoenix.toml names. The package's copy goes before the others, as only that one
                  is kept up to date.
      "last"      linux.json names the old build, which an update keeps for a while: the new one.
      "deleted"   linux.json names a build that Discord has deleted: the new one.
      "garbled"   a phoenix.toml that names nothing: the newest build by version.
      "half"      phoenix.toml names a build whose copy is not complete: the newest complete one.
      "electron"  Discord's launcher runs the regular app: not found by itself.
      "table"     the same: the package's launcher doesn't read that line in a [table].
      "channels"  stable runs the regular app and PTB has no complete build: Canary's.
      "canary"    linux.json names Canary's old build, and stable has one too: Canary's new one."""
    h = h.replace("\\", "/")
    other = several_phoenix(h)
    canary = {}
    if how in ("channels", "canary"):
        canary = official_discord(h, folder="discordcanary")
    if how == "channels":
        official_discord(h, versions=(), half=(OFFICIAL_NEW,), folder="discordptb")
    bins = official_discord(h, nxt=b'\xff\xfenext = "2.0.\xff"\n[[' if how == "garbled" else "2.0.102170" if how == "half" else OFFICIAL_NEW,
                            half=("2.0.102170",) if how == "half" else (),
                            distribution=None if how in ("electron", "table", "channels") else "phoenix")
    if how == "table":
        write(os.path.join(h, ".config", "discord", "launcher_settings.toml"), 'channel = "stable"\n[x]\ndistribution = "phoenix"\n')
    last = {"last": bins[OFFICIAL_OLD], "garbled": bins[OFFICIAL_OLD], "canary": canary.get(OFFICIAL_OLD),
            "deleted": bins[OFFICIAL_OLD].replace(OFFICIAL_OLD, "2.0.90000")}.get(how)
    if last:
        write(os.path.join(h, ".local", "share", "cinder", "linux.json"), json.dumps({"phoenix": last}, indent=2))
    want = other if how in ("electron", "table") else os.path.relpath((canary or bins)[OFFICIAL_NEW], h)
    return want.replace("\\", "/")


def installed_homes(out):
    """Homes where Cinder 0.8.1 is installed with a Phoenix this script downloaded (2.0.101652,
    stable): for --update, --check-update (Discord offers 2.0.101700, which no release supports)
    and --uninstall. Plus a Windows home with stock Discord and its shortcuts, Cinder not installed."""
    # Linux (forward slashes: these paths are read by sh)
    h = os.path.join(out, "home-linux-installed").replace("\\", "/")
    px = h + "/.local/opt/cinder-phoenix"
    for name, (data, mode) in phoenix_files("linux-x86_64", PINNED).items():
        write(os.path.join(px, name), data, mode)
    write(os.path.join(px, ".cinder-phoenix"), f"{PINNED}\nstable\n")
    data = os.path.join(h, ".local", "share", "cinder")
    write(os.path.join(data, "install.conf"), "".join(f"{k}={v}\n" for k, v in (
        ("version", "0.8.1+old"), ("mode", "replace"), ("phoenix", px + "/bin/discord-phoenix"),
        ("phoenix_owned", px), ("channel", "stable"), ("discord_build", PINNED))))
    write(os.path.join(data, "app", "patcher", "linux.py"), "# installed linux.py\n")
    write(os.path.join(data, "installer-undo"), f"remove\t{h}/.local/bin/discord\tcinder-install\n")
    write(os.path.join(h, ".local", "bin", "cinder"), "#!/bin/sh\n", 0o755)
    write(os.path.join(h, ".local", "bin", "discord"), "#!/bin/sh\n# cinder-install\n", 0o755)
    # Linux: Cinder 0.8.1 paused for the user's own Phoenix, whose build this release supports: the
    # update check installs the release, and the pause goes only with that install. The pause is the
    # data folder's `paused` file; home-linux-paused also has the install.conf line older scripts
    # wrote next to it, home-linux-paused-file only the file
    for name_, legacy in (("home-linux-paused", True), ("home-linux-paused-file", False)):
        h = os.path.join(out, name_).replace("\\", "/")
        px = h + "/Applications/discord-phoenix"
        for name, (data_, mode) in phoenix_files("linux-x86_64", "2.0.101321").items():
            if name == "bin/discord-phoenix":
                data_ = ELF_X64 + f"\0discord-desktop-phoenix@{PAUSED_BUILD}+gabcdef0\0".encode()
            write(os.path.join(px, name), data_, mode)
        data = os.path.join(h, ".local", "share", "cinder")
        write(os.path.join(data, "install.conf"), "".join(f"{k}={v}\n" for k, v in (
            ("version", "0.8.1+old"), ("mode", "replace"), ("phoenix", px + "/bin/discord-phoenix"))
            + ((("paused", PAUSED_BUILD),) if legacy else ()) + (("discord_build", PAUSED_BUILD),)))
        write(os.path.join(data, "paused"), f"{PAUSED_BUILD}\n1 2 3\n")
    # Linux: this release installed by the script, then a checkout installed over it (install-linux.sh;
    # linux.json names the checkout): install.conf is still there, but it is not what is installed
    h = os.path.join(out, "home-linux-checkout").replace("\\", "/")
    data = os.path.join(h, ".local", "share", "cinder")
    write(os.path.join(data, "install.conf"), "".join(f"{k}={v}\n" for k, v in (
        ("version", "0.9.0+fake"), ("mode", "replace"), ("discord_build", PINNED))))
    write(os.path.join(data, "linux.json"), json.dumps({"source": "/src/cinder", "version": "0.9.1+abc (dev)"}, indent=2))
    # macOS
    h = os.path.join(out, "home-macos-installed").replace("\\", "/")
    apps = h + "/Applications"
    for name, (data_, mode) in phoenix_files("macos-arm64", PINNED).items():
        write(os.path.join(apps, name), data_, mode)
    write(os.path.join(apps, ".cinder-phoenix"), f"{PINNED}\nstable\nDiscord.app\n")
    write(os.path.join(apps, "Cinder.app", "Contents", "MacOS", "CinderUI"), b"fake", 0o755)
    write(os.path.join(h, "Library", "Application Support", "Cinder", "install.conf"), "".join(f"{k}={v}\n" for k, v in (
        ("version", "0.8.1+old"), ("mode", "replace"), ("phoenix", apps + "/Discord.app"),
        ("phoenix_owned", apps + "/Discord.app"), ("channel", "stable"), ("discord_build", PINNED))))
    # Windows: stock Discord with its entry points; Cinder not installed
    h = os.path.join(out, "home-windows")
    local = os.path.join(h, "AppData", "Local")
    write(os.path.join(local, "Discord", f"phoenix-{PINNED}", "Discord.exe"), b"MZ stock")
    write(os.path.join(local, "Discord", "install-state", "phoenix.toml"), f'next = "{PINNED}"\n')
    progs = os.path.join(h, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs")
    os.makedirs(os.path.join(progs, "Discord Inc"), exist_ok=True)
    os.makedirs(os.path.join(h, "Desktop"), exist_ok=True)
    exe = os.path.join(local, "Discord", "Discord.exe")
    write(exe, b"MZ stock host")
    lnks = [os.path.join(progs, "Discord.lnk"), os.path.join(progs, "Discord Inc", "Discord.lnk"), os.path.join(h, "Desktop", "Discord.lnk")]
    if os.name == "nt":
        ps = next((p for p in map(shutil.which, ("pwsh", "powershell")) if starts(p)), None)
        assert ps, "no PowerShell starts here"
        script = "$w=New-Object -ComObject WScript.Shell;" + "".join(
            f"$s=$w.CreateShortcut('{l}');$s.TargetPath='{exe}';$s.Save();" for l in lnks)
        subprocess.run([ps, "-NoProfile", "-Command", script], check=True)
    write(os.path.join(h, "registry.json"), json.dumps({
        "HKCU:\\Software\\Classes\\discord\\shell\\open\\command|(default)": f'"{exe}" --url -- "%1"',
        "HKCU:\\Software\\Classes\\discord|URL Protocol": ""}, indent=2))
    # Windows: Cinder 0.8.1 installed in Replace mode with a Phoenix it downloaded
    h = os.path.join(out, "home-windows-installed")
    local = os.path.join(h, "AppData", "Local")
    home = os.path.join(local, "Cinder")
    px = os.path.join(home, "phoenix")
    write(os.path.join(px, f"phoenix-{PINNED}", "Discord.exe"), b"MZ phoenix")
    write(os.path.join(px, ".cinder-phoenix"), f"{PINNED}\nstable\n")
    write(os.path.join(home, "app", "version.txt"), "0.8.1+old")
    write(os.path.join(home, "app", "Cinder.exe"), cinder_stub(out) if os.name == "nt" else b"MZ old launcher")   # (-CheckUpdate starts it)
    write(os.path.join(home, "launcher.json"), json.dumps({"source": px, "app_access": True}))
    progs = os.path.join(h, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs")
    write(os.path.join(home, "install.json"), json.dumps({
        "version": "0.8.1+old", "mode": "Replace", "gate": "Open", "desktop": False, "phoenix": px,
        "phoenix_owned": px, "channel": "stable", "discord_build": PINNED,
        "takeover": [{"kind": "shortcut", "path": os.path.join(progs, "Discord.lnk"),
                      "backup": os.path.join(home, "takeover", "shortcut-1.lnk")},
                     {"kind": "protocol", "key": "HKCU:\\Software\\Classes\\discord\\shell\\open\\command",
                      "old": '"C:\\stock\\Discord.exe" --url -- "%1"', "created": False,
                      "value": f'"{home}\\app\\Cinder.exe" -- "%1"'}]}, indent=2))
    # Use a real Windows shortcut. A text placeholder is a damaged backup.
    if os.path.isfile(lnks[0]):
        os.makedirs(os.path.join(home, "takeover"), exist_ok=True)
        shutil.copyfile(lnks[0], os.path.join(home, "takeover", "shortcut-1.lnk"))
    os.makedirs(os.path.join(h, "AppData", "Roaming"), exist_ok=True)
    # Cinder's build started since: Discord registered discord:// (command and icon) to that exe
    build_exe = os.path.join(home, "builds", f"phoenix-{PINNED}", "Discord.exe")
    write(os.path.join(h, "registry.json"), json.dumps({
        "HKCU:\\Software\\Classes\\discord\\shell\\open\\command|(default)": f'"{build_exe}" --url -- "%1"',
        "HKCU:\\Software\\Classes\\discord\\DefaultIcon|(default)": f'"{build_exe}",-1',
        "HKCU:\\Software\\Classes\\discord|URL Protocol": ""}, indent=2))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
