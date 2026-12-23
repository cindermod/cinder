"""The progress window's texts (patcher/progress_text.py) against the symbol declarations and patches.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_progress_text.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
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



# ---- the scan's detail channel (progress-detail.txt) and headline

def test_every_declared_symbol_has_a_named_group():
    names = [n for n, _, _ in C.DECLS]
    assert all(T.group(n) for n in names)
    other = [n for n in names if T.group(n) == T.OTHER]
    assert len(other) <= 5, "put these in a GROUPS entry: " + ", ".join(other)
    assert T.group("modal_open_fn") == T.group("modal_open")


def test_headline_fits_the_window_and_names_groups():
    names = [n for n, _, _ in C.DECLS]
    line = T.scan_headline(names)
    assert len(line) <= T.MAX_LINE and line.startswith(f"Looking for {len(names)} Discord functions (")
    assert T.groups(names)[0] in line and line.endswith(", ...)")
    many = names * 5   # 999+ functions still fit
    assert len(T.scan_headline(many)) <= T.MAX_LINE
    assert T.scan_headline(["settings_sidebar"]) == "Looking for 1 Discord functions (settings)"
    assert T.scan_headline(names, reused=True).startswith(f"Reusing {len(names)} Discord functions")
    assert T.scan_headline([]) == "Looking for 0 Discord functions"
    wide = T.scan_headline(names, width=400)
    assert all(g in wide for g in T.groups(names)) and "..." not in wide


def _records(path):
    with open(path, encoding="utf-8") as f:
        return [T.parse_record(l) for l in f]


def test_scan_report_records(tmp_path):
    path = str(tmp_path / "sub" / T.DETAIL_FILE)
    logged = []
    r = T.ScanReport(path, log=logged.append)
    head = r.start(["settings_sidebar", "toast_show", "spotify_auto_pause_poll"])
    assert head.startswith("Looking for 3 Discord functions")
    r.look(0, 3, "settings_sidebar")
    r.hit("settings_sidebar", 0x14a3b20)
    r.hit("settings_sidebar", 0x1)                     # reported once
    r.miss("toast_show", "no unique match\tat all\n", optional=False)
    r.miss("spotify_auto_pause_poll", "", optional=True)
    r.miss("settings_sidebar", "late")                 # found already: not missing
    res = r.done()
    with open(path, "rb") as f:
        raw = f.read()
    assert b"\r" not in raw and raw.endswith(b"\n")
    lines = raw.decode().splitlines()
    assert all("\t\t" not in l and not l.endswith("\t") for l in lines), "no empty field"
    recs = _records(path)
    assert recs[0] == ["scan", "3", "settings, notices, voice", "0"]   # 0 is written, not dropped
    assert recs[1] == ["look", "1", "3", "settings_sidebar", "the settings sidebar"]
    assert recs[2] == ["found", "settings_sidebar", "0x14a3b20", "the settings sidebar"]
    assert recs[3] == ["missing", "toast_show", "required", "the pop-up notice (toast)", "no unique match at all"]
    assert recs[4] == ["missing", "spotify_auto_pause_poll", "optional", "the Spotify auto-pause check", ""]
    assert recs[5] == ["done", "1", "3", "spotify_auto_pause_poll", "toast_show"]
    assert len(recs) == 6
    assert res["found"] == 1 and res["total"] == 3 and res["at"] == {"settings_sidebar": "0x14a3b20"}
    assert [m["id"] for m in res["missing"]] == ["toast_show", "spotify_auto_pause_poll"]
    assert res["missing"][0]["optional"] is False and res["missing"][1]["why"] == ""
    assert logged[-1] == ("found 1 of 3 Discord functions; required missing: toast_show; "
                          "optional missing: spotify_auto_pause_poll")
    assert any(l == "found settings_sidebar (the settings sidebar) at 0x14a3b20" for l in logged)


def test_scan_report_done_with_only_required_missing_keeps_its_fields(tmp_path):
    """A POSIX sh `read` with a tab IFS merges empty fields: "-" keeps the required ids in place."""
    path = str(tmp_path / T.DETAIL_FILE)
    r = T.ScanReport(path)
    r.start(["settings_sidebar"])
    r.miss("settings_sidebar", "gone", optional=False)
    r.done()
    with open(path, encoding="utf-8") as f:
        last = f.read().splitlines()[-1]
    assert last == "done\t0\t1\t-\tsettings_sidebar"
    assert T.parse_record(last) == ["done", "0", "1", "", "settings_sidebar"]


def test_scan_report_reused_and_no_file(tmp_path):
    path = str(tmp_path / T.DETAIL_FILE)
    with open(path, "w") as f:
        f.write("stale\n")
    r = T.ScanReport(path)
    r.start(["ui_div"], reused=True)
    r.hit("ui_div", 16)
    r.done()
    assert _records(path) == [["scan", "1", "widgets", "1"], ["found", "ui_div", "0x10", "Discord's basic box widget"],
                              ["done", "1", "1", "", ""]]
    quiet = T.ScanReport(None)        # no file: still keeps the result
    quiet.start(["ui_div"])
    quiet.hit("ui_div", 1)
    assert quiet.done()["found"] == 1
    bad = T.ScanReport(str(tmp_path / "f" / "x"))
    open(str(tmp_path / "f2"), "w").close()
    blocked = T.ScanReport(str(tmp_path / "f2" / "x"))   # a file where the folder should be: never raises
    blocked.start(["ui_div"]); blocked.hit("ui_div", 1); blocked.done()
    assert bad.path and blocked.path is None


def test_linux_reused_scan_has_the_fresh_scans_totals(tmp_path):
    """A --repair right after a scan said "Reusing 81" and "found 77 of 81" where the scan said 83:
    the reuse counted only cached errors of declared functions. It reports the scan's own names now."""
    import json
    from unittest import mock
    import linux
    names = ["ui_div", "paint_line", "text_align_x", "rest_request"]
    cache = str(tmp_path / "symbols-cache.json")
    with mock.patch.object(linux, "sha256_file", lambda p: "e" * 64):   # the scanner's hash too, when one is built
        with open(cache, "w") as f:
            json.dump({"e" * 64: {"patcher": linux.patcher_hash(), "names": names, "optional": ["paint_line", "text_align_x"],
                                  "map": {"symbols": {"ui_div": {"rva": 16}, "rest_request": {"rva": 32}}},
                                  "errors": [["paint_line", "no match"]]}}, f)
        linux.symbol_map("phoenix", cache)
    recs = [line.rstrip("\n").split("\t") for line in open(tmp_path / T.DETAIL_FILE, encoding="utf-8")]
    assert recs[0][:2] == ["scan", "4"] and recs[0][3] == "1"
    assert recs[-1][:3] == ["done", "2", "4"] and set(recs[-1][3].split(",")) == {"paint_line", "text_align_x"}
    assert recs[-1][4] == "-"
    assert ["missing", "text_align_x", "optional"] == [r for r in recs if r[0] == "missing"][1][:3]


def test_records_are_ascii():
    """install.sh cuts list lines with `cut -c`, which counts bytes on some systems."""
    for name in [n for n, _, _ in C.DECLS]:
        assert T.describe(name).isascii(), name
    for g, _ in T.GROUPS:
        assert g.isascii()


if __name__ == "__main__":
    import traceback
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                if fn.__code__.co_argcount:
                    import pathlib, tempfile
                    fn(pathlib.Path(tempfile.mkdtemp()))
                else:
                    fn()
                print(f"ok    {name}")
            except AssertionError:
                failed += 1
                print(f"FAIL  {name}")
                traceback.print_exc()
    sys.exit(1 if failed else 0)
