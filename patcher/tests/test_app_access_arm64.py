"""phxpatch.patch_app_access_arm64 (the app-access patch on Windows ARM64: Discord's "No Access" page).

On a made-up ARM64 PE (no Discord bytes): the one place it changes (the `cset w0, eq` after the
gate's call to the evaluator), and a refusal for everything that doesn't fit exactly: no
experiment, two exposure logs, an evaluator with three callers (also through a range-extension
thunk) or one, an evaluator pointing at no definition, other code in place of the cset or after it,
a question too long to be one, an evaluator that gets more arguments or is reached by a jump, its
address or a pointer, and one an older patch changed. Opened already, it keeps the bytes; the
patch can be taken back. The code is read in pieces: a tiny piece size finds the same place. On
the Discord builds, when they are on this machine (_ref/win-arm64-2.0.<build>/Discord.exe, or
PHX_EXE_ARM64_<build>): that it lands on the place read by hand on each; without them those tests
are skipped, with a warning that names what wasn't checked.
Run with `python -m pytest patcher/tests/test_app_access_arm64.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, unittest, warnings

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402
import pe_arm64  # noqa: E402

BASE = 0x140000000
NAME = "2026-11-phoenix-app-access"
NAME_AT, SLOT = 0x2000, 0x2100
X, W, E, B, LOCK, UNLOCK, LOGGER, OTHER, THUNK = 0x1000, 0x1100, 0x1200, 0x1300, 0x1400, 0x1410, 0x1420, 0x1500, 0x1600

NOP, RET = 0xD503201F, 0xD65F03C0
STP, LDP, MOV_FP = 0xA9BF7BFD, 0xA8C17BFD, 0x910003FD           # stp x29, x30, [sp, #-16]!; ldp ...; mov x29, sp
AND_W8, CMP_W8_1, CMP_W8_2 = 0x12001C08, 0x7100051F, 0x7100091F   # and w8, w0, #0xff; cmp w8, #1 / #2
CSET_EQ, = struct.unpack("<I", P.ACCESS_STOCK_ARM64)
MOV_W0_1, = struct.unpack("<I", P.ACCESS_OPEN_ARM64)
MOV_W0_2 = 0x52800040
LDR_X8, CMP_X8_2 = 0xF95C3808, 0xF100091F                         # ldr x8, [x0, #0x3870]; cmp x8, #2
ADD_X0_16 = 0x91004000                                            # add x0, x0, #0x10


def adrp(rd, pc, target):
    imm = ((target & ~0xFFF) - (pc & ~0xFFF)) >> 12
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd


def add(rd, rn, target):
    return 0x91000000 | ((target & 0xFFF) << 10) | (rn << 5) | rd


def bl(pc, to):
    return 0x94000000 | (((to - pc) >> 2) & 0x3FFFFFF)


def b(pc, to):
    return 0x14000000 | (((to - pc) >> 2) & 0x3FFFFFF)


def bcond(pc, to, cond):   # cond 0 eq, 1 ne
    return 0x54000000 | ((((to - pc) >> 2) & 0x7FFFF) << 5) | cond


def cbz(pc, to, rt=0):
    return 0x34000000 | ((((to - pc) >> 2) & 0x7FFFF) << 5) | rt


def tbz(pc, to, rt=0, bit=0):
    return 0x36000000 | (bit << 19) | ((((to - pc) >> 2) & 0x3FFF) << 5) | rt


def mov_w(rd, imm):
    return 0x52800000 | (imm << 5) | rd


def log_fn(at, w):
    """X: makes the name's address, bl W, and w8, w0, #0xff; cmp w8, #2; b.ne tail; ret; tail: b LOGGER."""
    return [STP, MOV_FP, adrp(1, at + 8, NAME_AT), add(1, 1, NAME_AT), bl(at + 0x10, w), AND_W8, CMP_W8_2,
            bcond(at + 0x1C, at + 0x28, 1), LDP, RET, LDP, b(at + 0x2C, LOGGER)]


def wrapper(at, e, args=(), first=()):
    """W: [first]; bl LOCK; [args]; add x0, x0, #0x10; bl E; bl UNLOCK; ret."""
    code = [STP, MOV_FP, *first]
    code.append(bl(at + 4 * len(code), LOCK))
    code += [*args, ADD_X0_16]
    code.append(bl(at + 4 * len(code), e))
    code.append(bl(at + 4 * len(code), UNLOCK))
    return code + [LDP, RET]


