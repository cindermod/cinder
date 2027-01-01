"""phxpatch._typing_dots (NoTypingAnimation, runtime/plugins/noTypingAnimation/native.cpp).

On code made up here: the call it looks for in the typing dots' render (props kept from rdx,
`call anim; test eax, eax; sete al; and al, [props]`), the driver layout it checks before the
plugin hands that call a no-animation spec (rbx = spec; None at +0x18 and a zero Duration at +0
both reach `call drop; xor eax, eax`), and what it refuses. On the Discord builds, when they are on
this machine (_ref/phoenix-2.0.<build>, or PHX_EXE_<build>): that it finds the
driver and call site read by hand on each (skipped, saying so, without them).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_typing_dots.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

RENDER, ANIM = 0x1000, 0x8000


def render(props=b"\x07", sete=True, calls=1, stores=5, spec="488d5510"):
    """push rbp; mov rdi, rdx; then `calls` times: the spec (`stores` 16-byte stores to
    [rbp + 0x10 + 0x10 * i]; lea rdx, [rbp + 0x10]); call ANIM; mov [rbp+0x40], eax; test eax, eax;
    sete al; and al, [props]; ret. Returns (code, return address of the first call)."""
    code = bytearray(bytes.fromhex("55" "4889d7"))
    first = None
    for _ in range(calls):
        for i in range(stores):
            code += bytes.fromhex("0f2945") + bytes([0x10 + 0x10 * i])    # movaps [rbp + 0x10 + 0x10 * i], xmm0
        code += bytes.fromhex(spec)                                        # lea rdx, [rbp + 0x10]
        at = RENDER + len(code)
        code += b"\xe8" + struct.pack("<i", ANIM - (at + 5))
        first = first or at + 5
        code += bytes.fromhex("894540" "85c0") + (bytes.fromhex("0f94c0") if sete else bytes.fromhex("0f95c0"))
        code += b"\x22" + props
    return bytes(code + b"\xc3"), first


def anim(none_at=b"\x18", zero_at=b"\x08", exit_xor=True, spec="4889d3"):
    """The driver's start as on every build (rbx = spec), the exit at its end."""
    head = bytes.fromhex("55" + spec + "48894d68")              # push rbp; mov rbx, rdx; mov [rbp+0x68], rcx
    a = bytes.fromhex("448b7b") + none_at + bytes.fromhex(     # mov r15d, [rbx+0x18]
        "4489fa" "81ea00ca9a3b" "b802000000" "0f43c2" "85c0")  # mov edx, r15d; sub edx, 1e9; mov eax, 2; cmovae; test
    b = bytes.fromhex("448b7b") + zero_at + bytes.fromhex(     # mov r15d, [rbx+8]
        "4889d8" "488b30" "4885f6" "7502")                      # mov rax, rbx; mov rsi, [rax]; test rsi, rsi; jne +2
    c = bytes.fromhex("4585ff")                                 # test r15d, r15d
    exit_ = bytes.fromhex("e800000000") + (bytes.fromhex("31c0") if exit_xor else bytes.fromhex("b001")) + b"\xc3"
    # je rel32 to the exit after a, and after c
    body_len = len(head) + len(a) + 6 + len(b) + 2 + len(c) + 6   # (the jne +2 skips a 2-byte nop)
    code = bytearray(head + a)
    code += b"\x0f\x84" + struct.pack("<i", body_len - (len(code) + 6))
    code += b + b"\x66\x90" + c
    code += b"\x0f\x84" + struct.pack("<i", body_len - (len(code) + 6))
    assert len(code) == body_len
    return bytes(code + exit_)


class FakeImage:
    def __init__(self, render_code, anim_code):
        self.code = {RENDER: render_code, ANIM: anim_code}
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        base = ANIM if rva >= ANIM else RENDER
        return base, base + len(self.code[base])

    def disasm(self, beg, end):
        base = ANIM if beg >= ANIM else RENDER
        c = self.code[base]
        return list(self.cs.disasm(c[beg - base:min(end - base, len(c))], beg))


def _find(render_code, anim_code=None, renders=frozenset({RENDER})):
    saved = P._location_funcs_any, P._string_funcs
    P._location_funcs_any = lambda img, path: {RENDER, 0x9000}
    P._string_funcs = lambda img, text: set(renders) if text == "pulse" else set()
    try:
        return P._typing_dots(FakeImage(render_code, anim_code or anim()))
    finally:
        P._location_funcs_any, P._string_funcs = saved


def _refused(*a, **kw):
    try:
        _find(*a, **kw)
    except P.PatchError as e:
        return str(e)
    return None


def test_found():
    code, ret = render()
    assert _find(code) == {"anim": ANIM, "anim_ret": ret, "spec": "rdx"}


IN_R9: tuple[dict, dict] = {"spec": "4c8d4d10"}, {"spec": "4c89cb"}          # lea r9, [rbp + 0x10]; mov rbx, r9


def test_the_spec_in_r9():
    code, ret = render(**IN_R9[0])
    assert _find(code, anim(**IN_R9[1])) == {"anim": ANIM, "anim_ret": ret, "spec": "r9"}
    assert "does not keep r9" in (_refused(code) or "")             # the driver has it from rdx
    assert "does not keep rdx" in (_refused(render()[0], anim(**IN_R9[1])) or "")


def test_each_form_has_its_own_name():
    saved = P._typing_dots
    try:
        for spec, other in (("rdx", "r9"), ("r9", "rdx")):
            P._typing_dots = lambda img: {"anim": ANIM, "anim_ret": 1, "spec": spec}
            assert P._typing_dots_anim(None, spec) == ANIM
            try:
                P._typing_dots_anim(None, other)
            except P.Absent:
                continue
            raise AssertionError(f"{other} was taken for {spec}")
    finally:
        P._typing_dots = saved


def test_render_refusals():
    assert "found 0" in _refused(render(props=b"\x06")[0])     # and al, [rsi]: not the props
    assert "found 0" in _refused(render(sete=False)[0])          # setne: not "not running"
    assert "found 2" in _refused(render(calls=2)[0])
    assert "render" in _refused(render()[0], renders={RENDER, 0x9000})
    assert "0x50 bytes" in _refused(render(stores=4)[0])        # a 0x40-byte spec
    assert "0x50 bytes" in _refused(render(stores=6)[0])        # a 0x60-byte spec


def test_driver_layout_refusals():
    code = render()[0]
    assert "spec layout" in _refused(code, anim(none_at=b"\x10"))   # the Option's nanos elsewhere
    assert "spec layout" in _refused(code, anim(zero_at=b"\x0c"))   # the Duration's nanos elsewhere
    assert "xor eax" in _refused(code, anim(exit_xor=False))        # the exit does not answer 0


# Read by hand on each build (the render: 0x9335ef0, 0x9e84d50, 0xaac2430); the finder must agree.
REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0x94b5840, 0x933603c),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0xa02ef70, 0x9e84e9c),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 0xb1ba820, 0xaac257c),
}


def test_real_builds():
    for build, (default, anim_fn, ret) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}", default)
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        assert P._typing_dots(P.Image(exe)) == {"anim": anim_fn, "anim_ret": ret, "spec": "rdx"}, build


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
