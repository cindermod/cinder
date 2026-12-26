"""Builds installer/out/CinderInstaller.exe: one file that installs Cinder for the current user.

  python installer/build.py            (runtime\\build.cmd must have built runtime\\out\\cindercore.dll)

Steps: draw the icon, freeze launcher/cinder.py with the patcher into Cinder.exe (PyInstaller,
one folder, no console; its starter is compiled here, starter.py), add cindercore.dll and the licenses
(licenses.py) next to it, pack that folder into payload.bin (format in installer.cpp), then compile installer.cpp with the payload, version and icon as resources.
Needs: pip install -r installer/requirements-build.txt (checked first); MSVC (vcvars64).
brotli: Cinder.exe --expand-brotli unpacks Discord's package for install.ps1 on a Windows
PowerShell 5.1 with no other brotli decoder, so a Cinder.exe without it is not built.
"""
import contextlib, json, os, re, struct, subprocess, sys, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "patcher"))
from buildinfo import OLD_RUNTIME_DLL, RUNTIME_DLL  # noqa: E402
OUT = os.path.join(HERE, "out")
VCVARS = r"C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat"
if os.name == "nt" and not os.path.isfile(VCVARS):   # another edition, or only the Build Tools ("-products *")
    try:
        VCVARS = os.path.join(subprocess.run(
            [os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"), "-latest", "-products", "*",
             "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
            capture_output=True, text=True, check=True).stdout.strip() or "none", r"VC\Auxiliary\Build\vcvars64.bat")
    except (OSError, subprocess.CalledProcessError):
        pass


def version():
    """X.Y.Z+hash, worked out from the commit titles (tools/version.py)."""
    sys.path.insert(0, os.path.join(REPO, "tools"))
    import version as v
    return v.full()


def access_versions(compat=os.path.join(REPO, "install", "compat.json")):
    """"<Discord version> yes|no" per line: whether Cinder can change its "No Access" page, for the checkbox
    in the installer's window (install.ps1 reads the same from the release's manifest)."""
    with open(compat, encoding="utf-8") as f:
        builds = json.load(f)["windows-x86_64"]["builds"]
    return "".join(f"{v} {'yes' if b['gate'] else 'no'}\n" for v, b in builds.items() if "gate" in b)


def draw_icon(path):
    """The Cinder mark (an ember flame) as a multi-size .ico."""
    from PIL import Image, ImageDraw
    S = 256
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((8, 8, S - 8, S - 8), radius=56, fill=(30, 31, 34, 255))

    def flame(cx, top, bottom, half, colour):
        pts = []
        for i in range(41):   # right side: tip down to the bottom, then mirrored
            t = i / 40
            y = top + (bottom - top) * t
            w = half * (1 - (1 - t) ** 2.2) * (1 - t ** 6 * 0.9) ** 0.5
            pts.append((cx + w, y))
        pts += [(2 * cx - x, y) for x, y in reversed(pts)]
        d.polygon(pts, fill=colour)

    flame(128, 36, 222, 78, (242, 107, 42, 255))
    flame(128, 100, 214, 44, (255, 190, 90, 255))
    flame(128, 150, 208, 20, (255, 236, 180, 255))
    im.save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


def requirements(path):
    """The package names in a pip requirements file, with the files it includes (-r)."""
    names = []
    for line in open(path):
        line = line.split("#", 1)[0].strip()
        if line.startswith("-r"):
            names += requirements(os.path.join(os.path.dirname(path), line[2:].strip()))
        elif line:
            names.append(re.split(r"[<>=!~;\[ ]", line, maxsplit=1)[0])
    return names


def need_requirements():
    """Every package of requirements-build.txt (the scanner's, frozen into Cinder.exe, and the build's)."""
    from importlib import metadata
    missing = []
    for name in requirements(os.path.join(HERE, "requirements-build.txt")):
        try:
            metadata.version(name)
        except metadata.PackageNotFoundError:
            missing.append(name)
    if missing:
        sys.exit(f"missing {', '.join(missing)}: pip install -r installer/requirements-build.txt")


def need_brotli():
    try:
        import brotli  # noqa: F401
    except ImportError:
        sys.exit("the brotli module is missing (pip install brotli): Cinder.exe --expand-brotli needs it")


def check_truststore(app):
    """The frozen Cinder.exe carries truststore: without it no update check or map download works on a new
    Windows (patcher/net.py), and nothing would say so."""
    from PyInstaller.archive.readers import CArchiveReader
    exe = os.path.join(app, "Cinder.exe")
    frozen = CArchiveReader(exe).open_embedded_archive("PYZ.pyz").toc
    missing = [m for m in ("net", "truststore", "truststore._windows") if m not in frozen]
    if missing:
        sys.exit(f"{exe} lacks {', '.join(missing)}: https would fail on a new Windows")


def check_brotli(app):
    """The frozen app carries brotli's native module (PyInstaller found it through the hidden import)."""
    for root, _, files in os.walk(app):
        if any(f.lower().startswith("_brotli") and f.lower().endswith(".pyd") for f in files):
            return
    sys.exit(f"{app} has no _brotli*.pyd: Cinder.exe --expand-brotli would not work")


def check_probes(dll):
    """The runtime is one for people: without the research probes."""
    sys.path.insert(0, os.path.join(REPO, "tools"))
    import installer_runtime
    with open(dll, "rb") as f:
        if installer_runtime.has_probes(f.read()):
            sys.exit(f"{dll} was built with the research probes: run runtime\\build.cmd without 'probes'")


def patcher_data():
    """--add-data for every file in buildinfo.PATCHER_FILES: the frozen launcher hashes exactly
    these (buildinfo.patcher_hash) to tell when a build is stale."""
    sys.path.insert(0, os.path.join(REPO, "patcher"))
    import buildinfo
    out = []
    for name in buildinfo.PATCHER_FILES:
        out += ["--add-data", f"{os.path.join(REPO, 'patcher', name)};patcher"]
    return out


# Packages PyInstaller would freeze although Cinder never uses them: only optional imports
# inside numpy (yaml in numpy.__config__.show, charset_normalizer in numpy.f2py) and the standard
# library and numpy.testing (pywin32: logging.handlers' NTEventLogHandler, which falls back without
# it, and numpy.testing's memory helper; psutil: the same helper) lead there.
# requests is not frozen today; it is listed so a future optional import cannot pull it in. tkinter
# stays: the launcher's dialogs use it.
EXCLUDED = ("yaml", "requests", "urllib3", "charset_normalizer", "pywintypes", "pythoncom", "win32api",
            "win32con", "win32evtlog", "win32evtlogutil", "win32pdh", "winerror", "psutil")


def excluded():
    out = []
    for name in EXCLUDED:
        out += ["--exclude-module", name]
    return out


def freeze(icon, ver):
    need_requirements()
    need_brotli()
    work = os.path.join(OUT, "pyi")
    os.makedirs(work, exist_ok=True)
    sys.path.insert(0, HERE)
    import starter
    import version_info
    packager = starter.build(os.path.join(OUT, "starter"), VCVARS)
    env = dict(os.environ, PYTHONPATH=os.pathsep.join(p for p in (packager, os.environ.get("PYTHONPATH")) if p))
    details = os.path.join(work, "Cinder.version")
    with open(details, "w", encoding="utf-8") as f:
        f.write(version_info.pyinstaller("Cinder.exe", ver))
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--windowed", "--noupx", "--name", "Cinder",
                    "--distpath", os.path.join(work, "dist"), "--workpath", os.path.join(work, "build"), "--specpath", work,
                    "--paths", os.path.join(REPO, "patcher"), "--hidden-import", "update", "--hidden-import", "phxpatch", "--hidden-import", "native_patterns",
                    "--hidden-import", "fields", "--hidden-import", "native_fields", "--hidden-import", "cinder_symbols",
                    "--hidden-import", "progress_text", "--hidden-import", "brotli", "--hidden-import", "_brotli",
                    "--hidden-import", "anchor_rules", "--hidden-import", "native_anchors", "--hidden-import", "look_elements",
                    "--hidden-import", "mapapply", "--hidden-import", "map_pubkey", "--hidden-import", "ed25519", "--hidden-import", "net", "--hidden-import", "truststore",
                    *patcher_data(), *excluded(),
                    "--icon", icon, "--version-file", details, os.path.join(REPO, "launcher", "cinder.py")], check=True, env=env)
    app = os.path.join(work, "dist", "Cinder")
    check_program(os.path.join(app, "Cinder.exe"), ver, os.path.join(packager, "PyInstaller", "bootloader", "Windows-64bit-intel", "runw.exe"))
    return app


