"""phxpatch._render_image_shift and _check_paint_image: how core/inline_icons.cpp builds the
Arc<RenderImage> it hands to Window::paint_image (every plugin's <img>, js/cinder/ui.js).

2.0.101989 moved every RenderImage field 8 bytes on (a new first field, an Arc of nothing), and
paint_image was refused there, so no <img> drew (MessageLinkEmbeds' avatars, ...). The shift is read
from gpui's RenderImage::new, inlined in a few places. On code made up here: shift 0 and 8, the Arc
check, constructors that disagree; on 2.0.101321, 2.0.101652 and 2.0.101989 when they are on this
machine (as test_build_scans.py finds them): the shift and paint_image's check.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_render_image.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

BASE = 0x1000


def ctor(shift, head="zero", alloc=True):
    """RenderImage::new as 2.0.101652 (shift 0) or 2.0.101989 (shift 8, rsi) inline it."""
    s = shift
    if s == 0:
        reg_rm = 1   # rcx
        code = bytes.fromhex("41b801000000")                                  # mov r8d, 1
        code += bytes.fromhex("4c8981") + struct.pack("<i", 0xf0)              # mov [rcx + 0xf0], r8
        code += bytes.fromhex("c781") + struct.pack("<i", 0x138) + bytes.fromhex("0000803f")
        for i, off in enumerate((0xf8, 0x108, 0x118, 0x128)):
            code += bytes.fromhex("0f11") + bytes([0x81 | (i << 3)]) + struct.pack("<i", off)
        code += bytes.fromhex("48c70100000000")                               # mov qword [rcx], 0
        code += bytes.fromhex("c7410800000000")                               # mov dword [rcx + 8], 0
        code += bytes.fromhex("c6415002")                                     # mov byte [rcx + 0x50], 2
        code += bytes.fromhex("c781e4000000ffffffff")                         # mov dword [rcx + 0xe4], -1
        return code + b"\xc3"
    code = b""
    if alloc:
        code += bytes.fromhex("b910000000" "ba08000000") + b"\xe8" + struct.pack("<i", 0)   # mov ecx, 0x10; mov edx, 8; call
        code += bytes.fromhex("48c70001000000" "48c7400801000000")                         # [rax] = 1, [rax + 8] = 1
    code += bytes.fromhex("48899e") + struct.pack("<i", 0xf8)                 # mov [rsi + 0xf8], rbx
    code += bytes.fromhex("c786") + struct.pack("<i", 0x140) + bytes.fromhex("0000803f")
    for i, off in enumerate((0x100, 0x110, 0x120, 0x130)):
        code += bytes.fromhex("0f11") + bytes([0x86 | (i << 3)]) + struct.pack("<i", off)
    code += bytes.fromhex("488906") if head == "rax" else bytes.fromhex("48c70600000000")
    code += bytes.fromhex("48c7460800000000")                                 # mov qword [rsi + 8], 0
    code += bytes.fromhex("c6465802")                                         # mov byte [rsi + 0x58], 2
    code += bytes.fromhex("c786ec000000ffffffff")                             # mov dword [rsi + 0xec], -1
    return code + b"\xc3"


class Section:
    Name = b".text\0\0\0"
    PointerToRawData = 0
    VirtualAddress = BASE


class FakeImage:
    def __init__(self, *funcs):
        data = b"\xcc" * 0x80
        for f in funcs:
            data += f + b"\xcc" * 0x80
        self.data = bytearray(data)
        Section.SizeOfRawData = len(data)
        self.pe = type("PE", (), {"sections": [Section]})()

    def rva_to_off(self, rva):
        return rva - BASE


def shift(*funcs):
    return P._render_image_shift(FakeImage(*funcs))


def error(*funcs):
    try:
        return f"no error: {shift(*funcs)}"
    except P.PatchError as e:
        return str(e)


def test_made_up():
    assert shift(ctor(0)) == 0
    assert shift(ctor(8, head="rax")) == 8
    assert shift(ctor(8, head="rax"), ctor(8, head="rax", alloc=False)) == 8   # one shows the Arc
    assert "Arc of nothing" in error(ctor(8, head="rax", alloc=False))
    assert "starts the image with" in error(ctor(8, head="zero"))
    assert "shifts [0, 8]" in error(ctor(0), ctor(8, head="rax"))
    assert "shifts []" in error(b"\x90" * 16)


REF = os.path.join(os.path.dirname(PATCHER), "_ref")
BUILDS = {
    "101321": (os.path.join(REF, "phoenix-2.0.101321", "Discord.exe"), 0, 0x9bbbfd0),
    "101652": (os.path.join(REF, "phoenix-2.0.101652", "Discord.exe"), 0, 0xa926aa0),
    "101989": (os.path.join(REF, "phoenix-2.0.101989", "Discord.exe"), 8, 0xb958840),
}


def _named():
    out = {}
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        build, _, path = item.partition("=")
        if path:
            out[build.strip()] = path.strip()
    return out


def test_real_builds():
    named = _named()
    for build, (default, want, paint) in BUILDS.items():
        exe = os.environ.get(f"PHX_EXE_{build}") or named.get(build) or default
        if not os.path.isfile(exe):
            print(f"skip  {build}: no {exe}")
            continue
        img = P.Image(exe)
        assert P._render_image_shift(img) == want, build
        P._check_paint_image(img, paint)   # raises if paint_image reads other offsets
        img._render_image_shift[:] = [8 - want]   # the other layout: refused
        try:
            P._check_paint_image(img, paint)
            raise AssertionError(f"{build}: paint_image accepted with shift {8 - want}")
        except P.PatchError:
            pass


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
