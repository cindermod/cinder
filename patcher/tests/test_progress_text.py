"""The progress window's texts (patcher/progress_text.py) against the symbol declarations and patches.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_progress_text.py`.
"""
import os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import cinder_symbols as C  # noqa: E402
import progress_text as T  # noqa: E402

WORST = (998, 999)   # the widest "(i of n)" a scan could show


def test_every_declared_symbol_has_a_description():
    missing = [n for n, _, _ in C.DECLS if n not in T.DESCRIPTIONS]
    assert not missing, "no description: " + ", ".join(missing)


def test_no_description_for_an_undeclared_symbol():
    stale = sorted(set(T.DESCRIPTIONS) - {n for n, _, _ in C.DECLS})
    assert not stale, "described but not declared: " + ", ".join(stale)


def test_every_registered_symbol_reads_as_words():
    """Every name a finder reports (Windows, Linux, mac core and UI) gets a description or, for the
    generated pattern helpers, the helper text: never the raw id."""
    names = set()
    try:
        import phxpatch
        names |= {n for n, _, _ in phxpatch.SYMBOLS} | {n for n, _ in phxpatch.LINUX_SYMBOLS}
    except ImportError:   # numpy, pefile, capstone missing: the declarations still cover it
        pass
    try:
        import mac_ui_symbols
        names |= set(mac_ui_symbols.SYMBOLS)
    except ImportError:
        pass
    import native_anchors
    names |= set(native_anchors.ANCHORS)
    for name in sorted(names):
        d = T.describe(name)
        if C.is_pattern_helper(name):
            assert d in (T.HELPER, *T.DESCRIPTIONS.values()), name
        else:
            assert d == T.DESCRIPTIONS.get(name), f"{name}: falls back to {d!r}"


def test_lines_fit_the_window():
    for name, d in T.DESCRIPTIONS.items():
        assert d == d.strip() and d and "_" not in d, name
        line = T.locating(name, *WORST)
        assert len(line) <= T.MAX_LINE, f"{len(line)} > {T.MAX_LINE}: {line}"
    assert len(T.locating("ui_aux_9cd4e10", *WORST)) <= T.MAX_LINE
    for name in T.PATCHES:
        assert len(T.patching(name)) <= T.MAX_LINE, name


def test_every_patch_has_text():
    try:
        import phxpatch
    except ImportError:
        return
    names = [n for n, _, _ in phxpatch.PATCHES] + [v[0] for v in phxpatch.OPTIONAL_PATCHES.values()]
    missing = [n for n in names if n not in T.PATCHES]
    assert not missing, "no patch text: " + ", ".join(missing)


def test_fallbacks_never_raise():
    assert T.describe("some_new_thing") == "some new thing"
    assert T.describe("") == "a Discord function"
    assert T.describe(None) == "a Discord function"
    assert T.describe("ui_aux_1234abc") == T.HELPER
    assert T.describe("modal_open_fn") == T.DESCRIPTIONS["modal_open"]
    assert T.describe("modal_opts_user") == T.DESCRIPTIONS["modal_opts_vtable_lea"]
    assert T.describe("unknown_fn") == T.HELPER
    assert T.locating("settings_sidebar", 0, 215) == "Locating the settings sidebar (1 of 215)"
    assert T.locating("x", 5, 0) == "Locating x (6 of 6)"
    assert T.patching("crash-reports-off", "Discord.exe") == "Patching: turn off crash reports (Discord.exe)"
    assert T.patching("some-new-patch") == "Patching: some new patch"
    long_file = "x" * 80 + ".dll"
    assert T.patching("crash-reports-off", long_file) == "Patching: turn off crash reports"


if __name__ == "__main__":
    import traceback
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except AssertionError:
                failed += 1
                print(f"FAIL  {name}")
                traceback.print_exc()
    sys.exit(1 if failed else 0)