def evaluator(at, to=SLOT - 0x10):
    """E: adrp x9, definition; add x9, x9, :lo12:definition; mov w0, #2; ret."""
    return [STP, MOV_FP, adrp(9, at + 8, to), add(9, 9, to), MOV_W0_2, LDP, RET]


def gate(at, e, cset=CSET_EQ, pad=0, args=(), cmp=CMP_W8_1, tail=None):
    """B: the early check, then bl E; and w8, w0, #0xff; cmp w8, #1; cset w0, eq; b epilogue;
    early: mov w0, #2; epilogue: ldp; ret. tail: what follows the cset instead of `b epilogue`."""
    head = [STP, MOV_FP, LDR_X8, CMP_X8_2, None] + [NOP] * pad + list(args)
    k = len(head)
    body = [bl(at + 4 * k, e), AND_W8, cmp, cset]
    early = at + 4 * (k + len(body) + 1)
    epi = early + 4
    body.append(b(at + 4 * (k + len(body)), epi) if tail is None else tail(at + 4 * (k + len(body)), early, epi))
    head[4] = bcond(at + 0x10, early, 0)
    return head + body + [MOV_W0_2, LDP, RET]


CSET_AT = B + 4 * 5 + 4 * 3   # head (5 words), then bl, and, cmp


def make_pe(fns, data_words=(), name=True):
    """fns {rva: [words]} in .text (0x1000), each with a packed .pdata entry, the experiment's name and
    its slot in .rdata (0x2000), data_words (uint64) in .data (0x3000)."""
    text = bytearray(0x1000)
    for at, words in fns.items():
        text[at - 0x1000:at - 0x1000 + 4 * len(words)] = struct.pack(f"<{len(words)}I", *words)
    rdata = bytearray(0x200)
    if name:
        rdata[0:len(NAME)] = NAME.encode()
    struct.pack_into("<QQ", rdata, SLOT - 0x2000, BASE + NAME_AT, len(NAME))
    data = struct.pack(f"<{max(len(data_words), 2)}Q", *(list(data_words) + [0, 0])[:max(len(data_words), 2)])
    pdata = b"".join(struct.pack("<II", at, 1 | (len(words) << 2)) for at, words in sorted(fns.items()))
    secs = [(".text", 0x1000, bytes(text), 0x60000020), (".rdata", 0x2000, bytes(rdata), 0x40000040),
            (".data", 0x3000, data, 0xC0000040), (".pdata", 0x4000, pdata, 0x40000040)]
    size = max(va + len(body) for _, va, body, _ in secs)
    raw = bytearray(size + (-size % 0x200))
    raw[0:2] = b"MZ"
    struct.pack_into("<I", raw, 0x3C, 0x40)
    raw[0x40:0x44] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", raw, 0x44, pe_arm64.IMAGE_FILE_MACHINE_ARM64, len(secs), 0, 0, 0, 240, 0x22)
    opt = 0x58
    struct.pack_into("<H", raw, opt, pe_arm64.PE32_PLUS)
    struct.pack_into("<Q", raw, opt + 24, BASE)
    struct.pack_into("<II", raw, opt + 32, 0x1000, 0x200)
    struct.pack_into("<I", raw, opt + 108, 16)
    struct.pack_into("<II", raw, opt + 112 + 8 * pe_arm64.DIR_EXCEPTION, 0x4000, len(pdata))
    st = opt + 240
    for k, (nm, va, body, chars) in enumerate(secs):
        struct.pack_into("<8sIIIIIIHHI", raw, st + 40 * k, nm.encode(), len(body), va, len(body), va, 0, 0, 0, 0, chars)
        raw[va:va + len(body)] = body
    return bytes(raw)


def image(cset=CSET_EQ, pad=0, logs=1, near=True, b_args=(), w_args=(), w_first=(), more=None, data_words=(),
          name=True, cmp=CMP_W8_1, tail=None, e_code=None):
    fns = {X: log_fn(X, W), W: wrapper(W, E, w_args, w_first),
           E: e_code or evaluator(E, SLOT - 0x10 if near else SLOT + 0x400),
           B: gate(B, E, cset, pad, b_args, cmp, tail), LOCK: [RET], UNLOCK: [RET], LOGGER: [RET]}
    if logs == 2:
        fns[OTHER] = log_fn(OTHER, W)
    fns.update(more or {})
    fns = {k: v for k, v in fns.items() if v is not None}
    return pe_arm64.PeArm64Image("Discord.exe", make_pe(fns, data_words, name))


