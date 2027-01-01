"""The symbol declarations (patcher/cinder_symbols.py) against every registry and the runtime.

No Phoenix binary is needed: this reads the patchers' registries and the runtime's sources.
The registry checks need the patcher's packages (numpy, pefile, capstone) to import phxpatch and
are skipped, saying so, without them. Run with
`python -m pytest patcher/tests` or, without pytest, `python patcher/tests/test_symbol_decls.py`.

Checked:
  - each platform's registry holds exactly the names declared for it (Windows: plus the pattern
    helpers gen_native_patterns.py generates, which must not be declared);
  - the optional and required sets each platform uses come from the declarations;
  - scanner/src/decls.rs (what `cinder-scan check` reports as required) is generated from them;
  - every name the runtime looks up is declared, and no string in the runtime is one typo away from
    a declared name (the check a generated C++ name header would give, without changing the
    runtime).
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import ast, glob, os, re, sys, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(PATCHER)
RUNTIME = os.path.join(REPO, "runtime")
sys.path.insert(0, PATCHER)
import cinder_symbols as C  # noqa: E402

# Prefixes the runtime composes names with (snprintf "ui_%s" and the like, or string concatenation).
PREFIXES = ("ui_site_chatbar_", "ui_site_", "ui_", "click_", "crash_reports_gate_branch_")
# Names the runtime looks up that no patcher has declared, and why. Keep this short: each entry is a
# feature that can never turn on.
UNDECLARED_LOOKUPS = {
    "click_listeners_push": "click_actions.cpp: no patcher finds it yet; without it plugin clicks use own_push",
}


def _phxpatch():
    try:
        import phxpatch
    except ImportError as e:   # numpy, pefile or capstone missing
        raise unittest.SkipTest(f"needs the patcher's packages: {e}") from None
    return phxpatch


def mac_core_names():
    """The names mac_symbols.build_map_image (build_map's body) writes itself (not through
    native_anchors or mac_ui_symbols)."""
    tree = ast.parse(open(os.path.join(PATCHER, "mac_symbols.py"), encoding="utf-8").read())
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "build_map_image")
    # keys of a finder's result (rest_future(img)["poll"]) are not names
    keys = {id(n.slice) for n in ast.walk(fn) if isinstance(n, ast.Subscript) and isinstance(n.value, ast.Call)}
    out = {n.value for n in ast.walk(fn) if isinstance(n, ast.Constant) and isinstance(n.value, str)
           and id(n) not in keys and re.fullmatch(r"[a-z][a-z0-9_]*_[a-z0-9_]+", n.value)}
    out.discard("rest_future_size")   # a field
    return out


def test_declarations_are_well_formed():
    names = [n for n, _, _ in C.DECLS]
    assert len(names) == len(set(names)), "declared twice: " + str(sorted({n for n in names if names.count(n) > 1}))
    for name, on, req in C.DECLS:
        assert on and set(on) <= set("wlm"), name
        assert set(req) <= set(on), f"{name}: required on a platform it is not on"
        assert not C.is_pattern_helper(name), f"{name}: looks like a generated pattern helper"


def test_windows_registry():
    P = _phxpatch()
    reg = [n for n, _, _ in P.SYMBOLS]
    helpers = {n for n in reg if C.is_pattern_helper(n)}
    assert helpers <= set(P.PATTERNS), f"helpers not from native_patterns: {sorted(helpers - set(P.PATTERNS))}"
    assert set(reg) - helpers == set(C.declared("w")), (
        f"registered, not declared: {sorted(set(reg) - helpers - set(C.declared('w')))}; "
        f"declared, not registered: {sorted(set(C.declared('w')) - set(reg))}")
    assert P.OPTIONAL_SYMBOLS == set(reg) - set(C.required("w"))
    # fails closed: a registered, undeclared symbol is required
    assert all(C.is_declared(n) or C.is_pattern_helper(n) for n in P.OPTIONAL_SYMBOLS)


def test_linux_registry():
    """The Python Linux scan finds every Linux symbol but those only cinder-scan looks for."""
    P = _phxpatch()
    reg = [n for n, _ in P.LINUX_SYMBOLS]
    rust_only = set(C.LINUX_RUST_ONLY)
    assert not set(reg) & rust_only, f"the Python scan has finders for {sorted(set(reg) & rust_only)}: not Rust-only"
    assert set(reg) | rust_only == set(C.declared("l")), (
        f"registered, not declared: {sorted(set(reg) - set(C.declared('l')))}; "
        f"declared, not registered: {sorted(set(C.declared('l')) - set(reg) - rust_only)}")
    assert P.LINUX_OPTIONAL_SYMBOLS == set(reg) - set(C.required("l"))


RUST_FINDERS = os.path.join(REPO, "scanner", "src", "finders")


def _rust_symbols():
    """cinder-scan's SYMBOLS (scanner/src/finders/mod.rs): the names, in order."""
    text = open(os.path.join(RUST_FINDERS, "mod.rs")).read()
    body = text[text.index("pub const SYMBOLS"):]
    body = body[:body.index("\n];")]
    return re.findall(r'^\s*\("([a-z0-9_]+)", "[a-z_]+", \w+::symbol\),', body, re.M)


