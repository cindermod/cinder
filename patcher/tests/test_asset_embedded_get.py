"""phxpatch.sym_asset_embedded_get and _asset_tables (asset overrides, core/asset_overrides.cpp).

On code made up here: the lookup is the function the bundle descriptor is passed to in rdx, a
function start that keeps out (rcx) and the bundle (rdx), reads the bundle's entries at +0x10,
stores 0xfffffffffffffffe in out[0] for a missing path and a Vec {cap, ptr, len} for a found one.
On the Discord builds, when they are on this machine (_ref/phoenix-2.0.<build>, or
PHX_EXE_<build>): the bundle that holds mana/status-online.svg and the lookup read by
hand on each.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_asset_embedded_get.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

REF, GET, DESC = 0x1000, 0x2000, 0x9000


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def site(target):
    """lea rdx, [rip + desc]; lea rcx, [rbp - 0x58]; mov r8, rbx; mov r9, rdi; call target."""
    code = bytes.fromhex("488d15") + struct.pack("<i", DESC - (REF + 7)) + bytes.fromhex("488d4da8" "4989d8" "4989f9")
    return code + call(REF + len(code), target) + b"\xc3"


def get(none=True, vec=True, entries=True):
    """push rbp; mov rdi, rdx; mov rsi, rcx; mov rbx, [rdx + 0x10]; [mov qword [rsi], -2];
    [mov [rsi], rax; mov [rsi + 8], rax; mov [rsi + 0x10], rax]; ret."""
    code = bytes.fromhex("55" "4889d7" "4889ce") + (bytes.fromhex("488b5a10") if entries else bytes.fromhex("488b5a18"))
    if none:
        code += bytes.fromhex("48c706feffffff")
    if vec:
        code += bytes.fromhex("488906" "48894608" "48894610")
    return code + b"\xc3"


class FakeImage:
    def __init__(self, funcs, leaf=()):
        self.funcs, self.leaf = funcs, set(leaf)
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        base = max(b for b in self.funcs if b <= rva)
        if base in self.leaf or rva >= base + len(self.funcs[base]):
            raise P.PatchError(f"no function covers {rva:#x}")
        return base, base + len(self.funcs[base])

    def disasm(self, beg, end):
        base = max(b for b in self.funcs if b <= beg)
        c = self.funcs[base]
        return list(self.cs.disasm(c[beg - base:min(end, base + len(c)) - base], beg))

    def refs(self, rva):
        return [REF] if rva == DESC else []


def _run(funcs, leaf=()):
    saved = P._asset_tables
    P._asset_tables = lambda img, name: [(DESC, 0x8000)]
    try:
        return P.sym_asset_embedded_get(FakeImage(funcs, leaf))
    finally:
        P._asset_tables = saved


def _refused(funcs, leaf=()):
    try:
        _run(funcs, leaf)
    except P.PatchError as e:
        return str(e)
    return None


def test_found():
    assert _run({REF: site(GET), GET: get()}) == GET


def test_refusals():
    assert "found 0" in _refused({REF: site(GET), GET: get(none=False)})        # no not-found store
    assert "found 0" in _refused({REF: site(GET), GET: get(vec=False)})         # no Vec stored
    assert "found 0" in _refused({REF: site(GET), GET: get(entries=False)})     # not the bundle's entries
    assert "found 0" in _refused({REF: site(GET), GET: get()}, leaf=[GET])      # a leaf (the name iterator)
    saved = P._asset_tables
    P._asset_tables = lambda img, name: []
    try:
        P.sym_asset_embedded_get(FakeImage({REF: site(GET), GET: get()}))
        raise AssertionError("found without a bundle")
    except P.PatchError as e:
        assert "no bundle" in str(e)
    finally:
        P._asset_tables = saved


# Read by hand on each build: (descriptor, name table, lookup).
REFS = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REFS, "phoenix-2.0.101321", "Discord.exe"), 0x15266098, 0x151dbe40, 0xfdeefea),
    "101652": (os.path.join(REFS, "phoenix-2.0.101652", "Discord.exe"), 0x168019b0, 0x1677a8c8, 0x11f397b3),
    "101989": (os.path.join(REFS, "phoenix-2.0.101989", "Discord.exe"), 0x17e4d1d0, 0x17dc5cf8, 0x1268e03b),
}


def test_real_builds():
    for build, (default, desc, names, fn) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        assert P._asset_tables(img, "mana/status-online.svg") == [(desc, names)], build
        assert P.sym_asset_embedded_get(img) == fn, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
