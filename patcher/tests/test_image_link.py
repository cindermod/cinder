"""phxpatch.sym_msg_image_link_hide and sym_msg_image_link_reply (ImageLink,
runtime/plugins/imageLink/native.cpp).

On code made up here in the shape of 2.0.101989's check (one embed of type "image" or "gifv",
drawn inline, and a lone link node), with a caller that stores None when it answers true, and of
the reply quote's inlined copy: that the finders take them, and what they refuse. The real builds are checked in test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_image_link.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

import numpy as np

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

TEXT, SLOT = 0x1000, 0x400
INLINE = TEXT + 0x10 * SLOT                     # isEmbedInline, after the slots


def asm(parts, resolve=True):
    """parts: hex strings, ("label", name) and (jcc opcode hex, name) for a rel32 jump."""
    code, fix, lab = bytearray(), [], {}
    for p in parts:
        if isinstance(p, str):
            code.extend(bytes.fromhex(p))
        elif p[0] == "label":
            lab[p[1]] = len(code)
        else:
            code.extend(bytes.fromhex(p[0]))
            fix.append((len(code), p[1]))
            code.extend(b"\0\0\0\0")
    for pos, label in fix if resolve else ():
        code[pos:pos + 4] = struct.pack("<i", lab[label] - (pos + 4))
    return bytes(code)


def call(at, pos, target):
    return "e8" + struct.pack("<i", target - (at + pos + 5)).hex()


def check(at, embeds=1, image=True, calls=1, mask=True, last=1):
    """The hide check at rva `at`."""
    p = ["4883ec28",                              # sub rsp, 0x28
         "4983f9" + f"{embeds:02x}", ("0f85", "false"),  # cmp r9, embeds; jne
         "498b4038" "4d8b4840" "4983f904",        # mov rax, [r8+0x38]; mov r9, [r8+0x40]; cmp r9, 4
         ("0f84", "gifv")]
    if image:
        p += ["41b9696d6167" "443308" "0fb64004" "83f065" "4409c8"]  # "imag" ^ [rax] | ("e" ^ [rax+4])
    p += [("0f85", "false"), ("label", "inline"),
          "4889ce" "4889d7" "4c89c1"]             # mov rsi, rcx; mov rdi, rdx; mov rcx, r8
    pre = len(asm(p, resolve=False))              # the jumps' labels come later; the length is right
    p += [call(at, pre + 5 * n, INLINE) for n in range(calls)]
    p += ["89c1" "31c0" "4885ff", ("0f84", "out"),  # mov ecx, eax; xor eax, eax; test rdi, rdi
          "84c9", ("0f84", "out"),                # test cl, cl
          "0fb60e" "83f918", ("0f87", "out")]     # movzx ecx, byte [rsi]; cmp ecx, 0x18
    if mask:
        p += ["41b800006001" "410fa3c8", ("0f83", "out")]  # mov r8d, 0x1600000; bt r8d, ecx
    p += ["4883ff" + f"{last:02x}" "0f94c0",      # cmp rdi, last; sete al
          ("label", "out"), "4883c428" "c3",      # add rsp, 0x28; ret
          ("label", "gifv"), "813867696676", ("0f84", "inline"),  # cmp dword [rax], "gifv"
          ("label", "false"), "31c0" "4883c428" "c3"]
    return asm(p)


def caller(target, store=True):
    """`call target; test al, al; je; mov qword ptr [rsi], -2 (or 0); ret`."""
    return lambda at: bytes.fromhex(call(at, 0, target) + "84c0" "7408" "48c706" +
                                    ("feffffff" if store else "00000000") + "c3" "c3")


def reply(at, mask=0x1600000, ret_reg="f0"):
    """The reply quote's copy: check(message) -> bool, over 0x100 bytes."""
    p = ["56" "57" "4156" "4883ec20",             # push rsi; push rdi; push r14; sub rsp, 0x20
         "4c8bb1c8000000" "488bb1c0000000" "488bb9e0010000",  # r14 = count, rsi = embeds, rdi = text len
         "90" * 0xd0,
         "4983fe01", ("0f85", "false"),           # cmp r14, 1; jne
         "488b4638" "488b4e40",                   # mov rax, [rsi+0x38]; mov rcx, [rsi+0x40]
         "4883f904", ("0f84", "gifv"),            # cmp rcx, 4
         "4883f905", ("0f85", "false"),           # cmp rcx, 5
         "b9696d6167" "3308" "0fb64004" "83f065" "09c8", ("0f85", "false"),  # "imag" ^ [rax] | "e" ^ [rax+4]
         ("e9", "inline"),
         ("label", "gifv"), "813867696676", ("0f85", "false"),  # cmp dword [rax], "gifv"
         ("label", "inline"), "4889f1"]           # mov rcx, rsi
    pre = len(asm(p, resolve=False))
    p += [call(at, pre, INLINE),
          "84c0", ("0f84", "false"),              # test al, al
          "0fb607" "31f6" "83f818", ("0f87", "out"),  # movzx eax, byte [rdi]; xor esi, esi; cmp eax, 0x18
          "b9" + struct.pack("<I", mask).hex() + "0fa3c1", ("0f83", "out"),  # mov ecx, MASK; bt ecx, eax
          "4883ff01" "400f94c6", ("e9", "out"),   # cmp rdi, 1; sete sil
          ("label", "false"), "31f6",             # xor esi, esi
          ("label", "out"), "89" + ret_reg,       # mov eax, esi
          "4883c420" "415e" "5f" "5e" "c3"]
    return asm(p)