def test_rust_linux_registry():
    """cinder-scan finds exactly the Linux symbols, each once, the Rust-only ones last (after the
    Python scan's, so a map keeps the Python scan's order for those)."""
    names = _rust_symbols()
    assert len(names) == len(set(names)), "a symbol twice in cinder-scan's SYMBOLS"
    assert set(names) == set(C.declared("l")), (
        f"in cinder-scan, not declared: {sorted(set(names) - set(C.declared('l')))}; "
        f"declared, not in cinder-scan: {sorted(set(C.declared('l')) - set(names))}")
    k = len(C.LINUX_RUST_ONLY)
    assert names[len(names) - k:] == list(C.LINUX_RUST_ONLY), "the Rust-only symbols must come last, in LINUX_RUST_ONLY's order"
    assert all(C.is_declared(n) and "l" in dict((d[0], d[1]) for d in C.DECLS)[n] for n in C.LINUX_RUST_ONLY)
    assert not set(C.LINUX_RUST_ONLY) & set(C.required("l")), "a Rust-only symbol must not be required"


def test_rust_only_fields_are_found_and_read():
    """Each Rust-only field is written by a cinder-scan finder and read by the runtime."""
    rust = "".join(open(p).read() for p in glob.glob(os.path.join(RUST_FINDERS, "*.rs")))
    sources = dict(runtime_sources())
    runtime = {f for text in sources.values() for f in FIELD.findall(text)}
    # core/menu_layout.h is given the function that reads a field, so its test can give it another
    runtime |= set(re.findall(r'\b(?:at|field)\("([a-z0-9_]+)"', sources[os.path.join("core", "menu_layout.h")]))
    for f in C.LINUX_RUST_ONLY_FIELDS:
        assert f'"{f}"' in rust, f"{f}: no cinder-scan finder writes it"
        assert f in runtime, f"{f}: the runtime does not read it (cinder_field)"


def test_the_fields_a_map_may_lack_say_what_is_off():
    """LINUX_EXTRA_FIELDS: cinder-scan reports each under its own name (extra(), or a note), and each has the sentence a map
    without it carries."""
    import map_notes
    rust = "".join(open(p).read() for p in glob.glob(os.path.join(RUST_FINDERS, "*.rs")))
    assert set(C.LINUX_EXTRA_FIELDS) == set(map_notes.EXTRAS) == set(re.findall(r'(?:super::extra\(s, |\bs\.note\()"(\w+)"', rust)) - {"fields"}
    assert set(C.LINUX_EXTRA_FIELDS) <= set(C.LINUX_RUST_ONLY_FIELDS)
    for field, why in map_notes.EXTRAS.items():
        m = {"discord": {"platform": "linux", "arch": "x64"}, "symbols": {}, "fields": {}, "missing": [field]}
        said = map_notes.explain(m)
        assert said["missing"] == [] and said["not_in_this_build"] == {field: why} and map_notes.odd(said) is None
        assert map_notes.odd({**said, "fields": {field: 8}})                       # found and not found
        assert map_notes.reason(field, {**m, "fields": {field: 0}}) is None        # 0 is a value, too
        assert map_notes.reason(field, {**m, "discord": {"platform": "win", "arch": "x64"}}) is None


