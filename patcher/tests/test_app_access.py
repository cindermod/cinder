"""phxpatch.patch_app_access (the app-access patch: Discord's "No Access" page).

On code made up here: the one place it changes (the `sete al` after the gate's call to the
evaluator), and a refusal for everything that doesn't fit exactly: no experiment, two exposure
logs, an evaluator with three callers or none pointing at a definition, other bytes in place of the
sete, a question too long to be one, an evaluator that gets more arguments or is used by a jump, a
pointer or its address, and one an older patch changed. Opened already, it keeps the bytes; not asked for, plan() puts
Discord's own bytes back. On the Discord builds, when they are on this machine
(_ref/phoenix-2.0.<build>, or PHX_EXE_<build>): that it lands on the place read by hand on each.
Without them those tests are skipped, with a warning that names what wasn't checked.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_app_access.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, unittest, warnings

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

NAME = "2026-11-phoenix-app-access"
NAME_AT, SLOT, LOG = 0x9000, 0xA000, 0x8000
X, W, E, B, LOCK, OTHER = 0x1000, 0x1100, 0x1200, 0x1300, 0x7000, 0x1500
BASE = 0x140000000


def rel(at, size, to):
    return struct.pack("<i", to - (at + size))


def lea_rdx(at, to):
    return bytes.fromhex("488d15") + rel(at, 7, to)


def call(at, to):
    return b"\xe8" + rel(at, 5, to)


def log_fn(at, w):
    """X: lea rdx, [k]; call W; cmp al, 2; jne +1; ret; lea rdx, [name]; jmp LOG."""
    code = lea_rdx(at, 0x9800) + call(at + 7, w) + bytes.fromhex("3c02" "7501" "c3")
    code += lea_rdx(at + len(code), NAME_AT)
    return code + b"\xe9" + rel(at + len(code), 5, LOG)


def wrapper(at, e, args=b"", first=b""):
    code = first + call(at + len(first), LOCK) + args
    code += call(at + len(code), e)
    return code + call(at + len(code), LOCK) + b"\xc3"


def evaluator(at, to=SLOT - 0x10):
    return bytes.fromhex("488d05") + rel(at, 7, to) + bytes.fromhex("b002" "c3")   # lea rax, [def]; mov al, 2; ret


def gate(at, e, sete=P.ACCESS_STOCK, pad=0, args=b""):
    pad = b"\x90" * pad + args
    return bytes.fromhex("4883ec28") + pad + call(at + 4 + len(pad), e) + b"\x3c\x01" + sete + bytes.fromhex("4883c428" "c3")


class FakeImage:
    """Code at made-up addresses (offset == rva), the experiment's name at NAME_AT, its slot at SLOT."""
    path = "Discord.exe"
    base = BASE

    def __init__(self, fns, refs):
        self.fns, self._refs = fns, refs
        top = max(a + len(c) for a, c in fns.items())
        self.data = bytearray(top + 0x10)
        for a, c in fns.items():
            self.data[a:a + len(c)] = c
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self._qwords_cache = []

        class Text:
            VirtualAddress, PointerToRawData, SizeOfRawData = 0x1000, 0x1000, len(self.data) - 0x1000
        self.secs = {".text": Text}

    def strings(self, text):
        return [NAME_AT] if text == NAME else []

    def refs(self, rva):
        return self._refs.get(rva, [])

    def func_of(self, rva):
        for a, c in self.fns.items():
            if a <= rva < a + len(c):
                return a, a + len(c)
        raise P.PatchError(f"no function covers {rva:#x}")

    def rva_to_off(self, rva):
        return rva


def image(sete=P.ACCESS_STOCK, pad=0, logs=1, near=True, b_args=b"", w_args=b"", w_first=b"", more=None):
    fns = {X: log_fn(X, W), W: wrapper(W, E, w_args, w_first), E: evaluator(E, SLOT - 0x10 if near else SLOT + 0x400),
           B: gate(B, E, sete, pad, b_args)}
    fns.update(more or {})
    refs = {NAME_AT: [X + 7 + 5 + 5]}
    if logs == 2:
        fns[OTHER] = log_fn(OTHER, W)
        refs[NAME_AT].append(OTHER + 7 + 5 + 5)
    return FakeImage(fns, refs)


def run(fn, img, present=True):
    saved = P._access_slots
    P._access_slots = lambda img: ({SLOT}, present)
    try:
        return fn(img)
    finally:
        P._access_slots = saved


def refused(img, **kw):
    try:
        run(P.patch_app_access, img, **kw)
    except P.PatchError as e:
        return str(e)
    return None


SETE_AT = B + 4 + 5 + 2


def test_the_sete_after_the_gate_question_answers_yes():
    (at, old, new, _), = run(P.patch_app_access, image())
    assert (at, old, new) == (SETE_AT, P.ACCESS_STOCK, P.ACCESS_OPEN)
    assert run(P.app_access_check, image()) is None


