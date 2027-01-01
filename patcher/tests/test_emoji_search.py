"""phxpatch.sym_emoji_search and sym_emoji_rows_drop (NoServerEmojis,
runtime/plugins/noServerEmojis/native.cpp).

On code made up here: the search is emoji_query's one call handed its out Vec (the register kept
from rcx) and has no other caller; the row drop is what emoji_query's callers truncate with
(`imul rcx, rax, 0x130` then the call), a small loop over rdx rows stepping 0x130 with one drop
call. On the Discord builds, when they are on this machine (_ref/phoenix-2.0.<build>, or
PHX_EXE_<build>): that it finds what was read by hand on each, and that 2.0.101321 (whose
callers never truncate) has no row drop, so the plugin stays off there.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_emoji_search.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

QUERY, SEARCH, CALLER, DROP, ROW, TRUNC = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000, 0x6000


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def query(stack=0x58, tail=b""):
    """push rbp; mov rsi, rcx; mov [rsp + stack], rax; mov rcx, rsi; call search; tail;
    mov rax, rsi; ret (emoji_query's shape: the last stack argument, then the out Vec back)."""
    code = bytes.fromhex("55" "4889ce" "48894424") + bytes([stack]) + bytes.fromhex("4889f1")
    code += call(QUERY + len(code), SEARCH)
    return code + tail + bytes.fromhex("4889f0") + b"\xc3"


def search(limit_slot=0x88, extra=b""):
    """push rbp; sub rsp, 0x40; lea rbp, [rsp + 0x10] (so the 10th argument is [rbp + 0x88]);
    extra; mov rdx, [rbp + limit_slot]; call truncate; ret."""
    code = bytes.fromhex("55" "4883ec40" "488d6c2410") + extra + bytes.fromhex("488b95") + struct.pack("<I", limit_slot)
    return code + call(SEARCH + len(code), TRUNC) + b"\xc3"


def trunc(skips_zero=True, past_drop=True):
    """mov rsi, rdx; test rsi, rsi (or not); je past (or to the drop); call drop; past: ret: sort,
    then truncate unless the limit is 0."""
    code = bytes.fromhex("4889d6") + (bytes.fromhex("4885f6") if skips_zero else bytes.fromhex("4885c0"))
    code += bytes.fromhex("7405" if past_drop else "7400")
    return code + call(TRUNC + len(code), DROP) + b"\xc3"


def caller(stride=0x130, out_ptr=0x30):
    """lea rcx, [rbp + 0x28] (the out Vec); call emoji_query; imul rcx, rax, stride;
    add rcx, [rbp + out_ptr]; call drop; ret."""
    code = bytes.fromhex("488d4d28")
    code += call(CALLER + len(code), QUERY)
    code += bytes.fromhex("4869c8") + struct.pack("<I", stride) + bytes.fromhex("48034d") + bytes([out_ptr])
    return code + call(CALLER + len(code), DROP) + b"\xc3"


def drop(step=0x130, test=True):
    head = bytes.fromhex("4885d2" "740f") if test else bytes.fromhex("4885c0" "740f")   # test rdx, rdx; je end
    loop_at = DROP + len(head)
    body = call(loop_at, ROW) + bytes.fromhex("4881c1") + struct.pack("<I", step) + bytes.fromhex("48ffca" "75ee")
    return head + body + b"\xc3"


class FakeImage:
    def __init__(self, funcs):
        self.funcs = funcs
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        base = max(b for b in self.funcs if b <= rva)
        return base, base + len(self.funcs[base])

    def disasm(self, beg, end):
        base, stop = self.func_of(beg)
        c = self.funcs[base]
        return list(self.cs.disasm(c[beg - base:min(end, stop) - base], beg))


def _run(fn, funcs, sites):
    saved = P._symbol_any, P._call_sites
    P._symbol_any = lambda img, name: QUERY
    P._call_sites = lambda img, target: list(sites.get(target, []))
    try:
        return fn(FakeImage(funcs))
    finally:
        P._symbol_any, P._call_sites = saved


def _refused(fn, funcs, sites):
    try:
        _run(fn, funcs, sites)
    except P.PatchError as e:
        return str(e)
    return ""


SITES = {SEARCH: [QUERY + 12], QUERY: [CALLER + 4]}


def good(over=None):
    funcs = {QUERY: query(), SEARCH: search(), CALLER: caller(), DROP: drop(), ROW: b"\xc3", TRUNC: trunc()}
    funcs.update(over or {})
    return funcs


def test_found():
    assert _run(P.sym_emoji_search, good(), SITES) == SEARCH
    assert _run(P.sym_emoji_rows_drop, good(), SITES) == DROP


def test_search_refusals():
    assert "more than emoji_query" in _refused(P.sym_emoji_search, good(), {SEARCH: [1, 2]})
    other = bytes.fromhex("55" "4889ce" "4889f9")                  # mov rcx, rdi: not the out Vec
    assert "expected 1, found 0" in _refused(P.sym_emoji_search, good({QUERY: other + call(QUERY + 7, SEARCH) + b"\xc3"}), SITES)
    assert "more stack arguments" in _refused(P.sym_emoji_search, good({QUERY: query(stack=0x60)}), SITES)
    assert "writes its out Vec" in _refused(P.sym_emoji_search, good({QUERY: query(tail=bytes.fromhex("48c7461000000000"))}), SITES)   # mov qword ptr [rsi + 0x10], 0
    assert "return value" in _refused(P.sym_emoji_search, good({QUERY: query(tail=bytes.fromhex("4885c0"))}), SITES)                  # test rax, rax
    assert _run(P.sym_emoji_search, good({QUERY: query(tail=call(QUERY + 17, ROW) + bytes.fromhex("4885c0"))}), SITES) == SEARCH   # rax of a later call
    # The row limit: only the truncate's count, and the truncate skips 0.
    assert "row limit" in _refused(P.sym_emoji_search, good({SEARCH: search(limit_slot=0x90)}), SITES)
    assert "row limit" in _refused(P.sym_emoji_search, good({SEARCH: search(extra=bytes.fromhex("488b8588000000"))}), SITES)   # mov rax, [rbp+0x88]
    assert "skip a limit of 0" in _refused(P.sym_emoji_search, good({TRUNC: trunc(skips_zero=False)}), SITES)
    assert "skip a limit of 0" in _refused(P.sym_emoji_search, good({TRUNC: trunc(past_drop=False)}), SITES)   # je lands on the drop
    # Once the search is found, a changed shape is Refused: no anchor or caller rule may pick it.
    for over in ({QUERY: query(stack=0x60)}, {SEARCH: search(limit_slot=0x90)}, {TRUNC: trunc(skips_zero=False)}):
        try:
            _run(P.sym_emoji_search, good(over), SITES)
            raise AssertionError("found")
        except P.Refused:
            pass


# The search with what to search for (0: a channel, 1: a server) as its 3rd argument, and its second caller.
OTHER = 0x7000


def scoped_query(scope="4531c0", stack=0x60):
    """query with `xor r8d, r8d` and one stack argument more."""
    code = bytes.fromhex("55" "4889ce" "48894424") + bytes([stack]) + bytes.fromhex("4889f1" + scope)
    return code + call(QUERY + len(code), SEARCH) + bytes.fromhex("4889f0") + b"\xc3"


def other(scope="41b801000000"):   # mov r8d, 1
    code = bytes.fromhex("55" + scope)
    return code + call(OTHER + len(code), SEARCH) + b"\xc3"


def _scoped(funcs=None, sites=None, fn=_run):
    funcs = good({QUERY: scoped_query(), SEARCH: search(limit_slot=0x90), OTHER: other(), **(funcs or {})})
    sites = sites or {SEARCH: [f + funcs[f].index(b"\xe8") for f in (QUERY, OTHER)], QUERY: [CALLER + 4]}
    return fn(lambda img: P.sym_emoji_search(img, scoped=True), funcs, sites)


def test_scoped_search():
    assert _scoped() == SEARCH
    for funcs in ({QUERY: scoped_query("41b801000000")}, {OTHER: other("4531c0")}, {OTHER: other("4989c0")},   # 1 and 1, 0 and 0, mov r8, rax
                  {QUERY: scoped_query("4989c0")}):
        assert "not called for a channel" in _scoped(funcs, fn=_refused)
    one = scoped_query()
    assert "not called for a channel" in _scoped(sites={SEARCH: [QUERY + one.index(b"\xe8")]}, fn=_refused)   # no second caller
    assert "more stack arguments" in _scoped({QUERY: scoped_query(stack=0x68)}, fn=_refused)
    assert "row limit" in _scoped({SEARCH: search(limit_slot=0x88)}, fn=_refused)                            # the 10th, not the 11th
    # The two kinds are never both found.
    assert "not called for a channel" in _refused(lambda img: P.sym_emoji_search(img, scoped=True), good(), SITES)
    assert "more than emoji_query" in _scoped(fn=lambda f, funcs, sites: _refused(P.sym_emoji_search, funcs, sites))


def test_drop_refusals():
    assert "expected 1, found 0" in _refused(P.sym_emoji_rows_drop, good({CALLER: caller(0x128)}), SITES)   # other rows
    assert "expected 1, found 0" in _refused(P.sym_emoji_rows_drop, good({CALLER: caller(out_ptr=0x40)}), SITES)   # another Vec
    assert "found 0" in _refused(P.sym_emoji_rows_drop, good(), {QUERY: []})                                   # no callers (2.0.101321)
    assert "rdx" in _refused(P.sym_emoji_rows_drop, good({DROP: drop(test=False)}), SITES)
    assert "0x130-byte rows" in _refused(P.sym_emoji_rows_drop, good({DROP: drop(step=0x128)}), SITES)


# Read by hand on each build; the finders must agree (None: not found there, the plugin stays off).
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xe4b8b58, None),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xef8f2e0, 0xbbf536a),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0xfbc5341, 0xe872622),
}


def test_real_builds():
    for build, (default, search, drop_fn) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        assert P.sym_emoji_search(img) == search, build
        if drop_fn is None:
            try:
                P.sym_emoji_rows_drop(img)
                raise AssertionError(f"{build}: a row drop was found where none was read")
            except P.PatchError:
                pass
        else:
            assert P.sym_emoji_rows_drop(img) == drop_fn, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
