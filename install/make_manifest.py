"""Builds a Cinder release folder for the one-line installers (install.sh, install.ps1).

  python install/make_manifest.py --collect DIST           gather this checkout's build outputs into DIST
  python install/make_manifest.py --dist DIST --out OUT    write the release into OUT

OUT is what goes on the download server, as it is, under CINDER_BASE_URL:

  OUT/install.sh, OUT/install.ps1        the installers (copied from this folder)
  OUT/manifest.json                      read by install.ps1
  OUT/manifest.txt                       the same, one record per line, read by install.sh
  OUT/index.html                         the download page (dl_page.py)
  OUT/<version>/manifest.json            the same manifest, kept for the page's older versions
  OUT/SHA256SUMS                         sha256 of every file in OUT, for people checking by hand
  OUT/cinder-setup_<version>_all.deb     the no-terminal installer (linux-pkg/setup_package.py), a "Cinder" menu
  OUT/cinder-setup-<version>-1.noarch.rpm   entry that runs install.sh --window: for Debian and Ubuntu, and for
                                         Fedora and openSUSE. With a Linux build only
  OUT/<version>/<asset>                  the release's files

Asset names say what they are and for which os-arch (os-arch as the installers name it):

  cinder-windows-<arch>.zip              the Cinder launcher folder (Cinder.exe, PyInstaller one-folder) + VERSION
  cindercore-windows-<arch>.dll          the Windows runtime
  CinderInstaller-windows-<arch>.exe     the GUI installer (offered for download; not used by install.ps1)
  cinder-linux-<arch>.tar.gz             libcinder.so + cinder-scan (static) + the patcher (linux.py's
                                         app_modules) + the menu icon + VERSION + LICENSE + THIRD_PARTY_NOTICES.md
  libcinder-linux-<arch>.debug.gz        what was stripped from that libcinder.so, to read crash reports with
                                         (nothing installs it)
  CinderInstaller-macos-<arch>.zip       "Cinder Installer.app" (carries Cinder.app), driven by its CLI

Windows and Linux use x86_64 / aarch64, macOS arm64 / x86_64. Today's builds are windows-x86_64
(installer/build.py), linux-x86_64 (runtime/tools/build_linux_release.sh, scanner/build_release.sh) and macos-arm64 (installer/mac/build.sh);
an os-arch without files is listed as missing and the installers say "not available yet".

Which Discord builds the release supports comes from compat.json (see its _doc). Every file is
listed with its size and SHA-256; the installers refuse anything that does not match.

GitHub releases (docs/updater.md): `--flat` puts every file at the top of OUT, with each `url` its
bare name, so OUT uploads as a release's assets as it is and
https://github.com/<owner>/<repo>/releases/latest/download is the base URL. `--notes FILE` (a
short plain-text changelog) and `--notes-url URL` (the release page) go into manifest.json for the
update notice; older installers ignore them.
"""
import argparse, calendar, datetime, gzip, io, json, os, re, shutil, struct, subprocess, sys, tarfile, time, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "patcher"))
from buildinfo import OLD_RUNTIME_DLL, RUNTIME_DLL, sha256_file  # noqa: E402  (the one copy; make_fixtures.py uses it from here)
from linux import app_modules  # noqa: E402  (what linux.py --install copies)
sys.path.insert(0, HERE)
import dl_page  # noqa: E402
sys.path.insert(0, os.path.join(HERE, "linux-pkg"))
import make_deb, make_rpm  # noqa: E402
OS_ARCHES = ("windows-x86_64", "windows-aarch64", "linux-x86_64", "linux-aarch64", "macos-arm64", "macos-x86_64")
ASSET_RE = re.compile(r"(?P<kind>cinder|cindercore|CinderInstaller|libcinder)-(?P<os>windows|linux|macos)-(?P<arch>x86_64|aarch64|arm64)"
                      r"\.(?P<ext>zip|dll|exe|tar\.gz|debug\.gz)")
