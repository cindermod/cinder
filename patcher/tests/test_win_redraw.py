"""phxpatch._win_redraw_find (ui_redraw_msg, ui_redraw_token: runtime/ui/native_page.cpp's redraws).

On code made up here, in 2.0.101989's shape: the window procedure takes WM_USER + 1..0x14 through
`lea eax, [r - 0x401]; cmp eax, 0x13`, tests the validated ones against a mask (`mov ecx, MASK;
bt ecx, eax`), moves the window (`add rcx, imm` or `lea rcx, [rcx + imm]`) and calls a function
that compares the token (`cmp r9, [rcx + T]`) and jumps through a table to the message cases. The
force-draw case is the validated one that, before its first branch, sets `mov r8b, 1` and calls
the draw function: the one function the cases call both forced and unforced (`xor r8d, r8d`).
Checked: both window adjustments, that a branch ends a case's window, and that a forced call to
another function is not taken for the draw. The real builds are covered by test_build_scans.py.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_win_redraw.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

W, H, JT, DRAW, OTHER = 0x1000, 0x2000, 0x2800, 0x3000, 0x3100
FUNCS = [(W, 0x1100), (H, JT), (DRAW, DRAW + 1), (OTHER, OTHER + 1)]
MASK = (1 << 3) | (1 << 4)            # 0x404 and 0x405 need the token


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


def build(adjust="lea", case_404="draw"):
    data = bytearray(b"\xcc" * 0x4000)

    def put(at, code):
        data[at:at + len(code)] = code

    # the window procedure
    code = bytearray(bytes.fromhex("8d82fffbffff" "83f813" "7710"))     # lea eax, [rdx - 0x401]; cmp; ja
    code += b"\xb9" + struct.pack("<I", MASK) + bytes.fromhex("0fa3c1" "7305")   # mov ecx, MASK; bt ecx, eax; jae
    code += bytes.fromhex("488d4910" if adjust == "lea" else "4883c110")         # lea rcx, [rcx + 0x10] / add rcx, 0x10
    code += call(W + len(code), H) + b"\xc3"
    put(W, code)

    # the token check and the jump table
    code = bytearray(bytes.fromhex("4c3b89101b0000" "7520"))         # cmp r9, [rcx + 0x1b10]; jne
    code += bytes.fromhex("418d80fffbffff" "83f813" "7718")         # lea eax, [r8 - 0x401]; cmp eax, 0x13; ja
    at = H + len(code)
    code += b"\x48\x8d\x0d" + struct.pack("<i", JT - (at + 7))      # lea rcx, [rip + JT]
    code += bytes.fromhex("48630481" "4801c8" "ffe0")               # movsxd rax, [rcx + rax*4]; add; jmp rax
    put(H, code)

    cases, at = {}, H + 0x100
    put(at, b"\xc3")                                                # every other message: ret
    default, at = at, at + 0x10

    def case(msg, code):
        nonlocal at
        cases[msg] = at
        put(at, code)
        at += 0x20

    case(0x401, bytes.fromhex("4531c0") + call(at + 3, DRAW) + b"\xc3")       # xor r8d, r8d; call DRAW
    case(0x402, bytes.fromhex("41b001") + call(at + 3, DRAW) + b"\xc3")       # mov r8b, 1; call DRAW
    if case_404 == "draw":
        case(0x404, bytes.fromhex("41b001") + call(at + 3, DRAW) + b"\xc3")
    elif case_404 == "branch":                                               # jmp +0 first
        case(0x404, bytes.fromhex("eb00" "41b001") + call(at + 5, DRAW) + b"\xc3")
    else:                                                                    # forced, another function
        case(0x404, bytes.fromhex("41b001") + call(at + 3, OTHER) + b"\xc3")
    case(0x405, bytes.fromhex("b905000000") + call(at + 5, OTHER) + b"\xc3")  # mov ecx, 5; call OTHER
    for i in range(0x14):
        data[JT + 4 * i:JT + 4 * i + 4] = struct.pack("<i", cases.get(0x401 + i, default) - JT)
    put(DRAW, b"\xc3")
    put(OTHER, b"\xc3")
    return FakeImage(bytes(data))


class FakeImage:
    def __init__(self, data):
        self.data = data
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def rva_to_off(self, rva):
        return rva

    def func_of(self, rva):
        for b, e in FUNCS:
            if b <= rva < e:
                return b, e
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(self.data[beg:end], beg))


def _find(img):
    saved = P.sym_ui_gpui_wndproc
    P.sym_ui_gpui_wndproc = lambda img: W
    try:
        return P._win_redraw_find(img)
    finally:
        P.sym_ui_gpui_wndproc = saved


def _refused(img):
    try:
        _find(img)
    except P.PatchError as e:
        return str(e)
    return None


def test_lea_and_add_window_adjustments():
    for adjust in ("lea", "add"):
        assert _find(build(adjust)) == {"ui_redraw_msg": 0x404, "ui_redraw_token": 0x1b20}, adjust


def test_branch_ends_the_case():
    # `jmp; mov r8b, 1; call DRAW`: the force and the call come after the branch, so no case draws
    assert "force-draw case" in _refused(build(case_404="branch"))


def test_forced_call_to_another_function():
    # 0x404 forces a call to OTHER, which the cases never call unforced: not the draw function
    assert "force-draw case" in _refused(build(case_404="other"))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
