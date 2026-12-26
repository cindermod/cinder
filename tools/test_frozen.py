"""What installer/build.py leaves out of Cinder.exe, whatever the Python that builds it has: python -m pytest tools/test_frozen.py"""
import os
import re
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_psutil_is_left_out_and_cinder_never_needs_it():
    """numpy.testing imports it when it is there."""
    said = subprocess.run([sys.executable, "-B", "-c", "import build; print(*build.excluded())"], cwd=os.path.join(REPO, "installer"),
                          capture_output=True, text=True, check=True).stdout.split()
    assert said[::2] == ["--exclude-module"] * (len(said) // 2)
    assert "psutil" in said[1::2]
    for folder in ("launcher", "patcher"):
        for name in os.listdir(os.path.join(REPO, folder)):
            if name.endswith(".py"):
                with open(os.path.join(REPO, folder, name), encoding="utf-8") as f:
                    assert not re.search(r"^\s*(?:import|from)\s+psutil\b", f.read(), re.M), f"{folder}/{name} needs psutil"
