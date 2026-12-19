"""phxpatch._ui_site with a moved source file (_UI_SITE_MOVED): the account panel site is the one
function with "panelthread" and a panic Location in discord-desktop's ui/user_panel.rs, or, when
there is none (2.0.101989), in discord-desktop-workspace's frame_regions/user_panel.rs. The first
location set wins when it finds the function; two or more functions in a set fail closed.
On stand-ins for the string and location scans, no Discord build needed.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_ui_site_moved.py`.
"""
import os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

OLD = ("discord-desktop", "ui/user_panel.rs")
NEW = ("discord-desktop-workspace", "frame_regions/user_panel.rs")


def find(named, by_loc):
    """The account panel finder, with _string_funcs answering `named` and _crate_location_funcs
    answering by_loc[(crate, path)] (empty for any other file)."""
    keep = P._string_funcs, P._crate_location_funcs
    P._string_funcs = lambda img, text: set(named) if text == "panelthread" else set()
    P._crate_location_funcs = lambda img, crate, path: set(by_loc.get((crate, path), ()))
    try:
        return P._ui_site("ui_site_account_panel")(None)
    except P.PatchError as e:
        return str(e)
    finally:
        P._string_funcs, P._crate_location_funcs = keep


def main():
    cases = [
        ("old file (2.0.101652)", find({0x10, 0x20}, {OLD: {0x10, 0x30}}), 0x10),
        ("moved file (2.0.101989)", find({0x10, 0x20}, {NEW: {0x20, 0x40}}), 0x20),
        ("old file wins over the moved one", find({0x10, 0x20}, {OLD: {0x10}, NEW: {0x20}}), 0x10),
        ("neither: fails", isinstance(find({0x10}, {}), str), True),
        ("two in the old file: fails, the moved one is not tried",
         isinstance(find({0x10, 0x20}, {OLD: {0x10, 0x20}, NEW: {0x10}}), str), True),
        ("two in the moved file: fails", isinstance(find({0x10, 0x20}, {NEW: {0x10, 0x20}}), str), True),
        ("other sites have no moved file", "ui_site_typing" in P._UI_SITE_MOVED, False),
    ]
    bad = 0
    for name, got, want in cases:
        ok = got == want
        bad += not ok
        print(("PASS " if ok else "FAIL ") + name + ("" if ok else f": got {got!r}, want {want!r}"))
    print(f"{len(cases) - bad}/{len(cases)} passed")
    return 1 if bad else 0


def test_ui_site_moved():
    assert main() == 0


if __name__ == "__main__":
    sys.exit(main())
