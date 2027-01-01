"""phxpatch.sym_experiment_eval_bool, _experiment_eval_shape, _call_after and _experiment_defs
(core/experiments.cpp's hook; PictureInPicture).

On code made up here in the shape of 2.0.101989's evaluator (0xc2859f0, eval(ctx, def, key,
track_exposure) -> bool): the definition kept (`mov rsi, rdx`), `test r9b, r9b`, the held-out list
[rsi+0x20]/[rsi+0x28], the default byte (`add rsi, 0x38; movzx eax, byte ptr [rsi]`) and the values
slice [rsi+8]/[rsi]. Callers pass definitions as `lea rdx, [def]` and call it; a bucket lookup gets
many definitions too (as 0xc283bb0 does) but has another shape. That the finder takes the
evaluator, and what it refuses. The definitions themselves (date-named &str slices in .rdata) are
found by _experiment_defs, checked here on made-up sections; the real build is checked in
test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_experiment_overrides.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, re, struct, sys
from types import SimpleNamespace

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNTIME = os.path.join(os.path.dirname(PATCHER), "runtime")
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

EVAL, BUCKET, STUB, CALLERS, DEFS = 0x1000, 0x2000, 0x3000, 0x10000, 0x800000
PIP = "2026-11-media-picture-in-picture"

PUSH, SUB, ADD_RSP, POP, RET = "56", "4883ec40", "4883c440", "5e", "c3"
KEEP = "4889d6"                  # mov rsi, rdx
TRACK = "4584c9"                 # test r9b, r9b
HELD = "488b4e20" "488b4628"     # mov rcx, qword ptr [rsi + 0x20]; mov rax, qword ptr [rsi + 0x28]
DEFAULT = "4883c638" "0fb606"    # add rsi, 0x38; movzx eax, byte ptr [rsi]
VALUES = "488b4608" "488b06"     # mov rax, qword ptr [rsi + 8]; mov rax, qword ptr [rsi]


def call(at, pos, target):
    return b"\xe8" + struct.pack("<i", target - (at + pos + 5))


def lea_rdx(at, pos, target):
    return bytes.fromhex("488d15") + struct.pack("<i", target - (at + pos + 7))


def code(at, parts):
    """parts: bytes, hex strings, ("call", target) or ("lea", target)."""
    out = bytearray()
    for p in parts:
        if isinstance(p, tuple):
            out += (call if p[0] == "call" else lea_rdx)(at, len(out), p[1])
        else:
            out += bytes.fromhex(p) if isinstance(p, str) else p
    return bytes(out)


def evaluator(at=EVAL, parts=(KEEP, TRACK, HELD, DEFAULT, VALUES)):
    """push rsi; sub rsp; `parts`; call STUB (the bucket); add rsp; pop rsi; ret."""
    return lambda: code(at, [PUSH, SUB] + list(parts) + [("call", STUB), ADD_RSP, POP, RET])


def caller(at, d, target, between=("4889f1", "4531c9")):
    """lea rdx, [d]; `between` (mov rcx, rsi; xor r9d, r9d); call target; ret."""
    return lambda: code(at, [("lea", d)] + list(between) + [("call", target), RET])


class FakeImage:
    def __init__(self, funcs):
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.code = {at: make() for at, make in funcs.items()}
        self.code.setdefault(STUB, b"\x31\xc0\xc3")
        self.code.setdefault(BUCKET, b"\x48\x89\xd0\xc3")          # mov rax, rdx; ret
        self._refs = {}
        for b, c in self.code.items():
            for i in self.cs.disasm(c, b):
                t = P.rip_target(i)
                if t is not None:
                    self._refs.setdefault(t, []).append(i.address)

    def func_of(self, rva):
        for b, c in self.code.items():
            if b <= rva < b + len(c):
                return b, b + len(c)
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        b, e = self.func_of(beg)
        return list(self.cs.disasm(self.code[b][beg - b:min(end, e) - b], beg))

    def refs(self, rva):
        return list(self._refs.get(rva, []))


def program(to_eval=25, to_bucket=22, extra=None, eval_parts=None, defs_named=None):
    """`to_eval` definitions passed to EVAL, `to_bucket` others to BUCKET; extra: {at: make}."""
    funcs = {EVAL: evaluator(parts=eval_parts) if eval_parts else evaluator()}
    names, n = {}, 0
    for target, count in ((EVAL, to_eval), (BUCKET, to_bucket)):
        for _ in range(count):
            d = DEFS + n * 0x48
            names[d] = f"2026-0{1 + n % 9}-made-up-{n}"
            funcs[CALLERS + n * 0x40] = caller(CALLERS + n * 0x40, d, target)
            n += 1
    funcs.update(extra or {})
    names.update(defs_named or {})
    return funcs, names


def run(funcs, names):
    img = FakeImage(funcs)
    saved = P._experiment_defs
    P._experiment_defs = lambda im: names
    try:
        return P.sym_experiment_eval_bool(img)
    finally:
        P._experiment_defs = saved


def refused(funcs, names):
    try:
        run(funcs, names)
    except P.PatchError as e:
        return str(e)
    return None


def test_made_up_code_decodes_as_meant():
    img = FakeImage({EVAL: evaluator()})
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(EVAL))]
    assert ("mov", "rsi, rdx") in ops and ("test", "r9b, r9b") in ops
    assert ("mov", "rcx, qword ptr [rsi + 0x20]") in ops and ("mov", "rax, qword ptr [rsi + 0x28]") in ops
    assert ("add", "rsi, 0x38") in ops and ("movzx", "eax, byte ptr [rsi]") in ops
    assert ("mov", "rax, qword ptr [rsi + 8]") in ops and ("mov", "rax, qword ptr [rsi]") in ops
    c = FakeImage({CALLERS: caller(CALLERS, DEFS, EVAL)})
    ops = [(i.mnemonic, i.op_str) for i in c.disasm(*c.func_of(CALLERS))]
    assert ops[0][0] == "lea" and ops[0][1].startswith("rdx, [rip") and ops[-2] == ("call", hex(EVAL))
    assert c.refs(DEFS) == [CALLERS]


def test_finds_the_evaluator_not_the_bucket_lookup():
    funcs, names = program()
    assert run(funcs, names) == EVAL


def test_the_default_read_either_way():
    # `movzx eax, byte ptr [rsi + 0x38]` (no add first) is the same read.
    funcs, names = program(eval_parts=(KEEP, TRACK, HELD, "0fb64638", VALUES))
    assert run(funcs, names) == EVAL


def test_call_after():
    img = FakeImage({CALLERS: caller(CALLERS, DEFS, EVAL),
                     CALLERS + 0x40: caller(CALLERS + 0x40, DEFS, EVAL, between=("ba01000000",)),   # mov edx, 1
                     CALLERS + 0x80: caller(CALLERS + 0x80, DEFS, EVAL, between=("4889f1",) * 12),
                     CALLERS + 0xC0: caller(CALLERS + 0xC0, DEFS, EVAL, between=("4839d1",))})      # cmp rcx, rdx
    assert P._call_after(img, CALLERS) == EVAL
    assert P._call_after(img, CALLERS + 0x40) is None        # rdx rewritten before the call
    assert P._call_after(img, CALLERS + 0x80) is None        # too far
    assert P._call_after(img, CALLERS + 0xC0) == EVAL        # a compare only reads it
    assert P._call_after(img, CALLERS + 7) is None           # not at a lea


def test_too_few_definitions_refused():
    funcs, names = program(to_eval=19, to_bucket=5)
    assert "no call target gets 20 or more" in refused(funcs, names)


def test_definitions_whose_rdx_is_rewritten_do_not_count():
    funcs, names = program(to_eval=19, to_bucket=5)
    d = DEFS + 0x40000
    funcs[CALLERS + 0x9000] = caller(CALLERS + 0x9000, d, EVAL, between=("ba01000000",))
    names[d] = "2026-12-rewritten"
    assert "no call target gets 20 or more" in refused(funcs, names)


def test_shape_refusals():
    for why, parts in {
        "no track test": (KEEP, HELD, DEFAULT, VALUES),
        "default at another offset": (KEEP, TRACK, HELD, "4883c630" "0fb606", VALUES),
        "no held-out list": (KEEP, TRACK, "488b4e18", DEFAULT, VALUES),
        "no values slice": (KEEP, TRACK, HELD, DEFAULT, "488b4608"),
        "rdx not kept": (TRACK, HELD, DEFAULT, VALUES),
        "kept twice": (KEEP, "4889d7", TRACK, HELD, DEFAULT, VALUES),
        "too big": (KEEP, TRACK, HELD, DEFAULT, VALUES) + ("90" * 0x200,),
    }.items():
        funcs, names = program(eval_parts=parts)
        assert refused(funcs, names) is not None, why


def test_two_in_shape_refused():
    funcs, names = program(to_bucket=0)
    funcs[BUCKET] = evaluator(at=BUCKET)
    for n in range(25):
        d = DEFS + 0x100000 + n * 0x48
        names[d] = f"2026-05-second-{n}"
        funcs[CALLERS + 0x20000 + n * 0x40] = caller(CALLERS + 0x20000 + n * 0x40, d, BUCKET)
    assert "expected 1, found 2" in refused(funcs, names)


def test_an_override_read_elsewhere_refused():
    # PIP's definition is only passed to the bucket lookup: forcing the evaluator would not reach it.
    d = DEFS + 0x200000
    funcs, names = program(extra={CALLERS + 0x30000: caller(CALLERS + 0x30000, d, BUCKET)}, defs_named={d: PIP})
    assert f"{PIP} is not read through" in refused(funcs, names)
    # Passed to the evaluator too (another call site): fine.
    funcs[CALLERS + 0x30040] = caller(CALLERS + 0x30040, d, EVAL)
    assert run(funcs, names) == EVAL


def test_an_override_this_build_does_not_have_is_fine():
    d = DEFS + 0x200000
    funcs, names = program(defs_named={d: PIP})          # named, but nothing refers to it
    assert run(funcs, names) == EVAL


def _sections(rdata_va, rdata, data_va, data):
    sec = lambda va, raw, size: SimpleNamespace(VirtualAddress=va, PointerToRawData=raw, SizeOfRawData=size,
                                                Misc_VirtualSize=size)
    img = SimpleNamespace(base=0x140000000, data=bytearray(0x400) + rdata + data)
    img.secs = {".rdata": sec(rdata_va, 0x400, len(rdata)), ".data": sec(data_va, 0x400 + len(rdata), len(data))}
    return img


def test_experiment_defs_on_made_up_sections():
    base, rva = 0x140000000, 0x10000
    strings = PIP.encode() + b"2026-05-not a name!" + b"settings-proto-2" + b"2025-12-katsudon" + b"\0" * 0x100
    pip_at, bad_at, plain_at, kat_at = rva, rva + 32, rva + 51, rva + 67
    q = lambda *v: struct.pack("<" + "Q" * len(v), *v)
    slices = q(0, 0, base + pip_at, 32, 0, 0) + q(base + bad_at, 19) + q(base + plain_at, 16) \
        + q(base + kat_at, 15) + q(base + kat_at, 16) + q(base + 0x90000, 20)
    rdata = strings + b"\0" * (0x200 - len(strings)) + slices
    rdata += b"\0" * (-len(rdata) % 8)
    img = _sections(rva, rdata, rva + len(rdata), q(0, 0, base + kat_at, 16, 0))
    found = P._experiment_defs(img)
    slots = rva + 0x200
    # Slots: PIP's slice at +0x10, then "not a name!" (refused: a space), "settings-proto-2"
    # (refused: no date), katsudon cut to 15 bytes, katsudon, and a pointer outside .rdata.
    assert found == {
        slots + 0x10 - 0x10: PIP,                            # its definition: the slice at +0x10
        slots + 0x50 - 0x10: "2025-12-katsudo",              # a cut slice is still date-shaped: found,
                                                             # harmless (nothing calls with it as a definition)
        slots + 0x60 - 0x10: "2025-12-katsudon",
        rva + len(rdata) + 0x10 - 0x10: "2025-12-katsudon",  # a definition in .data
    }, {hex(k): v for k, v in found.items()}


def test_lists_agree_with_core():
    header = open(os.path.join(RUNTIME, "core", "experiment_override.h"), encoding="utf-8").read()
    listed = re.findall(r'^\s*\{"([^"]+)", "(\w+)", (true|false)\},', header, re.M)
    assert [n for n, _, _ in listed] == P.EXPERIMENT_OVERRIDES == [PIP]


def test_declared_and_registered():
    import cinder_symbols
    assert ("experiment_eval_bool", P.sym_experiment_eval_bool, "discord.exe") in P.SYMBOLS
    decl = [d for _, group in cinder_symbols.GROUPS for d in group if d[0] == "experiment_eval_bool"]
    assert decl == [("experiment_eval_bool", "wl", "")]


if __name__ == "__main__":
    import inspect
    for name, fn in list(globals().items()):
        if name.startswith("test_") and inspect.isfunction(fn):
            fn()
            print("ok", name)
