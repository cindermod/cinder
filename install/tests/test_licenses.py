"""installer/licenses.py: what goes out with a frozen Cinder carries its licenses. Made-up packages."""
import os
import pathlib
import re
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, "installer"))
import licenses  # noqa: E402


class Dist:
    def __init__(self, root, files):
        for rel, text in files.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_text(text, encoding="utf-8")

        class File(pathlib.PurePosixPath):
            def locate(self):
                return root / str(self)
        self.files = [File(rel) for rel in files]


@pytest.fixture
def out(tmp_path):
    (tmp_path / "out").mkdir()
    (tmp_path / "py.txt").write_text("PSF")
    return tmp_path / "out"


def write(out, **packages):
    dists = {n: Dist(out.parent / n, f) for n, f in packages.items()}
    return licenses.write(str(out), list(packages), dists.__getitem__, lambda: str(out.parent / "py.txt"))


def test_every_package_brings_its_license(out):
    write(out, num={"num/core.py": "code", "num.dist-info/LICENSE.txt": "BSD num", "num/lib/COPYING": "zlib part",
                    "num/lib2/COPYING": "zlib part", "num/license.py": "code"},
          cap={"cap.dist-info/licenses/LICENSE": "BSD cap"})
    text = (out / "licenses" / "num.txt").read_text(encoding="utf-8")
    assert "BSD num" in text and text.count("zlib part") == 1 and "num/lib2/COPYING" in text and "code" not in text
    assert "BSD cap" in (out / "licenses" / "cap.txt").read_text(encoding="utf-8")
    assert (out / "licenses" / "Python.txt").read_text() == "PSF"
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        with open(os.path.join(REPO, name), "rb") as f:
            assert (out / name).read_bytes() == f.read()


def test_a_package_without_a_license_stops_the_build(out):
    with pytest.raises(SystemExit, match="no license file in the installed package cap"):
        write(out, cap={"cap/x.py": "code"})


def test_the_lists_name_what_the_builds_freeze():
    """Every package of the build's requirements, but Pillow: it only draws the icon. What PyInstaller needs itself isn't frozen."""
    names = set()
    for path in ("patcher/requirements-scan.txt", "installer/requirements-build.txt"):
        with open(os.path.join(REPO, path), encoding="utf-8") as f:
            frozen = f.read().split("# What PyInstaller needs itself")[0]
        names |= {name.lower() for name in re.findall(r"^[A-Za-z0-9_.]+", frozen, re.M)}
    assert set(licenses.PACKAGES["win32"]) == names - {"pillow"}
    with open(os.path.join(REPO, "installer", "mac", "build.sh"), encoding="utf-8") as f:
        mac = re.search(r'-c "import ([^"]+)"', f.read()).group(1)
    assert set(licenses.PACKAGES["darwin"]) == {n.strip().lower() for n in mac.split(",")}
