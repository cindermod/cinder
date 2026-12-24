"""install/make_manifest.py: the default <version>/ layout and the flat one for GitHub releases.

Run with `python -m pytest install/tests` or `python install/tests/test_make_manifest.py`.
"""
import json, os, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
import testguard  # noqa: E402

testguard.start_alone()   # before the code under test works out its paths
sys.path.insert(0, os.path.dirname(HERE))
import make_manifest  # noqa: E402

COMPAT = os.path.join(os.path.dirname(HERE), "compat.json")
ASSETS = ("cinder-windows-x86_64.zip", "cindercore-windows-x86_64.dll", "cinder-linux-x86_64.tar.gz")


def _release(**kw):
    tmp = tempfile.mkdtemp()
    dist, out = os.path.join(tmp, "dist"), os.path.join(tmp, "out")
    os.makedirs(dist)
    for n in ASSETS:
        with open(os.path.join(dist, n), "wb") as f:
            f.write(n.encode())
    m = make_manifest.make(dist, out, COMPAT, version="0.15.0", build="0.15.0+abc", now="2026-12-19T00:00:00Z", **kw)
    return m, out


def test_default_layout_is_unchanged():
    m, out = _release()
    for f in m["files"]:
        assert os.path.isfile(os.path.join(out, *f["url"].split("/")))
        if f["role"] != "script":
            assert f["url"] == f"0.15.0/{f['name']}"
    assert "notes" not in m and "notes_url" not in m


def test_flat_layout_for_github_release_assets():
    m, out = _release(flat=True)
    assert not os.path.exists(os.path.join(out, "0.15.0"))
    for f in m["files"]:
        assert f["url"] == f["name"] and os.path.isfile(os.path.join(out, f["name"]))
    names = sorted(os.listdir(out))
    assert len(names) == len(set(n.lower() for n in names))   # one folder of assets, no clashes
    sums = open(os.path.join(out, "SHA256SUMS")).read()
    assert "cinder-windows-x86_64.zip" in sums and "/" not in sums.replace("0.15.0+", "")


def test_a_discord_known_not_to_work():
    listed = {"windows-x86_64": {"builds": {"2.0.7": {"status": "bad", "note": "made up"}}}}
    assert make_manifest.check_compat(listed) == listed
    text = make_manifest.manifest_text({"schema": 1, "version": "1.0.0", "build": "1.0.0", "files": [], "missing": [], "discord": listed})
    assert "compat\twindows-x86_64\t2.0.7\tbad\t-\t0\n" in text
    wrong = ({"linux-x86_64": listed["windows-x86_64"]}, {"macos-arm64": listed["windows-x86_64"]},     # their installers don't know it
             {"windows-x86_64": {"pin": "2.0.7", **listed["windows-x86_64"]}},
             {"windows-x86_64": {"builds": {"2.0.7": {"status": "bad", "cinder": "1.0.0"}}}})
    for compat in wrong:
        try:
            make_manifest.check_compat(compat)
            raise AssertionError(f"accepted {compat}")
        except ValueError:
            pass


def test_notes_go_into_manifest_json_only():
    m, out = _release(flat=True, notes="Fixes:\r\n- the crash at start\r\n",
                      notes_url="https://github.com/cindermod/cinder/releases/tag/v0.15.0")
    j = json.load(open(os.path.join(out, "manifest.json"), encoding="utf-8"))
    assert j["notes"] == "Fixes:\n- the crash at start" and j["notes_url"].endswith("v0.15.0")
    txt = open(os.path.join(out, "manifest.txt"), encoding="utf-8").read()
    assert "crash at start" not in txt      # install.sh's records stay as they are


def test_the_release_ids_of_linux_builds():
    """cinder --status and install.sh name a build by the id in its binary: both have the same list."""
    sys.path.insert(0, os.path.join(HERE, "..", "..", "patcher"))
    import linux
    builds = json.load(open(COMPAT, encoding="utf-8"))["linux-x86_64"]["builds"]
    assert {b["release"]: v for v, b in builds.items()} == linux.RELEASES
    text = open(os.path.join(_release()[1], "manifest.txt"), encoding="utf-8").read()
    for release, build in linux.RELEASES.items():
        assert f"compat\tlinux-x86_64\t{build}\t" in text and f"\t0\t{release}\n" in text


def test_notes_checked():
    for bad in (dict(notes="x" * (make_manifest.NOTES_MAX + 1)), dict(notes_url="http://example.com/x")):
        try:
            _release(**bad)
        except ValueError:
            continue
        raise AssertionError(f"accepted {list(bad)}")


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as e:   # noqa: BLE001
                fails += 1
                print(f"FAIL {name}: {e!r}")
    sys.exit(1 if fails else 0)