# (kind, os, ext) -> role the installers look for
ROLES = {
    ("cinder", "windows", "zip"): "app",
    ("cindercore", "windows", "dll"): "runtime",
    ("CinderInstaller", "windows", "exe"): "gui-installer",
    ("cinder", "linux", "tar.gz"): "bundle",
    ("libcinder", "linux", "debug.gz"): "debug",
    ("CinderInstaller", "macos", "zip"): "installer",
}
SCRIPTS = ("install.sh", "install.ps1")
ICON = "dev.inimi.Cinder.svg"   # of the "Cinder" menu entry (install.sh, linux-pkg)
# Discord's package servers: the rule of the installers and tools/discord_manifests.py (tools/test_package_address.py)
DISCORD_URL_RE = re.compile(r"https://(?:[a-z0-9-]+\.dl2|dl)\.discordapp\.net/distro/phoenix/(?!.*\.\.)[A-Za-z0-9._/-]+")
VERSION_RE = re.compile(r"\d+\.\d+\.\d+")


def elf_interp(path):
    """The program interpreter a 64-bit little-endian x86-64 ELF asks for (PT_INTERP), or "" for a
    static one. Anything else (another machine, a script) stops the build."""
    with open(path, "rb") as f:
        head = f.read(64)
        if len(head) < 64 or head[:6] != b"\x7fELF\x02\x01":
            raise SystemExit(f"{path} is not a 64-bit ELF")
        machine, = struct.unpack_from("<H", head, 18)
        if machine != 0x3E:   # EM_X86_64; the release is x86-64 only
            raise SystemExit(f"{path} is not an x86-64 program (e_machine {machine:#x})")
        phoff, = struct.unpack_from("<Q", head, 32)
        phentsize, phnum = struct.unpack_from("<HH", head, 54)
        for i in range(phnum):
            f.seek(phoff + i * phentsize)
            p_type, _, p_offset, _, _, p_filesz = struct.unpack("<IIQQQQ", f.read(40))
            if p_type == 3:   # PT_INTERP
                f.seek(p_offset)
                return f.read(p_filesz).rstrip(b"\0").decode()
    return ""


def elf_sections(data):
    """{name: its bytes} of a 64-bit little-endian ELF, {} for one without section headers."""
    shoff, = struct.unpack_from("<Q", data, 40)
    size, count, names = struct.unpack_from("<HHH", data, 58)
    if not shoff or size != 64 or names >= count or shoff + size * count > len(data):
        return {}
    heads = [struct.unpack_from("<IIQQQQ", data, shoff + size * i) for i in range(count)]
    table = heads[names][4]
    out = {}
    for name, kind, _, _, offset, length in heads:
        start = table + name
        out[data[start:data.find(b"\0", start)].decode("latin-1")] = b"" if kind == 8 else data[offset:offset + length]   # 8: SHT_NOBITS
    return out


def build_id(data):
    """The build id in an ELF's bytes (hex), "" when it has none: a library and its .debug file share it."""
    note = elf_sections(data).get(".note.gnu.build-id", b"")
    if len(note) < 16:
        return ""
    name, length = struct.unpack_from("<II", note)
    return note[12 + (name + 3 & ~3):][:length].hex()


def cinder_version():
    """(X.Y.Z, X.Y.Z+hash) from the commit titles (tools/version.py)."""
    tool = os.path.join(REPO, "tools", "version.py")
    short = subprocess.run([sys.executable, tool], capture_output=True, text=True, check=True).stdout.strip()
    full = subprocess.run([sys.executable, tool, "--full"], capture_output=True, text=True, check=True).stdout.strip()
    return short, full


def classify(name):
    """(os, arch, role) for an asset file name, or raise ValueError."""
    m = ASSET_RE.fullmatch(name)
    if not m:
        raise ValueError(f"{name}: not a Cinder asset name (see make_manifest.py's docstring)")
    os_, arch, ext = m["os"], m["arch"], m["ext"]
    if f"{os_}-{arch}" not in OS_ARCHES:
        raise ValueError(f"{name}: {os_}-{arch} is not an os-arch the installers know ({', '.join(OS_ARCHES)})")
    role = ROLES.get((m["kind"], os_, ext))
    if not role:
        raise ValueError(f"{name}: no installer uses a {m['kind']} .{ext} on {os_}")
    return os_, arch, role


