"""phxpatch.patch_app_access (the app-access patch: Discord's "No Access" page).

On code made up here: the one place it changes (the `sete al` after the gate's call to the
evaluator), and a refusal for everything that doesn't fit exactly: no experiment, two exposure
logs, an evaluator with three callers or none pointing at a definition, other bytes in place of the
sete, a question too long to be one. Opened already, it keeps the bytes; not asked for, plan() puts
Discord's own bytes back. On the Discord builds, when they are on this machine
(_ref/phoenix-2.0.<build>, or PHX_EXE_<build>): that it lands on the place read by hand on each
(skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_app_access.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

NAME = "2026-11-phoenix-app-access"
NAME_AT, SLOT, LOG = 0x9000, 0xA000, 0x8000
X, W, E, B, LOCK, OTHER = 0x1000, 0x1100, 0x1200, 0x1300, 0x7000, 0x1500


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


def wrapper(at, e):
    return call(at, LOCK) + call(at + 5, e) + call(at + 10, LOCK) + b"\xc3"


def evaluator(at, to=SLOT - 0x10):
    return bytes.fromhex("488d05") + rel(at, 7, to) + bytes.fromhex("b002" "c3")   # lea rax, [def]; mov al, 2; ret


def gate(at, e, sete=P.ACCESS_STOCK, pad=0):
    return bytes.fromhex("4883ec28") + b"\x90" * pad + call(at + 4 + pad, e) + b"\x3c\x01" + sete + bytes.fromhex("4883c428" "c3")


class FakeImage:
    """Code at made-up addresses (offset == rva), the experiment's name at NAME_AT, its slot at SLOT."""
    path = "Discord.exe"

    def __init__(self, fns, refs, callers):
        self.fns, self._refs, self.callers = fns, refs, callers
        top = max(a + len(c) for a, c in fns.items())
        self.data = bytearray(top + 0x10)
        for a, c in fns.items():
            self.data[a:a + len(c)] = c
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.text = b"made up"   # _access_calls asks _call_sites (patched below)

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


def image(sete=P.ACCESS_STOCK, pad=0, logs=1, e_callers=None, near=True):
    fns = {X: log_fn(X, W), W: wrapper(W, E), E: evaluator(E, SLOT - 0x10 if near else SLOT + 0x400),
           B: gate(B, E, sete, pad)}
    refs = {NAME_AT: [X + 7 + 5 + 5]}
    if logs == 2:
        fns[OTHER] = log_fn(OTHER, W)
        refs[NAME_AT].append(OTHER + 7 + 5 + 5)
    calls = {E: e_callers if e_callers is not None else [W + 5, B + 4 + pad]}
    return FakeImage(fns, refs, calls)


def run(fn, img, present=True):
    saved = P._access_slots, P._call_sites
    P._access_slots = lambda img: ({SLOT}, present)
    P._call_sites = lambda img, target: img.callers.get(target, [])
    try:
        return fn(img)
    finally:
        P._access_slots, P._call_sites = saved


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
    assert "3 callers" in refused(image(e_callers=[W + 5, B + 4, X]))
    assert "1 callers" in refused(image(e_callers=[W + 5]))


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


def test_a_mapped_image_finds_the_calls_without_an_index():
    class Sec:
        VirtualAddress, PointerToRawData = 0x1000, 0x1000
    img = image()
    Sec.SizeOfRawData = len(img.data) - 0x1000
    img.secs, img.find_refs = {".text": Sec}, lambda rvas: None
    del img.text
    assert sorted(P._access_calls(img, E)) == [W + 5, B + 4]
    assert sorted(P._access_calls(img, LOCK)) == [W, W + 10]


# Read by hand on each build: the sete after `call evaluator; cmp al, 1` in the gate's question.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0xdb406ad),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0x108c41d5),
    "102075": (os.path.join(REF, "phoenix-2.0.102075", "DiscordPTB.exe"), 0x108c41d5),
    "102149": (os.path.join(REF, "phoenix-2.0.102149", "DiscordCanary.exe"), 0x110015c5),
}


def test_real_builds():
    for build, (default, rva) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        (at, old, new, _), = P.patch_app_access(img)
        assert (at, old, new) == (rva, P.ACCESS_STOCK, P.ACCESS_OPEN), build
        assert P.app_access_check(img) is None and P.unpatch_app_access(img) == [], build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