def check_program(exe, ver, starter=None):
    """The program says what it is (version_info.py), and its code is that of the starter compiled here."""
    import pefile
    import version_info
    with contextlib.closing(pefile.PE(exe)) as pe:
        said = {k.decode(): v.decode() for info in getattr(pe, "FileInfo", []) for part in info for table in getattr(part, "StringTable", [])
                for k, v in table.entries.items()}
        code = [s.get_data() for s in pe.sections if s.Name.startswith(b".text")]
    if said != version_info.fields(os.path.basename(exe), ver):
        sys.exit(f"{exe} has other version details than installer/version_info.py: {said}")
    if starter:
        with contextlib.closing(pefile.PE(starter)) as pe:
            if code != [s.get_data() for s in pe.sections if s.Name.startswith(b".text")]:
                sys.exit(f"{exe} was not made with {starter}")


def write_app_list(app):
    """The list of the app folder's files, for the uninstall (install/make_manifest.py has the format)."""
    sys.path.insert(0, os.path.join(REPO, "install"))
    import make_manifest
    names = [os.path.relpath(os.path.join(root, f), app) for root, _, files in os.walk(app) for f in files]
    with open(os.path.join(app, make_manifest.APP_LIST), "w", encoding="utf-8", newline="\n") as f:
        f.write(make_manifest.app_list(names))