def outcome(img):
    """Why the patch is refused for img, or None when it goes in."""
    try:
        P.patch_app_access_arm64(img)
    except P.PatchError as e:
        return str(e)
    return None


def refused(img) -> str:
    """Why the patch is refused for img: it must be."""
    why = outcome(img)
    assert why is not None, "the patch went in"
    return why


def test_the_cset_after_the_gate_question_answers_yes():
    (at, old, new, why), = P.patch_app_access_arm64(image())
    assert (at, old, new) == (CSET_AT, P.ACCESS_STOCK_ARM64, P.ACCESS_OPEN_ARM64) and "cset w0, eq -> mov w0, #1" in why
    assert P.unpatch_app_access_arm64(image()) == []                       # Discord's own: nothing to take back


def test_opened_already_keeps_the_bytes_and_can_be_taken_back():
    (at, old, new, why), = P.patch_app_access_arm64(image(cset=MOV_W0_1))
    assert (at, old, new) == (CSET_AT, P.ACCESS_OPEN_ARM64, P.ACCESS_OPEN_ARM64) and "already" in why
    (at, old, new, _), = P.unpatch_app_access_arm64(image(cset=MOV_W0_1))
    assert (at, old, new) == (CSET_AT, P.ACCESS_OPEN_ARM64, P.ACCESS_STOCK_ARM64)
    assert P.unpatch_app_access_arm64(image(logs=2)) == []                 # not found: nothing of ours


def test_the_code_is_read_in_pieces(monkeypatch):
    for piece in (1, 2, 3, 5, 64):
        monkeypatch.setattr(P, "_ACCESS_PIECE_ARM64", piece)
        (at, *_), = P.patch_app_access_arm64(image())
        assert at == CSET_AT, piece
        assert "3 callers" in refused(image(more={OTHER: [bl(OTHER, E), RET]})), piece
        assert "a jump at" in refused(image(more={OTHER: [NOP, NOP, NOP, b(OTHER + 12, E)]})), piece


def test_no_experiment_is_refused():
    assert "no phoenix-app-access experiment" in refused(image(name=False))


def test_two_exposure_logs_or_none_are_refused():
    assert "2 exposure logs" in refused(image(logs=2))
    x = log_fn(X, W)
    assert "0 exposure logs" in refused(image(more={X: x[:6] + [0x71000D1F] + x[7:]}))   # cmp w8, #3
    assert "0 exposure logs" in refused(image(more={X: x[:-1] + [RET]}))                 # no tail b
    two = x[:4] + [bl(X + 0x10, W), bl(X + 0x14, W)] + x[5:-2] + [b(X + 0x2C, LOGGER)]
    assert "0 exposure logs" in refused(image(more={X: two}))                            # two calls


def test_an_evaluator_with_three_callers_or_one_is_refused():
    assert "3 callers" in refused(image(more={OTHER: [bl(OTHER, E), RET]}))
    assert "1 callers" in refused(image(more={B: [RET]}))


def test_a_caller_through_a_range_extension_thunk_counts():
    thunk = [adrp(16, THUNK, E), add(16, 16, E), 0xD61F0200]
    assert outcome(image(more={THUNK: thunk})) is None                     # a thunk nobody calls
    assert "3 callers" in refused(image(more={THUNK: thunk, OTHER: [bl(OTHER, THUNK), RET]}))
    assert "a jump at" in refused(image(more={THUNK: thunk, OTHER: [b(OTHER, THUNK)]}))


# mov w1, #5; mov x2, x0; ldr x3, [x0]; mov w7, #1; ldp x1, x2, [sp]
ARGS = [mov_w(1, 5), 0xAA0003E2, 0xF9400003, mov_w(7, 1), 0xA9400BE1]


def test_an_evaluator_that_gets_more_arguments_is_refused():
    for arg in ARGS:
        assert "more than one argument" in refused(image(b_args=[arg])), hex(arg)
        assert "the wrapper gives" in refused(image(w_args=[arg])), hex(arg)
        assert outcome(image(w_first=[arg])) is None, hex(arg)         # for the wrapper's own first call
    first = 0xAA1303E0                                                 # mov x0, x19: the one argument there is
    assert outcome(image(b_args=[first])) is None and outcome(image(w_args=[first])) is None


