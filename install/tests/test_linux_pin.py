"""The Linux builds in install/compat.json: what is written down about each, and the pin's reference map and docs.

Run with `python -m pytest install/tests` or `python install/tests/test_linux_pin.py`.
"""
import json, os, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(REPO, "patcher"))
import cinder_symbols  # noqa: E402
import linux_discord  # noqa: E402


def text(*path):
    with open(os.path.join(REPO, *path), encoding="utf-8") as f:
        return f.read()


LINUX = json.loads(text("install", "compat.json"))["linux-x86_64"]
PIN = LINUX["pin"]
DOWNLOADS = {v: b for v, b in LINUX["builds"].items() if "url" in b}


def number(version):
    return tuple(int(n) for n in version.split("."))


def test_each_build_has_its_own_data():
    for v, b in DOWNLOADS.items():
        assert b["url"].endswith(f"/distro/phoenix/stable/linux/x64/{v}/full.distro"), v
        assert b.get("release"), f"{v} has no release: a Discord that Cinder didn't download isn't recognized"
    for key in ("url", "sha256", "size", "built", "release"):
        values = [b[key] for b in DOWNLOADS.values()]
        assert len(set(values)) == len(values), f"two builds have the same {key}"


def test_a_newer_build_was_made_later():
    order = sorted(DOWNLOADS, key=number)
    assert order == sorted(DOWNLOADS, key=lambda v: DOWNLOADS[v]["built"])
    assert PIN == order[-1], "a listed build works longer than the pin"


def test_the_note_names_the_day_the_build_ends():
    for v, b in DOWNLOADS.items():
        end = time.gmtime(b["built"] + linux_discord.LIFE)
        assert f"on {end.tm_mday} {time.strftime('%B %Y', end)}." in b["note"], v


def test_the_pin_has_a_reference_map():
    row = re.search(rf"^\| (linux-([0-9a-f]{{12}})\.json) \| stable {re.escape(PIN)} [^|]*\| (\2[0-9a-f]{{52}}) \|", text("scanner", "tests", "golden", "README.md"), re.M)
    assert row, f"scanner/tests/golden/README.md has no row for {PIN}"
    m = json.loads(text("scanner", "tests", "golden", row[1]))
    assert m["version"] == f"linux-{row[2]}"
    missing = set(cinder_symbols.required("linux")) - set(m["symbols"])
    assert not missing, f"the pin's map lacks {sorted(missing)}"


def test_the_docs_name_the_pin():
    size = f"{DOWNLOADS[PIN]['size'] / 1e6:.0f} MB for {PIN}"
    for path, words in (("docs/release-notes-draft.md", f"{PIN} on Linux"), ("docs/ROADMAP.md", f"Linux {PIN} is pinned"), ("docs/install.md", size)):
        assert words in text(*path.split("/")), f"{path} doesn't say \"{words}\""


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