def check_compat(compat):
    """compat.json minus _doc, checked. Raises ValueError on anything the installers would choke on."""
    out = {}
    for key, entry in compat.items():
        if key.startswith("_"):
            continue
        if key not in OS_ARCHES:
            raise ValueError(f"compat.json: unknown os-arch {key}")
        builds = entry.get("builds") or {}
        for v, b in builds.items():
            if not VERSION_RE.fullmatch(v):
                raise ValueError(f"compat.json {key}: {v} is not a Discord build number (a.b.c)")
            if b.get("status") == "bad":     # known not to work: wins over a signed patch map
                if not key.startswith("windows-"):
                    raise ValueError(f"compat.json {key} {v}: only the Windows installer knows the status bad")
                if v == entry.get("pin") or "url" in b or "cinder" in b:
                    raise ValueError(f"compat.json {key} {v}: a bad build has no url or cinder, and isn't the pin")
                continue
            if b.get("status") not in ("ok", "partial"):
                raise ValueError(f"compat.json {key} {v}: status must be ok or partial")
            if not VERSION_RE.fullmatch(str(b.get("cinder", ""))):
                raise ValueError(f"compat.json {key} {v}: cinder must be the oldest Cinder version (X.Y.Z)")
            if not re.fullmatch(r"\d+\.\d+\.\d{8,}\.\d+", str(b.get("release", "2.0.00000000.0"))):
                raise ValueError(f"compat.json {key} {v}: release must be the id in the binary (discord-desktop-phoenix@...)")
            if "url" in b and not DISCORD_URL_RE.fullmatch(b["url"]):
                raise ValueError(f"compat.json {key} {v}: url must be https://*.dl2.discordapp.net/distro/phoenix/... or https://dl.discordapp.net/distro/phoenix/...")
            if "url" in b and (not re.fullmatch(r"[0-9a-f]{64}", str(b.get("sha256", ""))) or not isinstance(b.get("size"), int)):
                raise ValueError(f"compat.json {key} {v}: a build with a url needs its sha256 and size")
        pin = entry.get("pin")
        if pin is not None and "url" not in builds.get(pin, {}):
            raise ValueError(f"compat.json {key}: pin {pin} needs a build entry with url, sha256 and size")
        if entry.get("unlisted", "pause") not in ("pause", "try"):
            raise ValueError(f"compat.json {key}: unlisted must be pause or try")
        out[key] = entry
    return out


def write_script(src, dst):
    """install.sh with LF line ends (a Windows checkout has CRLF, which sh cannot run), install.ps1
    with CRLF and ASCII only (Windows PowerShell 5.1 reads a BOM-less file as the ANSI code page)."""
    data = open(src, "rb").read().replace(b"\r\n", b"\n")
    if src.endswith(".ps1"):
        try:
            data.decode("ascii")
        except UnicodeDecodeError as e:
            raise ValueError(f"{src} must be ASCII for Windows PowerShell 5.1 ({e})")
        data = data.replace(b"\n", b"\r\n")
    with open(dst, "wb") as f:
        f.write(data)


def linux_bundle_files():
    """[(file in the checkout, name in the bundle)]: the Linux bundle without its two programs and VERSION.
    tools/release.py checks a bundle against the same list."""
    files = [(n, n) for n in ("LICENSE", "THIRD_PARTY_NOTICES.md")]   # Capstone (BSD) wants its notice with cinder-scan
    files += [("install/linux-pkg/" + ICON, ICON)]
    files += [("patcher/" + n, "patcher/" + n) for n in app_modules(os.path.join(REPO, "patcher"))]
    # The self-update's shared half (patcher/linux_update.py imports it from next to itself)
    return files + [("launcher/updater.py", "patcher/updater.py")]


