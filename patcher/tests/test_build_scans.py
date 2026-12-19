"""The plugin finders' code scans against real Phoenix builds, where they are available.

Each scan (NATIVE_FALLBACKS in phxpatch.py, or the symbol's own finder) must find the same
function on every build it was checked on, whether or not that build's pattern still fits, and the
fields the plugins read from those functions must come out as the runtime expects.

The Discord.exe files are not in the repo. Name them in CINDER_TEST_PHOENIX, as build=path pairs
separated by os.pathsep (";" on Windows), e.g.

    CINDER_TEST_PHOENIX=101652=C:/phoenix-2.0.101652/Discord.exe;101989=D:/989/Discord.exe

Builds not named there are skipped. One image is loaded at a time (each is ~300 MB). Run with
`python -m pytest patcher/tests/test_build_scans.py` or `python patcher/tests/test_build_scans.py`.
"""
import gc, os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)

# build: {symbol: rva, field: value}
EXPECTED = {
    "101321": {
        "char_counter_render": 0x670234f, "dm_order_update": 0xaac8790, "profile_roles_section": 0x12033fd,
        "rtc_panel_text": 0x82506fe, "spotify_auto_pause_poll": 0xf8c0c20, "spotify_poll_state": 0x330,
    },
    "101652": {
        "char_counter_render": 0x6bb2d3b, "dm_order_update": 0xb98b4e0, "profile_roles_section": 0x13e9601,
        "rtc_panel_text": 0x8f0a58d, "spotify_auto_pause_poll": 0x1125bc30, "spotify_poll_state": 0x330,
    },
    "101989": {
        "char_counter_render": 0x11f3ca32, "dm_order_update": 0xbe12da0, "profile_roles_section": 0x116921c,
        "rtc_panel_text": 0xa2da2d9, "spotify_auto_pause_poll": 0x11d3e4e0, "spotify_poll_state": 0x3f0,
    },
}
# Fields read from the functions above (FIELDS windows, then ALT_WINDOWS): the same on every build.
FIELDS = {
    "char_counter_remaining": 8, "char_counter_max": 0x30, "char_counter_count": 0x38, "char_counter_flair": 0x40,
    "dm_update_changed": 0x18,
}
DERIVED = ("spotify_poll_state",)


def _exes():
    out = {}
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        build, _, path = item.partition("=")
        if path and os.path.isfile(path):
            out[build.strip()] = path
    return out


def _scan(P, name):
    """The finder that decides on a build the pattern does not fit: the symbol's scan."""
    if name in P.NATIVE_FALLBACKS:
        return P.NATIVE_FALLBACKS[name]
    return dict((n, f) for n, f, _ in P.SYMBOLS)[name]


def check_build(build, path):
    import phxpatch as P
    import fields as F
    from native_fields import FIELDS as WINDOWS
    want = EXPECTED[build]
    img = P.Image(path)
    try:
        bad, syms = [], {}
        for name, rva in want.items():
            if name in DERIVED:
                continue
            for how, fn in (("scan", _scan(P, name)), ("symbol", dict((n, f) for n, f, _ in P.SYMBOLS)[name])):
                try:
                    got = fn(img)
                except P.PatchError as e:
                    bad.append(f"{build} {name} ({how}): {e}")
                    continue
                if got != rva:
                    bad.append(f"{build} {name} ({how}): {got:#x}, want {rva:#x}")
            syms[name] = {"rva": rva}
        for name in DERIVED:
            try:
                got = P.DERIVED_FIELDS[name](img)
            except P.PatchError as e:
                bad.append(f"{build} {name}: {e}")
                continue
            if got != want[name]:
                bad.append(f"{build} {name}: {got:#x}, want {want[name]:#x}")
        for name, value in FIELDS.items():
            spec = WINDOWS[name]
            func = syms.get(spec["func"])
            if not func:
                continue
            got, why = None, None
            for sp in [spec] + F.ALT_WINDOWS.get(name, []):
                try:
                    got = F.find(img, P, func["rva"], sp)
                    break
                except P.PatchError as e:
                    why = why or str(e)
            if got != value:
                bad.append(f"{build} field {name}: {why if got is None else hex(got)}, want {value:#x}")
        return bad
    finally:
        del img
        gc.collect()


def test_build_scans():
    exes = _exes()
    known = {b: p for b, p in exes.items() if b in EXPECTED}
    if not known:
        try:
            import pytest
            pytest.skip("no Phoenix builds named in CINDER_TEST_PHOENIX")
        except ImportError:
            print("skipped: no Phoenix builds named in CINDER_TEST_PHOENIX")
            return
    bad = []
    for build in sorted(known):
        bad += check_build(build, known[build])
    assert not bad, "\n".join(bad)


if __name__ == "__main__":
    test_build_scans()
    print("ok")
