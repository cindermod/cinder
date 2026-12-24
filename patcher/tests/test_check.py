"""patcher/check.py's report, exit codes and baseline diff, on made-up finder results (no Phoenix
binary, no numpy/pefile/capstone). The report must match `cinder-scan check`'s line for line; that is
checked on a real build by running both (docs/discord-updates.md, "Checking a build").

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_check.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import io, json, os, sys, tempfile
from contextlib import redirect_stderr, redirect_stdout

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import check  # noqa: E402
import cinder_symbols as C  # noqa: E402

SHA = "e2779f8468c803d68079e3d3eab37e5bf5f9c99a1d798cc6db587c1039d63a91"


def linux(found, errors=(), absent=(), looked=None, fields=(("text_run_size", 0x30), ("neg", -8))):
    looked = looked or ["crash_reports_gate_branch", "crash_reports_gate_branch_3", "gateway_peek", "ui_div"]
    syms = {n: (0x1000 * (i + 1), "55" * 16) for i, n in enumerate(found)}
    return check.build_report("phoenix", "elf", "linux", "linux-" + SHA[:12], SHA, looked, syms, errors, absent, fields)


def test_text_report():
    rep = linux(["crash_reports_gate_branch", "ui_div"], errors=[("gateway_peek", "gateway_peek: expected 1, found 0"),
                ("fields", "no viewport")], absent=[("crash_reports_gate_branch_3", "crash gate: no branch 3")])
    assert check.human(rep) == f"""\
check: phoenix
linux elf, linux-e2779f8468c8, sha256 {SHA}

Startup safety (1 of 3 found)
  found    0x00001000  required  crash_reports_gate_branch
  missing  -           optional  crash_reports_gate_branch_3: crash gate: no branch 3
  MISSING  -           required  gateway_peek: gateway_peek: expected 1, found 0

Native pages (1 of 1 found)
  found    0x00002000  optional  ui_div

Fields (2)
  text_run_size = 0x30
  neg = -0x8

Field errors (1)
  fields: no viewport