def test_an_evaluator_used_without_a_call_is_refused():
    for jump in (lambda at: b(at, E), lambda at: bcond(at, E, 0), lambda at: cbz(at, E), lambda at: tbz(at, E)):
        assert "a jump at" in refused(image(more={OTHER: [jump(OTHER), RET]}))
    assert outcome(image(more={OTHER: [bcond(OTHER, OTHER + 8, 0), RET, RET]})) is None   # a jump elsewhere
    assert "its address in the code" in refused(image(more={OTHER: [adrp(9, OTHER, E), add(9, 9, E), RET]}))
    assert "a pointer at 0x3008" in refused(image(data_words=[1, BASE + E, 2]))
    assert outcome(image(data_words=[1, BASE + E + 4, 2])) is None


def test_a_program_an_older_patch_changed_is_refused():
    old = [MOV_W0_1, RET] + evaluator(E)[2:]
    msg = refused(image(e_code=old))
    assert "older patch" in msg and "Install Discord again" in msg
    with pytest.raises(P.AccessChanged):
        P.unpatch_app_access_arm64(image(e_code=old))


def test_an_evaluator_pointing_at_no_definition_is_refused():
    assert "definition" in refused(image(near=False))


def test_other_code_in_place_of_the_cset_or_after_it_is_refused():
    for other in (0x1A9F07E0, 0x1A9F17E1, MOV_W0_2):                   # cset w0, ne; cset w1, eq; mov w0, #2
        assert "doesn't end in" in refused(image(cset=other)), hex(other)
    assert "doesn't end in" in refused(image(cmp=CMP_W8_2))            # cmp w8, #2
    assert "doesn't end in" in refused(image(tail=lambda at, early, epi: b(at, early)))   # into mov w0, #2
    assert "doesn't end in" in refused(image(tail=lambda at, early, epi: b(at, LOGGER)))  # out of B
    assert "doesn't end in" in refused(image(tail=lambda at, early, epi: mov_w(0, 2)))    # w0 again
    assert outcome(image(tail=lambda at, early, epi: RET)) is None    # ret right after it


def test_a_question_too_big_is_refused():
    assert "more than a question" in refused(image(pad=0x10))


def test_arm64_and_other_files_are_told_apart(tmp_path):
    arm = tmp_path / "arm.exe"
    arm.write_bytes(make_pe({X: [RET]}))
    x64 = tmp_path / "x64.exe"
    x64.write_bytes(arm.read_bytes()[:0x44] + struct.pack("<H", 0x8664) + arm.read_bytes()[0x46:])
    text = tmp_path / "text.exe"
    text.write_bytes(b"not a program")
    assert P.is_arm64_pe(str(arm)) and not P.is_arm64_pe(str(x64)) and not P.is_arm64_pe(str(text))


def test_access_check_on_arm64(tmp_path, capsys):
    exe = tmp_path / "Discord.exe"
    exe.write_bytes(make_pe({X: log_fn(X, W), W: wrapper(W, E), E: evaluator(E), B: gate(B, E),
                             LOCK: [RET], UNLOCK: [RET], LOGGER: [RET]}))
    assert P.main(["phxpatch.py", "access-check", str(exe)]) == 0
    assert f"rva {CSET_AT:#x}: e0179f1a, Discord's own" in capsys.readouterr().out


# Read by hand on each build: the cset after `bl evaluator; and w8, w0, #0xff; cmp w8, #1` in the
# gate's question.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "102170": (os.path.join(REF, "win-arm64-2.0.102170", "Discord.exe"), 0xe88ff48),
    "102180": (os.path.join(REF, "win-arm64-2.0.102180", "DiscordCanary.exe"), 0xf5940fc),
}


def real_build(build):
    default, rva = BUILDS[build]
    exe = os.environ.get(f"PHX_EXE_ARM64_{build}", default)
    if not os.path.isfile(exe):
        why = f"NOT CHECKED on the real Discord for Windows ARM64 2.0.{build}: no {exe} (or set PHX_EXE_ARM64_{build})"
        warnings.warn(why, stacklevel=2)
        raise unittest.SkipTest(why)
    with pe_arm64.PeArm64Image(exe) as img:
        (at, old, new, _), = P.patch_app_access_arm64(img)
        assert (at, old, new) == (rva, P.ACCESS_STOCK_ARM64, P.ACCESS_OPEN_ARM64), build
        assert P.unpatch_app_access_arm64(img) == [], build


def test_real_build_102170():
    real_build("102170")


def test_real_build_102180():
    real_build("102180")