def pack(folder, path):
    n = 0
    with open(path, "wb") as f:
        f.write(b"CNDRPAK1")
        for root, _, files in os.walk(folder):
            for name in sorted(files):
                full = os.path.join(root, name)
                rel = os.path.relpath(full, folder).replace("\\", "/").encode()
                data = open(full, "rb").read()
                f.write(struct.pack("<I", len(rel)) + rel + struct.pack("<Q", len(data)) + data)
                n += 1
        f.write(struct.pack("<I", 0))
    return n


def lzms(raw):
    """Compresses with Windows' own LZMS (cabinet.dll), which the installer undoes with the same API."""
    import ctypes
    cab = ctypes.WinDLL("cabinet")
    h = ctypes.c_void_p()
    if not cab.CreateCompressor(5, None, ctypes.byref(h)):   # COMPRESS_ALGORITHM_LZMS
        raise OSError("CreateCompressor failed")
    try:
        need = ctypes.c_size_t()
        cab.Compress(h, raw, ctypes.c_size_t(len(raw)), None, ctypes.c_size_t(0), ctypes.byref(need))
        out = ctypes.create_string_buffer(need.value)
        if not cab.Compress(h, raw, ctypes.c_size_t(len(raw)), out, need, ctypes.byref(need)):
            raise OSError("Compress failed")
        return out.raw[:need.value]
    finally:
        cab.CloseCompressor(h)


def main():
    dll = os.path.join(REPO, "runtime", "out", RUNTIME_DLL)
    if not os.path.isfile(dll):
        sys.exit(f"runtime\\out\\{RUNTIME_DLL} is missing: run runtime\\build.cmd first")
    check_probes(dll)
    os.makedirs(OUT, exist_ok=True)
    icon = os.path.join(OUT, "cinder.ico")
    draw_icon(icon)
    app = os.path.join(OUT, "pyi", "dist", "Cinder") if "--no-freeze" in sys.argv else freeze(icon, version())
    check_brotli(app)
    check_truststore(app)
    if os.path.isfile(os.path.join(app, OLD_RUNTIME_DLL)):   # --no-freeze: left there by a build from before the new name
        os.remove(os.path.join(app, OLD_RUNTIME_DLL))
    shutil.copy2(dll, os.path.join(app, RUNTIME_DLL))
    sys.path.insert(0, HERE)
    import licenses
    import version_info
    licenses.write(app)     # in the zip (make_manifest.py --collect) and in CinderInstaller.exe
    write_app_list(app)
    n = pack(app, os.path.join(OUT, "payload.bin"))
    raw = open(os.path.join(OUT, "payload.bin"), "rb").read()
    sys.path.insert(0, os.path.join(REPO, "tools"))
    from installer_runtime import runtime_stamp
    payload = b"CNDRLZMS" + struct.pack("<Q", len(raw)) + lzms(raw)
    with open(os.path.join(OUT, "payload.lz"), "wb") as f:
        f.write(payload)
    with open(os.path.join(OUT, "runtime.stamp"), "wb") as f:
        f.write(runtime_stamp(raw, payload))
    ver = version()
    open(os.path.join(OUT, "version.txt"), "w").write(ver)
    with open(os.path.join(OUT, "access.txt"), "w", newline="\n") as f:
        f.write(access_versions() or "\n")   # rc takes no empty file
    with open(os.path.join(OUT, "installer.rc"), "w") as f:
        f.write('100 ICON "cinder.ico"\n1 RCDATA "payload.lz"\n2 RCDATA "version.txt"\n3 RCDATA "runtime.stamp"\n4 RCDATA "access.txt"\n')
        f.write('1 24 "../manifest.xml"\n')
        f.write('5 RCDATA "install.ps1"\n')
        f.write(version_info.resource("CinderInstaller.exe", ver))
    # the script the watcher starts for a Discord version no release supports yet (installer.cpp set_update_check)
    sys.path.insert(0, os.path.join(REPO, "install"))
    from make_manifest import write_script
    write_script(os.path.join(REPO, "install", "install.ps1"), os.path.join(OUT, "install.ps1"))
    script = os.path.join(OUT, "compile.cmd")
    with open(script, "w") as f:
        f.write(f'@echo off\ncall "{VCVARS}" >nul || exit /b 1\ncd /d "%~dp0"\n'
                'rc /nologo installer.rc || exit /b 1\n'
                'cl /nologo /O2 /MT /EHsc /std:c++20 /DUNICODE /D_UNICODE ..\\installer.cpp installer.res '
                '/Fe:CinderInstaller.exe /link /SUBSYSTEM:WINDOWS /DEPENDENTLOADFLAG:0x800 /WX '
                'delayimp.lib /DELAYLOAD:dwmapi.dll /DELAYLOAD:cabinet.dll /DELAYLOAD:gdiplus.dll '
                '/DELAYLOAD:winhttp.dll /DELAYLOAD:bcrypt.dll || exit /b 1\n')
    subprocess.run(["cmd", "/c", script], check=True)
    exe = os.path.join(OUT, "CinderInstaller.exe")
    check_program(exe, ver)
    print(f"built {exe} ({os.path.getsize(exe) // 1024} KiB, {n} files, version {ver})")


if __name__ == "__main__":
    main()