def test_opened_already_keeps_the_bytes():
    (at, old, new, why), = run(P.patch_app_access, image(sete=P.ACCESS_OPEN))
    assert (at, old, new) == (SETE_AT, P.ACCESS_OPEN, P.ACCESS_OPEN) and "already" in why


def test_not_asked_for_puts_discords_answer_back():
    (at, old, new, _), = run(P.unpatch_app_access, image(sete=P.ACCESS_OPEN))
    assert (at, old, new) == (SETE_AT, P.ACCESS_OPEN, P.ACCESS_STOCK)
    assert run(P.unpatch_app_access, image()) == []                        # Discord's own: nothing to do
    assert run(P.unpatch_app_access, image(logs=2)) == []                  # not found: nothing of ours
    saved = P.PATCHES
    P.PATCHES = []
    try:
        edits, errors = run(lambda img: P.plan(img), image(sete=P.ACCESS_OPEN))
        assert [e[:4] for e in edits] == [("app-access-off", SETE_AT, P.ACCESS_OPEN, P.ACCESS_STOCK)] and not errors
        edits, errors = run(lambda img: P.plan(img, ("app-access",)), image(sete=P.ACCESS_OPEN))
        assert [e[:4] for e in edits] == [("app-access", SETE_AT, P.ACCESS_OPEN, P.ACCESS_OPEN)] and not errors
        edits, errors = run(lambda img: P.plan(img), image())
        assert edits == [] and errors == []
    finally:
        P.PATCHES = saved


def test_no_experiment_is_refused():
    assert "no phoenix-app-access experiment" in refused(image(), present=False)


def test_two_exposure_logs_are_refused():
    assert "2 exposure logs" in refused(image(logs=2))


def test_an_evaluator_with_three_callers_is_refused():
    assert "3 callers" in refused(image(more={OTHER: call(OTHER, E) + b"\xc3"}))
    assert "1 callers" in refused(image(more={B: b"\xc3"}))


# mov edx, 5; xor r8d, r8d; mov r9b, 1; lea rdx, [rcx + 8]; mov dl, 1; pop rdx
ARGS = [bytes.fromhex(x) for x in ("ba05000000", "4531c0", "41b101", "488d5108", "b201", "5a")]


def test_an_evaluator_that_gets_more_arguments_is_refused():
    for args in ARGS:
        assert "more than one argument" in refused(image(b_args=args)), args.hex()
        assert "the wrapper gives" in refused(image(w_args=args)), args.hex()
        assert refused(image(w_first=args)) is None, args.hex()       # for the wrapper's own first call
    first = bytes.fromhex("4889f1")                                    # mov rcx, rsi: the one argument there is
    assert refused(image(b_args=first)) is None and refused(image(w_args=first)) is None


def test_an_evaluator_used_without_a_call_is_refused():
    jump = lambda at, op: op + rel(at, len(op) + 4, E)   # noqa: E731
    for op in (b"\xe9", b"\x0f\x84", b"\x0f\x8f"):
        assert "a jump at" in refused(image(more={OTHER: jump(OTHER, op)})), op.hex()
    near = E - 0x20
    assert "a jump at" in refused(image(more={near: b"\xeb" + struct.pack("<b", E - near - 2)}))
    assert "a jump at" in refused(image(more={near: b"\x74" + struct.pack("<b", E - near - 2) + b"\xc3"}))
    assert refused(image(more={near: b"\xeb\x00\xc3"})) is None      # a jump to somewhere else
    img = image()
    img._refs[E] = [OTHER]
    assert "its address in the code" in refused(img)
    img = image()
    img._qwords_cache = [(0xB000, P.np.array([1, BASE + E, 2], dtype=P.np.uint64))]
    assert "a pointer at 0xb008" in refused(img)
    img._qwords_cache = [(0xB000, P.np.array([1, BASE + E + 1, 2], dtype=P.np.uint64))]
    assert refused(img) is None


def test_a_program_an_older_patch_changed_is_refused():
    old = {E: P.ACCESS_OLD + evaluator(E)[3:]}
    assert "older patch" in refused(image(more=old)) and "Install Discord again" in refused(image(more=old))
    saved = P.PATCHES
    P.PATCHES = []
    try:
        for asked, name in ((("app-access",), "app-access"), ((), "app-access-off")):   # with the choice off, too
            edits, errors = run(lambda img: P.plan(img, asked), image(more=old))
            assert edits == [] and [n for n, _ in errors] == [name] and "older patch" in errors[0][1]
    finally:
        P.PATCHES = saved


def test_another_error_while_looking_is_reported_not_raised():
    saved = P.PATCHES, P.app_access_gate
    P.PATCHES = []

    def failing(img):
        raise ZeroDivisionError("made up, too")
    P.OPTIONAL_PATCHES["app-access"], keep = ("app-access", failing, P.OPTIONAL_PATCHES["app-access"][2]), P.OPTIONAL_PATCHES["app-access"]

    def broken(img):
        raise struct.error("made up")
    P.app_access_gate = broken
    try:
        assert P.plan(image(), ("app-access",)) == ([], [("app-access", "ZeroDivisionError: made up, too")])
        assert P.plan(image()) == ([], [("app-access-off", "error: made up")])
    finally:
        P.PATCHES, P.app_access_gate = saved
        P.OPTIONAL_PATCHES["app-access"] = keep