def test_oracle_skips_only_the_rust_only_names(tmp_path=None):
    """scanner/tests/oracle.py: a Rust map with the Rust-only symbols and fields is the Python one;
    any other difference is not."""
    import json, pathlib, subprocess, tempfile
    if tmp_path is None:   # the minimal runner below
        tmp_path = pathlib.Path(tempfile.mkdtemp())
    oracle = os.path.join(REPO, "scanner", "tests", "oracle.py")
    sym = {"a": {"rva": 1, "head": "00"}}
    py = {"map": {"symbols": dict(sym), "fields": {"f": 1}}, "errors": []}
    extra_s = {n: {"rva": 2 + i, "head": "11"} for i, n in enumerate(C.LINUX_RUST_ONLY)}
    extra_f = {n: 3 for n in C.LINUX_RUST_ONLY_FIELDS}

    def run(rust):
        (tmp_path / "r.json").write_text(json.dumps(rust))
        (tmp_path / "p.json").write_text(json.dumps(py))
        return subprocess.run([sys.executable, oracle, str(tmp_path / "r.json"), str(tmp_path / "p.json")],
                              capture_output=True, text=True)

    r = run({"symbols": {**sym, **extra_s}, "fields": {"f": 1, **extra_f}})
    assert r.returncode == 0, r.stdout
    assert "rust only" in r.stdout
    r = run({"symbols": {**sym, **extra_s, "b": {"rva": 9, "head": "22"}}, "fields": {"f": 1, **extra_f}})
    assert r.returncode == 1, r.stdout
    r = run({"symbols": {**sym, **extra_s}, "fields": {"f": 1, **extra_f, "g": 4}})
    assert r.returncode == 1, r.stdout