1 of 2 required found, 1 optional missing
"""
    assert check.exit_code(rep) == check.EXIT_MISSING


def test_required_and_groups_come_from_cinder_symbols():
    looked = C.declared("l")
    rep = linux(looked, looked=looked)
    rows = check.rows(rep)
    assert [r["name"] for r in rows] == looked   # declaration order
    assert {r["name"] for r in rows if r["required"]} == set(C.required("l"))
    assert [g["title"] for g in rep["groups"]] == [C.group_title(h) for h, ds in C.GROUPS if any("l" in d[1] for d in ds)]
    assert check.exit_code(rep) == check.EXIT_OK
    assert check.summary(rep) == f"{len(C.required('l'))} of {len(C.required('l'))} required found, 0 optional missing"


def test_windows_helpers_are_optional_and_undeclared_names_required():
    looked = ["gateway_peek", "ui_aux_1234", "brand_new_symbol"]
    rep = check.build_report("Discord.exe", "pe", "windows", "windows-x", SHA, looked, {"gateway_peek": (0x10, "55")},
                             extra_groups=[(check.PATCHES_TITLE, check.PATCHES_HEADING, [
                                 {"name": "crash-reports-off", "required": True, "found": (0x20, "90"), "why": None}])])
    titles = [g["title"] for g in rep["groups"]]
    assert titles == ["Startup safety", check.UNDECLARED, check.HELPERS_TITLE, check.PATCHES_TITLE]
    req = {r["name"]: r["required"] for r in check.rows(rep)}
    assert req == {"gateway_peek": True, "brand_new_symbol": True, "ui_aux_1234": False, "crash-reports-off": True}
    assert check.summary(rep) == "2 of 3 required found, 1 optional missing"
    assert check.exit_code(rep) == check.EXIT_MISSING
    # the patches are not symbols: a map never has them, so the baseline diff leaves them out
    d = check.diff(rep, "map.json", {"symbols": {"gateway_peek": {"rva": 0x10, "head": "55"}}})
    assert (d["unchanged"], d["appeared"], d["vanished"]) == (1, [], [])


def test_a_note_on_a_found_symbol_stays_a_note():
    rep = linux(["crash_reports_gate_branch", "gateway_peek"], errors=[("gateway_peek", "tie"), ("misc", "x")])
    assert rep["notes"] == [("gateway_peek", "tie"), ("misc", "x")]


def test_json_report_schema():
    j = check.to_json(linux(["crash_reports_gate_branch", "gateway_peek"]))
    assert list(j) == ["schema", "binary", "format", "platform", "version", "sha256", "ok", "summary", "groups",
                       "fields", "field_errors", "notes", "baseline"]
    assert j["schema"] == "cinder-check/1" and j["ok"] is True
    assert j["summary"] == {"required": 2, "required_found": 2, "optional": 2, "optional_found": 0, "optional_missing": 2,
                            "fields": 2, "field_errors": 0, "text": "2 of 2 required found, 2 optional missing"}
    assert j["groups"][0]["symbols"][1] == {"name": "crash_reports_gate_branch_3", "required": False, "found": False,
                                            "rva": None, "head": None, "why": "not found"}
    assert j["fields"] == {"text_run_size": 48, "neg": -8}
    # serde_json's pretty layout
    assert check.dumps({"a": [], "b": {"c": None}}) == '{\n  "a": [],\n  "b": {\n    "c": null\n  }\n}'


def test_baseline_diff():
    rep = linux(["crash_reports_gate_branch", "gateway_peek", "ui_div"])   # 0x1000, 0x2000, 0x3000
    base = {"version": "linux-old", "symbols": {"crash_reports_gate_branch": {"rva": 0x1000, "head": ""},
                                                "gateway_peek": {"rva": 0x2500, "head": ""},
                                                "crash_reports_gate_branch_3": {"rva": 0x4000, "head": ""}},
            "fields": {"text_run_size": 0x28, "gone": 1, "neg": -8}}
    d = check.diff(rep, "old.json", base)
    assert d["unchanged"] == 1 and d["moved"] == [("gateway_peek", 0x2500, 0x2000)]
    assert d["appeared"] == [("ui_div", 0x3000)] and d["vanished"] == [("crash_reports_gate_branch_3", 0x4000, False)]
    assert d["fields_changed"] == [("text_run_size", 0x28, 0x30)] and d["fields_vanished"] == [("gone", 1)]
    text = check.human(rep)
    assert ("\nAgainst old.json (linux-old): 1 moved, 1 appeared, 1 vanished, 1 unchanged; fields: 1 changed, "
            "0 appeared, 1 vanished, 1 unchanged\n  appeared  ui_div  0x00003000\n"
            "  vanished  crash_reports_gate_branch_3  0x00004000\n  moved     gateway_peek  0x00002500 -> 0x00002000\n"
            "  field     text_run_size  0x28 -> 0x30\n  field -   gone  0x1\n") in text
    assert check.to_json(rep)["baseline"]["symbols"]["moved"] == [{"name": "gateway_peek", "from": 0x2500, "to": 0x2000}]


def test_a_bad_baseline_is_an_error():
    rep = linux(["gateway_peek"])
    for bad in ({"symbols": [1]}, {"symbols": {"a": {"head": "55"}}}, {"symbols": {}, "fields": {"x": "1"}}, []):
        try:
            check.diff(rep, "x.json", bad)
        except check.CheckError:
            continue
        raise AssertionError(f"accepted {bad}")


def test_a_null_baseline_file_is_not_checked():
    # a baseline file holding JSON null is refused (exit 2), not skipped as if none was given
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "null.json")
        with open(path, "w", encoding="utf-8") as f:
            f.write("null")
        real = check.gather
        def gather(binary):
            raise AssertionError("scanned before refusing the baseline")
        check.gather = gather
        try:
            err = io.StringIO()
            with redirect_stdout(io.StringIO()), redirect_stderr(err):
                rc = check.main(["discord-phoenix", "--baseline", path])
        finally:
            check.gather = real
        assert rc == check.EXIT_ERROR, rc
        assert "not a symbol map" in err.getvalue()


def test_kind_of_reads_the_magic():
    with tempfile.TemporaryDirectory() as d:
        def put(rel, data):
            p = os.path.join(d, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(data)
            return p
        elf = put("elf", b"\x7fELF\x02")
        assert check.kind_of(put("Discord.exe", b"MZ\x90\x00"))[0] == "pe"
        app = os.path.join(d, "Discord.app")
        binary = put("Discord.app/Contents/MacOS/Discord", b"\xcf\xfa\xed\xfe")
        assert check.kind_of(app) == ("macho", binary, app)
        assert check.kind_of(binary) == ("macho", binary, app)
        for bad in (put("loose-macho", b"\xcf\xfa\xed\xfe"), put("text", b"hello"), d, os.path.join(d, "missing")):
            try:
                check.kind_of(bad)
            except check.CheckError:
                continue
            raise AssertionError(f"accepted {bad}")
        try:
            check.kind_of(elf)
            raise AssertionError("accepted a Linux build")
        except check.CheckError as e:
            assert "cinder-scan check" in str(e)


def _run(argv, gather=None):
    out, err = io.StringIO(), io.StringIO()
    old = check.gather
    if gather:
        check.gather = gather
    try:
        with redirect_stdout(out), redirect_stderr(err):
            code = check.main(argv)
    finally:
        check.gather = old
    return code, out.getvalue(), err.getvalue()


def test_exit_codes():
    ok = linux(["crash_reports_gate_branch", "gateway_peek"])
    miss = linux(["crash_reports_gate_branch"])
    m = {"version": "v", "symbols": {}, "fields": {}}
    assert _run(["x"], lambda p: (ok, m))[0] == check.EXIT_OK
    code, out, _ = _run(["x"], lambda p: (miss, m))
    assert code == check.EXIT_MISSING and out.endswith("\n1 of 2 required found, 2 optional missing\n")
    code, out, _ = _run(["x", "--json"], lambda p: (miss, m))
    assert code == check.EXIT_MISSING and json.loads(out)["ok"] is False
    # not checked: 2
    assert _run([])[0] == check.EXIT_ERROR
    assert _run(["a", "b"])[0] == check.EXIT_ERROR
    assert _run(["x", "--nope"])[0] == check.EXIT_ERROR
    assert _run(["/nonexistent/Discord.exe"])[0] == check.EXIT_ERROR
    assert _run(["x", "--baseline", "/nonexistent.json"], lambda p: (ok, m))[0] == check.EXIT_ERROR

    def boom(p):
        raise ValueError("pefile could not read it")
    assert _run(["x"], boom)[0] == check.EXIT_ERROR


def test_nothing_looked_for_is_not_a_pass():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "renamed.exe")
        with open(p, "wb") as f:
            f.write(b"MZ")
        old = check.gather_pe
        check.gather_pe = lambda path, sha: dict(fmt="pe", platform="windows", version="w", looked=[], symbols={})
        try:
            code, _, err = _run([p])
        finally:
            check.gather_pe = old
        assert code == check.EXIT_ERROR and "no symbols to look for" in err


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