def commit_time():
    """When this checkout's commit was made: the time of everything in an archive, so that the same build
    collected twice is the same file. SOURCE_DATE_EPOCH says another."""
    when = os.environ.get("SOURCE_DATE_EPOCH", "").strip()
    if not when:
        try:
            when = subprocess.run(["git", "-C", REPO, "log", "-1", "--format=%ct"], capture_output=True, text=True).stdout.strip()
        except OSError:
            when = ""
    return int(when) if when.isdigit() else 0


def write_gz(path, data, when, name=""):
    """data, compressed into path: the same bytes for the same input. name: what `gunzip -N` calls it."""
    with open(path, "wb") as f, gzip.GzipFile(name, "wb", 9, f, mtime=when) as z:
        z.write(data)


def write_tar_gz(path, files, when):
    """files: (name, mode, bytes). No owner, one time, the order given."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as t:
        for name, mode, data in files:
            info = tarfile.TarInfo(name)
            info.size, info.mode, info.mtime = len(data), mode, when
            t.addfile(info, io.BytesIO(data))
    write_gz(path, raw.getvalue(), when)


APP_LIST = "cinder-files.txt"   # in Windows' app folder: what an uninstall may delete there


def app_list(names):
    """APP_LIST's text for these files of the app folder (paths relative to it)."""
    names = {n.replace("\\", "/") for n in names} | {"cindercore.dll"}
    return "".join(n + "\n" for n in sorted(names - {APP_LIST}))


def collect(dist):
    """This checkout's build outputs, renamed to asset names, into dist. Returns the names written.
    Only what was built is collected; nothing is built here."""
    os.makedirs(dist, exist_ok=True)
    done = []

    def note(name):
        done.append(name)
        print(f"  {name}")

    pyi = os.path.join(REPO, "installer", "out", "pyi", "dist", "Cinder")
    if os.path.isfile(os.path.join(pyi, "Cinder.exe")):
        # the version installer/build.py stamped in the same run that froze Cinder.exe, else this checkout's
        stamp = os.path.join(REPO, "installer", "out", "version.txt")
        full = open(stamp, encoding="utf-8").read().strip() if os.path.isfile(stamp) else cinder_version()[1]
        with zipfile.ZipFile(os.path.join(dist, "cinder-windows-x86_64.zip"), "w", zipfile.ZIP_DEFLATED) as z:
            packed = []
            for root, _, files in os.walk(pyi):
                for f in sorted(files):
                    if f.lower() in (RUNTIME_DLL, OLD_RUNTIME_DLL, APP_LIST):
                        continue   # shipped on its own; written below
                    full_path = os.path.join(root, f)
                    packed.append(os.path.relpath(full_path, pyi).replace("\\", "/"))
                    z.write(full_path, packed[-1])
            z.writestr(APP_LIST, app_list(packed))
            # the build it is (X.Y.Z+hash, -dirty when built from uncommitted changes), checked by
            # tools/release.py like the Linux bundle's VERSION
            z.writestr("VERSION", full + "\n")
        note("cinder-windows-x86_64.zip")
    for src, name in ((os.path.join(REPO, "runtime", "out", RUNTIME_DLL), "cindercore-windows-x86_64.dll"),
                      (os.path.join(REPO, "installer", "out", "CinderInstaller.exe"), "CinderInstaller-windows-x86_64.exe"),
                      (os.path.join(REPO, "installer", "out", "mac", "CinderInstaller.zip"), "CinderInstaller-macos-arm64.zip")):
        if os.path.isfile(src):
            shutil.copy2(src, os.path.join(dist, name))
            note(name)
    so = os.path.join(REPO, "runtime", "out", "libcinder.so")
    if os.path.isfile(so):
        # A lib built on a newer distro than Phoenix's floor does not load on older systems, and
        # then Discord does not start: build it with runtime/tools/build_linux_release.sh, which also
        # takes out the debug information (over ten times the size).
        sys.path.insert(0, os.path.join(REPO, "runtime", "tools"))
        import check_linux_abi
        if why := check_linux_abi.problem(so):
            raise SystemExit(why)
        # The scanner ships static (musl), so it runs on any distribution: scanner/build_release.sh.
        scan = os.path.join(REPO, "scanner", "out", "cinder-scan")
        if not os.path.isfile(scan):
            raise SystemExit(f"{scan} is missing: build it with scanner/build_release.sh")
        if elf_interp(scan):
            raise SystemExit(f"{scan} is dynamically linked ({elf_interp(scan)}); build it with scanner/build_release.sh")
        with open(so, "rb") as f:
            lib = f.read()
        if ".debug_info" in elf_sections(lib):
            raise SystemExit(f"{so} still has its debug info, which makes every download and update several times larger; "
                             "build it with runtime/tools/build_linux_release.sh")
        read = lambda path: open(path, "rb").read()  # noqa: E731
        # 755 whatever a program's mode here (a checkout without the x bit, a umask): install.sh no longer
        # needs it, but a bundle unpacked by hand should run as it is.
        write_tar_gz(os.path.join(dist, "cinder-linux-x86_64.tar.gz"),
                     [("libcinder.so", 0o755, lib), ("cinder-scan", 0o755, read(scan))]
                     + [(name, 0o644, read(os.path.join(REPO, *src.split("/")))) for src, name in linux_bundle_files()]
                     + [("VERSION", 0o644, (cinder_version()[1] + "\n").encode())], commit_time())
        note("cinder-linux-x86_64.tar.gz")
        if os.path.isfile(so + ".debug"):
            debug = read(so + ".debug")
            if not build_id(lib) or build_id(debug) != build_id(lib):
                raise SystemExit(f"{so}.debug is not from the build of {so}; "
                                 "make both with runtime/tools/build_linux_release.sh")
            write_gz(os.path.join(dist, "libcinder-linux-x86_64.debug.gz"), debug, commit_time(), "libcinder.so.debug")
            note("libcinder-linux-x86_64.debug.gz")
        else:
            print(f"  no {so}.debug: crash reports of this build can't be read")
    if not done:
        print("nothing built yet: runtime/out, installer/out and installer/out/mac are empty")
    return done