def test_the_slots_of_the_experiments_names():
    """_access_slots: {pointer to a name, its length} in .rdata/.data, and pointers to those."""
    name = NAME.encode()
    rdata = bytearray(0x100)
    rdata[0x40:0x40 + len(name)] = name

    def put(buf, at, *values):
        buf[at:at + 8 * len(values)] = struct.pack(f"<{len(values)}Q", *values)
    put(rdata, 0x80, BASE + 0x5040, len(name))         # a slot
    put(rdata, 0xA0, BASE + 0x5040, len(name) - 1)     # a shorter text that begins the same
    data = bytearray(0x40)
    put(data, 0x10, BASE + 0x5080)                     # a pointer to the slot
    put(data, 0x20, BASE + 0x5088)                     # and one next to it

    def sec(va, off, size):
        return type("Sec", (), {"VirtualAddress": va, "PointerToRawData": off, "SizeOfRawData": size})

    class Img:
        base = BASE
        secs = {".rdata": sec(0x5000, 0, 0x100), ".data": sec(0x6000, 0x100, 0x40)}
        strings = P.Image.strings

        def __init__(self, r):
            self.data = bytes(r) + bytes(data)
    assert P._access_slots(Img(rdata)) == ({0x5080, 0x6010}, True)
    rdata[0x40:0x40 + len(name)] = b"x" * len(name)
    assert P._access_slots(Img(rdata)) == (set(), False)


def test_an_evaluator_pointing_at_no_definition_is_refused():
    assert "definition" in refused(image(near=False))


def test_other_bytes_in_place_of_the_sete_are_refused():
    for other in (bytes.fromhex("0f95c0"), bytes.fromhex("0f94c1"), bytes.fromhex("b00290")):   # setne; sete cl; mov al, 2
        assert "doesn't end in" in refused(image(sete=other)), other.hex()


def test_a_question_too_big_is_refused():
    assert "more than a question" in refused(image(pad=0x30))


def test_a_refusal_changes_nothing():
    img = image(logs=2)
    before = bytes(img.data)
    saved = P.PATCHES
    P.PATCHES = []
    try:
        edits, errors = run(lambda i: P.plan(i, ("app-access",)), img)
    finally:
        P.PATCHES = saved
    assert edits == [] and errors and bytes(img.data) == before


def test_calls_and_jumps_are_found_across_pieces():
    img = image(more={OTHER: b"\xe9" + rel(OTHER, 5, E)})
    assert P._access_rel32(img, E) == ([W + 5, B + 4], [OTHER])
    assert P._access_rel32(img, LOCK) == ([W, W + 10], [])

    class Big:   # one across the end of the first piece, one at the very end
        VirtualAddress, PointerToRawData, SizeOfRawData = 0x1000, 0, (1 << 22) + 0x40
    img.data = bytearray(Big.SizeOfRawData)
    for at, op in (((1 << 22) - 2, b"\xe8"), ((1 << 22) + 0x3b, b"\xe9"), ((1 << 22) + 0x10, b"\x0f\x85")):
        img.data[at:at + len(op) + 4] = op + rel(0x1000 + at, len(op) + 4, 0x2000)
    img.secs = {".text": Big}
    assert P._access_rel32(img, 0x2000) == ([0x1000 + (1 << 22) - 2], [0x1000 + (1 << 22) + 0x11, 0x1000 + (1 << 22) + 0x3b])


# Read by hand on each build: the sete after `call evaluator; cmp al, 1` in the gate's question.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xdb406ad),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x108c41d5),
    "102075": (os.path.join(REF, "phoenix-2.0.102075", "DiscordPTB.exe"), 0x108c41d5),
    "102149": (os.path.join(REF, "phoenix-2.0.102149", "DiscordCanary.exe"), 0x110015c5),
}


def real_build(build):
    default, rva = BUILDS[build]
    exe = os.environ.get(f"PHX_EXE_{build}", default)
    if not os.path.isfile(exe):
        why = f"NOT CHECKED on the real Discord 2.0.{build}: no {exe} (or set PHX_EXE_{build})"
        warnings.warn(why, stacklevel=2)     # pytest lists warnings at the end, also with -q
        raise unittest.SkipTest(why)
    img = P.Image(exe)
    (at, old, new, _), = P.patch_app_access(img)
    assert (at, old, new) == (rva, P.ACCESS_STOCK, P.ACCESS_OPEN), build
    assert P.app_access_check(img) is None and P.unpatch_app_access(img) == [], build


def test_real_build_101321():
    real_build("101321")


def test_real_build_101989():
    real_build("101989")


def test_real_build_102075():
    real_build("102075")


def test_real_build_102149():
    real_build("102149")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
                print(f"ok    {name}")
            except unittest.SkipTest as e:
                print(f"SKIP  {name}: {e}")
