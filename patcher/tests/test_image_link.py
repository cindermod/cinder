"""phxpatch.sym_msg_image_link_hide (ImageLink, runtime/plugins/imageLink/native.cpp).

On code made up here in the shape of 2.0.101989's check (one embed of type "image" or "gifv",
drawn inline, and a lone link node): that the finder takes it, and what it refuses. The real
builds are checked in test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_image_link.py`.
"""
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

TEXT, INLINE = 0x1000, 0x3f00


def check(at, embeds=1, image=True, calls=1, mask=True):
    """The check at rva `at`: (code, end). Jumps are rel32, patched once the labels are known."""
    code, fix, lab = bytearray(), [], {}

    def emit(hexs):
        code.extend(bytes.fromhex(hexs))

    def jump(op, label):                       # op: "0f85" jne, "0f84" je, "0f87" ja, "0f83" jae
        emit(op)
        fix.append((len(code), label))
        code.extend(b"\0\0\0\0")

    emit("4883ec28")                           # sub rsp, 0x28
    emit("4983f9" + f"{embeds:02x}")           # cmp r9, embeds
    jump("0f85", "false")
    emit("498b4038" "4d8b4840" "4983f904")     # mov rax, [r8+0x38]; mov r9, [r8+0x40]; cmp r9, 4
    jump("0f84", "gifv")
    if image:
        emit("41b9696d6167" "443308" "0fb64004" "83f065" "4409c8")  # "imag" ^ [rax] | ("e" ^ [rax+4])
        jump("0f85", "false")
    else:
        jump("0f85", "false")
    lab["inline"] = len(code)
    emit("4889ce" "4889d7" "4c89c1")           # mov rsi, rcx; mov rdi, rdx; mov rcx, r8
    for _ in range(calls):
        here = at + len(code)
        emit("e8" + struct.pack("<i", INLINE - (here + 5)).hex())
    emit("89c1" "31c0" "4885ff")               # mov ecx, eax; xor eax, eax; test rdi, rdi
    jump("0f84", "out")
    emit("84c9")                               # test cl, cl
    jump("0f84", "out")
    emit("0fb60e" "83f918")                    # movzx ecx, byte [rsi]; cmp ecx, 0x18
    jump("0f87", "out")
    if mask:
        emit("41b800006001" "410fa3c8")        # mov r8d, 0x1600000; bt r8d, ecx
        jump("0f83", "out")
    emit("4883ff01" "0f94c0")                  # cmp rdi, 1; sete al
    lab["out"] = len(code)
    emit("4883c428" "c3")                      # add rsp, 0x28; ret
    lab["gifv"] = len(code)
    emit("813867696676")                       # cmp dword [rax], "gifv"
    jump("0f84", "inline")
    lab["false"] = len(code)
    emit("31c0" "4883c428" "c3")               # xor eax, eax; add rsp, 0x28; ret
    for pos, label in fix:
        code[pos:pos + 4] = struct.pack("<i", lab[label] - (pos + 4))
    return bytes(code)


class FakeImage:
    def __init__(self, *funcs):
        self.text_rva = TEXT
        self.funcs, blob, at = [], bytearray(), TEXT
        for f in funcs:
            code = f(at)
            self.funcs.append((at, at + len(code)))
            blob += code + b"\xcc" * (0x100 - len(code) % 0x100)
            at = TEXT + len(blob)
        self._text_bytes = bytes(blob)
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        for b, e in self.funcs:
            if b <= rva < e:
                return b, e
        raise P.PatchError(f"no function at {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(self._text_bytes[beg - TEXT:end - TEXT], beg))


def _refused(*funcs):
    try:
        P.sym_msg_image_link_hide(FakeImage(*funcs))
    except P.PatchError as e:
        return str(e)
    return None


def test_made_up_code_decodes_as_meant():
    ops = [(i.mnemonic, i.op_str) for i in FakeImage(check).disasm(TEXT, TEXT + len(check(TEXT)))]
    assert ("cmp", "r9, 1") in ops and ("bt", "r8d, ecx") in ops and ("sete", "al") in ops
    assert ("cmp", "dword ptr [rax], 0x76666967") in ops and ("mov", "r9d, 0x67616d69") in ops


def test_found():
    assert P.sym_msg_image_link_hide(FakeImage(check)) == TEXT
    assert P.sym_msg_image_link_hide(FakeImage(lambda at: check(at, image=False), check)) == TEXT + 0x100


def test_refusals():
    assert "found 2" in _refused(check, check)
    assert "found 0" in _refused(lambda at: check(at, embeds=2))     # not "exactly one embed"
    assert "found 0" in _refused(lambda at: check(at, image=False))  # gifv only
    assert "found 0" in _refused(lambda at: check(at, calls=2))      # more than the inline check
    assert "found 0" in _refused(lambda at: check(at, mask=False))   # no link-kind test


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