NOTES_MAX = 4000   # characters: the notice and the Updater page show a short changelog


def make(dist, out, compat_path, version=None, build=None, now=None, min_updater=None, flat=False, notes=None,
         notes_url=None, older=None):
    """Writes the release into out. Returns the manifest dict. flat: every file at the top of out
    (GitHub release assets) instead of under <version>/. older: a copy of the tree that is online now, whose
    versions the page lists."""
    if min_updater and not re.fullmatch(r"\d+\.\d+\.\d+", str(min_updater)):
        # launchers read it with parse_version: anything else would be ignored, silently
        raise ValueError(f"--min-updater must be X.Y.Z, not {min_updater!r}")
    if notes is not None:
        notes = notes.replace("\r\n", "\n").strip()
        if len(notes) > NOTES_MAX:
            raise ValueError(f"notes: {len(notes)} characters, at most {NOTES_MAX} (put the rest behind --notes-url)")
    if notes_url is not None and not re.fullmatch(r"https://[^\s]+", notes_url):
        raise ValueError(f"notes_url must be an https:// URL, not {notes_url!r}")
    if version is None:
        version, build = cinder_version()
    build = build or version
    compat = check_compat(json.load(open(compat_path, encoding="utf-8")))
    names = sorted(n for n in os.listdir(dist) if os.path.isfile(os.path.join(dist, n)))
    if os.path.isdir(out) and os.listdir(out):
        raise SystemExit(f"{out} is not empty; give an empty or new folder")
    sub = "" if flat else version
    os.makedirs(os.path.join(out, sub) if sub else out, exist_ok=True)
    files = []
    for name in names:
        os_, arch, role = classify(name)
        dst = os.path.join(out, sub, name) if sub else os.path.join(out, name)
        shutil.copy2(os.path.join(dist, name), dst)
        files.append({"name": name, "os": os_, "arch": arch, "role": role, "size": os.path.getsize(dst),
                      "sha256": sha256_file(dst), "url": f"{sub}/{name}" if sub else name})
    for name in SCRIPTS:
        dst = os.path.join(out, name)
        write_script(os.path.join(HERE, name), dst)
        files.append({"name": name, "os": "any", "arch": "any", "role": "script", "size": os.path.getsize(dst),
                      "sha256": sha256_file(dst), "url": name})
    have = {f"{f['os']}-{f['arch']}" for f in files if f["os"] != "any"}
    manifest = {
        "schema": 1,
        "name": "cinder",
        "version": version,
        "build": build,
        "released": now or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "files": files,
        "missing": [k for k in OS_ARCHES if k not in have],
        "discord": compat,
    }
    if min_updater:   # older launchers only tell about this release (launcher/updater.py)
        manifest["min_updater"] = min_updater
    if notes:
        manifest["notes"] = notes
    if notes_url:
        manifest["notes_url"] = notes_url
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    with open(os.path.join(out, "manifest.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(manifest_text(manifest))
    if "linux-x86_64" in have or "linux-aarch64" in have:
        when = calendar.timegm(time.strptime(manifest["released"], "%Y-%m-%dT%H:%M:%SZ"))
        for packager in (make_deb, make_rpm):
            packager.build(version, out, when, os.path.join(out, "install.sh"))
    if flat:
        dl_page.write_sums(out)
    else:
        dl_page.write(out, older)   # index.html, <version>/manifest.json, SHA256SUMS
    return manifest


def manifest_text(m):
    """manifest.json as tab-separated records, so a POSIX sh can read it with `read` alone."""
    rows = [("cinder", m["schema"]), ("version", m["version"]), ("build", m["build"])]
    for f in m["files"]:
        rows.append(("file", f["os"], f["arch"], f["role"], f["name"], f["size"], f["sha256"], f["url"]))
    for k in m["missing"]:
        rows.append(("missing", k))
    for key, entry in m["discord"].items():
        rows.append(("unlisted", key, entry.get("unlisted", "pause")))
        for v, b in entry.get("builds", {}).items():
            rows.append(("compat", key, v, b["status"], b.get("cinder", "-"), 1 if b.get("gate") else 0) + ((b["release"],) if b.get("release") else ()))
            if "url" in b:
                rows.append(("phoenix", key, v, b["size"], b["sha256"], b["url"], 1 if v == entry.get("pin") else 0))
    for r in rows:
        for v in r:
            if "\t" in str(v) or "\n" in str(v):
                raise ValueError(f"tab or newline in {r}")
    return "".join("\t".join(str(v) for v in r) + "\n" for r in rows)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--collect", metavar="DIST", help="gather this checkout's build outputs into DIST and stop")
    ap.add_argument("--dist", help="folder with the release's asset files")
    ap.add_argument("--out", help="empty folder to write the release into")
    ap.add_argument("--compat", default=os.path.join(HERE, "compat.json"), help="default: install/compat.json")
    ap.add_argument("--version", help="Cinder version (default: tools/version.py)")
    ap.add_argument("--build", help="full build id (default: tools/version.py --full)")
    ap.add_argument("--min-updater", help="oldest installed Cinder that may install this release by itself")
    ap.add_argument("--flat", action="store_true", help="every file at the top of OUT (GitHub release assets)")
    ap.add_argument("--notes", metavar="FILE", help="short plain-text changelog (UTF-8) for the update notice")
    ap.add_argument("--notes-url", help="https:// page with the full changelog (the GitHub release)")
    a = ap.parse_args(argv)
    if a.collect:
        collect(a.collect)
        return 0
    if not (a.dist and a.out):
        ap.error("--dist and --out are needed (or --collect DIST)")
    notes = open(a.notes, encoding="utf-8").read() if a.notes else None
    m = make(a.dist, a.out, a.compat, a.version, a.build, min_updater=a.min_updater, flat=a.flat, notes=notes,
             notes_url=a.notes_url)
    print(f"Cinder {m['version']}: {len(m['files'])} files in {a.out}")
    for f in m["files"]:
        print(f"  {f['os']}-{f['arch']:<8} {f['role']:<14} {f['name']} ({f['size']} bytes)")
    if m["missing"]:
        print("  not available yet: " + ", ".join(m["missing"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
