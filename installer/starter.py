"""Compiles the small program that starts Cinder.exe from PyInstaller's own source, instead of taking the
ready-made one from its wheel: what goes out was built here, from a source archive with a known hash.

  python installer/starter.py          (build.py does this by itself; needs MSVC)

The archive is the one on pypi.org. For a new PyInstaller change VERSION and SHA256 here (the page of the
release on pypi.org has the hash), the version in requirements-build.txt, and install that version.
"""
import hashlib, os, subprocess, sys, tarfile, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "patcher"))
import net  # noqa: E402  (the system checks the certificates: Python alone refuses good servers on a new Windows)

VERSION = "6.22.3"
SHA256 = "05eb2f5615503e72939a7224d68b4aff572c6b0438ee4a17d0a4b481f399362d"
URL = f"https://files.pythonhosted.org/packages/source/p/pyinstaller/pyinstaller-{VERSION}.tar.gz"
STARTERS = "run.exe", "runw.exe"      # with a console, and without one (Cinder.exe)


def source(folder, archive=None):
    """The archive in folder (downloaded when it isn't there yet). One with another hash stops the build."""
    archive = archive or os.path.join(folder, f"pyinstaller-{VERSION}.tar.gz")
    if not os.path.isfile(archive):
        with urllib.request.urlopen(URL, timeout=120, context=net.context()) as r:
            data = r.read(50_000_000)
        check(data, URL)
        with open(archive, "wb") as f:
            f.write(data)
    with open(archive, "rb") as f:
        check(f.read(), archive)
    return archive


def check(data, where):
    got = hashlib.sha256(data).hexdigest()
    if got != SHA256:
        sys.exit(f"{where} is not PyInstaller {VERSION}'s source: its SHA-256 is {got}, not {SHA256}")


def same_version():
    """The licenses and hooks come from the installed package, so it has to be the same release."""
    from importlib import metadata
    if metadata.version("pyinstaller") != VERSION:
        sys.exit(f"PyInstaller {metadata.version('pyinstaller')} is installed, but installer/starter.py builds {VERSION}: pip install pyinstaller=={VERSION}")


def unpack(archive, folder):
    """PyInstaller's source, without the ready-made starters that are in the archive too."""
    def wanted(member, path):
        return None if member.name.endswith(".exe") or "/PyInstaller/bootloader/Darwin" in member.name else tarfile.data_filter(member, path)
    top = os.path.join(folder, f"pyinstaller-{VERSION}")
    with tarfile.open(archive) as t:
        t.extractall(folder, filter=wanted)
    return top, os.path.join(top, "PyInstaller", "bootloader", "Windows-64bit-intel")


def build(folder, vcvars):
    """Compiles them. Returns the folder to put first on PYTHONPATH: PyInstaller as it is in the archive, with these starters."""
    same_version()
    os.makedirs(folder, exist_ok=True)
    top, ready = unpack(source(folder), folder)
    script = os.path.join(folder, "starter.cmd")
    with open(script, "w") as f:
        f.write(f'@echo off\ncall "{vcvars}" >nul || exit /b 1\ncd /d "{os.path.join(top, "bootloader")}" || exit /b 1\n'
                f'"{sys.executable}" waf --target-arch=64bit all || exit /b 1\n')
    subprocess.run(["cmd", "/c", script], check=True)
    missing = [n for n in STARTERS if not os.path.isfile(os.path.join(ready, n))]
    if missing:
        sys.exit(f"{ready} has no {', '.join(missing)} after the build")
    return top


if __name__ == "__main__":
    import build as installer_build
    print(build(os.path.join(HERE, "out", "starter"), installer_build.VCVARS))