def test_scanner_decls_are_current():
    """scanner/src/decls.rs, the groups and required set `cinder-scan check` reports, is generated
    from these declarations (scanner/gen_decls.py); a cargo test checks it against the finders."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("gen_decls", os.path.join(REPO, "scanner", "gen_decls.py"))
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)
    with open(gen.OUT, encoding="utf-8", newline="") as f:
        assert f.read() == gen.render(), "scanner/src/decls.rs is stale: run python3 scanner/gen_decls.py"


def test_group_titles_are_unique():
    titles = [C.group_title(h) for h, _ in C.GROUPS]
    assert len(titles) == len(set(titles)) and all(titles), titles


def test_mac_registry():
    import native_anchors
    ui = set(_mac_ui_symbols())
    core = mac_core_names()
    gates = {n for n in C.declared("m") if n.startswith("crash_reports_gate_branch_")}   # crash_gate_branches(): 1..4
    reg = ui | core | set(native_anchors.ANCHORS) | gates
    assert reg == set(C.declared("m")), (
        f"registered, not declared: {sorted(reg - set(C.declared('m')))}; "
        f"declared, not registered: {sorted(set(C.declared('m')) - reg)}")
    assert set(C.required("m")) <= core | {"crash_reports_gate_branch"}, "mac requires a symbol only optional finders give"


def _mac_ui_symbols():
    """mac_ui_symbols.SYMBOLS, read from the source (the module itself needs macho)."""
    tree = ast.parse(open(os.path.join(PATCHER, "mac_ui_symbols.py"), encoding="utf-8").read())
    node = next(n for n in tree.body if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "SYMBOLS")
    return ast.literal_eval(node.value)


def runtime_sources():
    for p in glob.glob(os.path.join(RUNTIME, "**", "*"), recursive=True):
        rel = os.path.relpath(p, RUNTIME)
        if p.endswith((".cpp", ".mm", ".h")) and not rel.startswith(("third_party", "test", "out")):
            yield rel, open(p, encoding="utf-8", errors="replace").read()


LOOKUP = re.compile(r'cinder_(?:symbol|symbol_opt|symbol_unchecked|symbol_head|hook)\s*\(\s*"([^"]+)"')
LITERAL = re.compile(r'"([a-z][a-z0-9]*(?:_[a-z0-9]+)+)"')   # snake_case, at least one underscore
WORD = re.compile(r'"([a-z][a-z0-9_]*)"')                     # also the short table entries ("div", "gift")
FIELD = re.compile(r'cinder_field(?:_opt)?\s*\(\s*"([^"]+)"')


def _expand(s):
    return [s] + [p + s for p in PREFIXES]


def _near(a, b):
    """Edit distance at most 1 (a swap counts as 1)."""
    if a == b or abs(len(a) - len(b)) > 1:
        return False
    if len(a) == len(b):
        d = [i for i in range(len(a)) if a[i] != b[i]]
        return len(d) == 1 or (len(d) == 2 and d[1] == d[0] + 1 and a[d[0]] == b[d[1]] and a[d[1]] == b[d[0]])
    s, l = (a, b) if len(a) < len(b) else (b, a)
    return any(l[:i] + l[i + 1:] == s for i in range(len(l)))


def test_runtime_lookups_are_declared():
    declared = {n for n, _, _ in C.DECLS}
    bad = []
    for rel, text in runtime_sources():
        for name in LOOKUP.findall(text):
            if name not in declared and name not in UNDECLARED_LOOKUPS:
                bad.append(f"{rel}: looks up {name!r}, which no patcher declares")
    assert not bad, "\n".join(bad)


def test_runtime_has_no_near_miss_names():
    declared = {n for n, _, _ in C.DECLS} | set(UNDECLARED_LOOKUPS)
    fields = {f for _, text in runtime_sources() for f in FIELD.findall(text)}
    bad = []
    for rel, text in runtime_sources():
        for lit in set(LITERAL.findall(text)) - fields:
            cands = _expand(lit)
            if any(c in declared for c in cands):
                continue
            close = sorted({d for c in cands for d in declared if _near(c, d)})
            if close:
                bad.append(f"{rel}: {lit!r} is one edit from {close}")
    assert not bad, "\n".join(bad)


def _initializers(text):
    """The string literals of each brace initializer (`= { ... };`), as lists."""
    for m in re.finditer(r"=\s*\{", text):
        depth, i = 0, m.end() - 1
        while i < len(text):
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            if depth == 0:
                break
            i += 1
        yield re.findall(r'"((?:[^"\\]|\\.)*)"', text[m.end():i])


def _resolves(s, names):
    return any(c in names for c in _expand(s))


def test_runtime_name_tables_are_declared():
    """A table holding any declared name (in full or after a prefix) is a symbol table: every
    identifier in it must be declared (the lookups through "ui_%s" and the like)."""
    names = {n for n, _, _ in C.DECLS} | set(UNDECLARED_LOOKUPS)
    bad = []
    for rel, text in runtime_sources():
        for strings in _initializers(text):
            ids = [x for x in strings if re.fullmatch(r"[a-z][a-z0-9_]*", x)]
            # a table of symbols: most of its identifiers are names (a lone match could be chance)
            hits = [x for x in ids if _resolves(x, names)]
            if not hits or len(hits) * 2 < len(ids):
                continue
            bad += [f"{rel}: table entry {x!r} is not a declared symbol" for x in ids if not _resolves(x, names)]
    assert not bad, "\n".join(bad)


def unused_declared():
    """Declared names no runtime source mentions (in full or after a prefix): informational."""
    seen = set()
    for _, text in runtime_sources():
        for lit in WORD.findall(text):
            seen.update(_expand(lit))
    if "crash_reports_gate_branch" in seen:   # _2.. are composed with std::to_string
        seen.update(f"crash_reports_gate_branch_{i}" for i in range(2, 9))
    return [n for n, _, _ in C.DECLS if n not in seen]


if __name__ == "__main__":  # minimal runner when pytest is not installed
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except unittest.SkipTest as e:
                print(f"skip  {name}: {e}")
            except AssertionError as e:
                failed += 1
                print(f"FAIL  {name}: {e}")
    print("declared, no runtime lookup:", ", ".join(unused_declared()) or "none")
    sys.exit(1 if failed else 0)