def inline(rich=True):
    """isEmbedInline: compares the type with "gifv" and "rich"."""
    return bytes.fromhex("813967696676" + ("813972696368" if rich else "") + "31c0" "c3")


class FakeImage:
    """Each function in a slot of its own, TEXT + n * SLOT; isEmbedInline at INLINE."""
    def __init__(self, *funcs, rich=True):
        self.text_rva, self.is_elf = TEXT, False
        blob, self.funcs = bytearray(b"\xcc" * (INLINE - TEXT)), []
        for n, f in enumerate(funcs):
            at = TEXT + n * SLOT
            code = f(at)
            assert len(code) <= SLOT
            blob[at - TEXT:at - TEXT + len(code)] = code
            self.funcs.append((at, at + len(code)))
        stub = inline(rich)
        blob += stub
        self.funcs.append((INLINE, INLINE + len(stub)))
        self._text_bytes = bytes(blob)
        self.text = np.frombuffer(self._text_bytes, dtype=np.uint8)
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        for b, e in self.funcs:
            if b <= rva < e:
                return b, e
        raise P.PatchError(f"no function at {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(self._text_bytes[beg - TEXT:end - TEXT], beg))


def _refused(*funcs, find=P.sym_msg_image_link_hide, **kw):
    try:
        find(FakeImage(*funcs, **kw))
    except P.PatchError as e:
        return str(e)
    return None


def test_made_up_code_decodes_as_meant():
    img = FakeImage(check, caller(TEXT), reply)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.funcs[0])]
    assert ("cmp", "r9, 1") in ops and ("bt", "r8d, ecx") in ops and ("sete", "al") in ops
    assert ("cmp", "dword ptr [rax], 0x76666967") in ops and ("mov", "r9d, 0x67616d69") in ops
    assert ("call", f"{INLINE:#x}") in ops
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.funcs[1])]
    assert ops[:4] == [("call", f"{TEXT:#x}"), ("test", "al, al"), ("je", f"{TEXT + SLOT + 0x11:#x}"),
                       ("mov", "qword ptr [rsi], 0xfffffffffffffffe")]
    b, e = img.funcs[2]
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(b, e)]
    assert 0x100 < e - b <= 0x400 and ops[-1] == ("ret", "")
    assert ("cmp", "r14, 1") in ops and ("call", f"{INLINE:#x}") in ops and ("bt", "ecx, eax") in ops
    assert ("mov", "ecx, 0x1600000") in ops and ("sete", "sil") in ops and ("mov", "eax, esi") in ops


def test_found():
    assert P.sym_msg_image_link_hide(FakeImage(check, caller(TEXT))) == TEXT
    assert P.sym_msg_image_link_hide(FakeImage(lambda at: check(at, image=False), check,
                                               caller(TEXT), caller(TEXT + SLOT))) == TEXT + SLOT
    assert P.sym_msg_image_link_reply(FakeImage(check, caller(TEXT), reply)) == TEXT + 2 * SLOT


def test_refusals():
    assert "found 2" in _refused(check, check, caller(TEXT), caller(TEXT + SLOT))
    assert "found 0" in _refused(lambda at: check(at, embeds=2), caller(TEXT))     # not "exactly one embed"
    assert "found 0" in _refused(lambda at: check(at, image=False), caller(TEXT))  # gifv only
    assert "found 0" in _refused(lambda at: check(at, calls=2), caller(TEXT))      # more than the inline check
    assert "found 0" in _refused(lambda at: check(at, mask=False), caller(TEXT))   # no link-kind test
    assert "found 0" in _refused(lambda at: check(at, last=2), caller(TEXT))       # sete not on `cmp .., 1`
    assert "found 0" in _refused(check)                                            # no caller
    assert "found 0" in _refused(check, caller(TEXT, store=False))                 # a caller, but no None store
    assert "found 0" in _refused(check, caller(TEXT), rich=False)                  # the call is not isEmbedInline


def test_reply_refusals():
    find = P.sym_msg_image_link_reply
    assert "found 2" in _refused(check, caller(TEXT), reply, reply, find=find)
    assert "found 0" in _refused(check, caller(TEXT), lambda at: reply(at, mask=0xb00000), find=find)  # not the hide mask
    assert "found 0" in _refused(check, caller(TEXT), lambda at: reply(at, ret_reg="f8"), find=find)   # returns edi
    assert "image link hide check" in _refused(reply, find=find)                   # the hide check comes first


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
