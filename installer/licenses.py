"""The licenses that go out with a frozen Cinder (Cinder.exe, Cinder.app): Cinder's own LICENSE and
THIRD_PARTY_NOTICES.md, and those of what PyInstaller freezes into it, taken from the installed packages
the build really uses. A license that can't be found stops the build.

  python installer/licenses.py FOLDER        write FOLDER/LICENSE, THIRD_PARTY_NOTICES.md and licenses/<package>.txt
"""
import importlib.metadata
import os
import re
import shutil
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PACKAGES = {"win32": ("numpy", "capstone", "pefile", "truststore", "brotli", "pyinstaller"),      # requirements-build.txt
            "darwin": ("numpy", "capstone", "truststore", "pyinstaller")}                      # installer/mac/build.sh
_NAME = re.compile(r"(licen[cs]e|copying|notice|copyright)", re.I)


def python_license():
    """Python's own LICENSE.txt. The one of python.org's Windows build also covers what comes with it
    (OpenSSL, Tcl/Tk, bzip2, ...)."""
    v = f"python{sys.version_info.major}.{sys.version_info.minor}"
    for path in (os.path.join(sys.base_prefix, "LICENSE.txt"), os.path.join(os.path.dirname(os.__file__), "LICENSE.txt"),
                 os.path.join(sys.base_prefix, "lib", v, "LICENSE.txt")):
        if os.path.isfile(path):
            return path
    raise SystemExit("Python's LICENSE.txt was not found: it has to go out with the frozen Python")


def package_licenses(name, find=importlib.metadata.distribution):
    """[(path in the package, file)] of the license files a package was installed with."""
    out = []
    for f in find(name).files or ():
        base = f.name
        if _NAME.search(base) and not base.endswith((".py", ".pyc", ".pyi")):
            path = str(f.locate())
            if os.path.isfile(path):
                out.append((str(f).replace("\\", "/"), path))
    return out


def write(folder, packages=None, find=importlib.metadata.distribution, python=python_license):
    """Put them all into folder. Returns the packages' names."""
    packages = PACKAGES[sys.platform] if packages is None else packages
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copyfile(os.path.join(REPO, name), os.path.join(folder, name))
    os.makedirs(os.path.join(folder, "licenses"), exist_ok=True)
    shutil.copyfile(python(), os.path.join(folder, "licenses", "Python.txt"))
    for name in packages:
        files = package_licenses(name, find)
        if not files:
            raise SystemExit(f"no license file in the installed package {name}: it has to go out with Cinder "
                             "(install it from its wheel on pypi.org, or add its license to THIRD_PARTY_NOTICES.md)")
        texts = {}      # text: the files that have it (numpy carries some twice)
        for rel, path in files:
            with open(path, encoding="utf-8", errors="replace") as f:
                texts.setdefault(f.read().strip(), []).append(rel)
        with open(os.path.join(folder, "licenses", f"{name}.txt"), "w", encoding="utf-8", newline="\n") as f:
            for text, rels in texts.items():
                f.write("\n".join(f"==== {r}" for r in rels) + f"\n\n{text}\n\n")
    return list(packages)


if __name__ == "__main__":
    if len(sys.argv) != 2 or not os.path.isdir(sys.argv[1]):
        sys.exit(__doc__)
    print("licenses: Cinder, Python, " + ", ".join(write(sys.argv[1])))
