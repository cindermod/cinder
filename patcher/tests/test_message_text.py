"""phxpatch._message_text (MessageLogger's old versions, runtime/ui/message_top.cpp): the function that
adds a message's text, and where its props have the message's id.

On code made up here in the shape of 2.0.101652's and 2.0.101989's: that both are found, and what is
refused. The real builds are checked by test_build_scans.py. Run with `python -m pytest patcher/tests`
or `python patcher/tests/test_message_text.py`.
"""
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
TEXT, OTHER = 0x10000, 0x20000
START = ["push rbp", "sub rsp, 0x168", "lea rbp, [rsp + 0x80]", "mov rsi, rcx", "mov rax, qword ptr [rdx]",
         "cmp byte ptr [rax], 0", "je 0x100d1"]
# env copied 16 bytes at a time (2.0.101652), and with rep movsq (2.0.101989)
VECTORS = ["movups xmm0, xmmword ptr [rdx + 8]", "movups xmm1, xmmword ptr [rdx + 0x18]",
           "movaps xmmword ptr [rbp + 0x20], xmm1", "movaps xmmword ptr [rbp + 0x10], xmm0", "mov r15, qword ptr [rbp + 0x10]"]
MOVSQ = ["add rdx, 8", "lea rax, [rbp - 0x28]", "mov ecx, 0xa", "mov rdi, rax", "mov rsi, rdx",
         "rep movsq qword ptr [rdi], qword ptr [rsi]", "mov r15, qword ptr [rax]"]
REST = ["movabs r10, 0x41b0000041800000", "mov dword ptr [r8 + 0x18], 0x41600000", "mov rcx, qword ptr [rbx + 0x5e0]",
        "mov rdx, qword ptr [r15 + 0x1f8]", "movss xmm0, dword ptr [r13]", "mov r8, rsi", "call 0x30000", "ret"]


def code(copy=VECTORS, rest=REST):
    return START + copy + rest


class Image:
    text_rva = 0

    def __init__(self, funcs):
        self.funcs = funcs
        text = bytearray(0x40000)
        for f, lines in funcs.items():
            for k, line in enumerate(lines):
                if line.endswith("0x41b0000041800000"):
                    text[f + k * 0x10:f + k * 0x10 + 8] = P._TEXT_SIZES
        self._text_bytes = bytes(text)

    def func_of(self, rva):
        for f in self.funcs:
            if f <= rva < f + 0x600:
                return f, f + 0x600
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        def split(line):
            op, _, args = line.partition(" ")
            return (f"rep {args.partition(' ')[0]}", args.partition(" ")[2]) if op == "rep" else (op, args)
        return [I(beg + k, *split(line)) for k, line in enumerate(self.funcs[beg])]


def refused(funcs, why="msg_text_build: expected 1, found 0"):
    try:
        got = P._message_text(Image(funcs))
    except P.PatchError as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def swapped(old, new, copy=VECTORS):
    lines = code(copy)
    assert old in lines, old
    return {TEXT: [new if x == old else x for x in lines]}


def test_both_shapes():
    for copy in (VECTORS, MOVSQ):
        img = Image({TEXT: code(copy)})
        assert P._message_text(img) == {"fn": TEXT, "id": 0x1f8}
        assert P.sym_msg_text_build(img) == TEXT
        assert P.DERIVED_FIELDS["content_props_message_id"](img) == 0x1f8


def test_a_build_that_moves_the_id():
    funcs = swapped("mov rdx, qword ptr [r15 + 0x1f8]", "mov rdx, qword ptr [r15 + 0x210]")
    assert P._message_text(Image(funcs)) == {"fn": TEXT, "id": 0x210}


def test_the_shape_message_top_cpp_relies_on():
    refused(swapped("cmp byte ptr [rax], 0", "test rax, rax"))
    refused(swapped("mov dword ptr [r8 + 0x18], 0x41600000", "mov dword ptr [r8 + 0x18], 0x41500000"))
    # the props are env's second qword, not its fourth
    refused(swapped("mov r15, qword ptr [rbp + 0x10]", "mov r15, qword ptr [rbp + 0x20]"))
    refused(swapped("add rdx, 8", "add rdx, 0x10", MOVSQ))
    # the id is the second argument of a call, read from the props
    refused(swapped("mov r8, rsi", "mov rdx, rsi"))
    refused(swapped("mov rcx, qword ptr [rbx + 0x5e0]", "mov r15, qword ptr [rbx + 0x5e0]"))
    refused(swapped("call 0x30000", "jmp 0x10200"))


def test_an_argument_picked_before_the_call():
    """Canary 2.0.102318: forward jumps between the id and the call, all landing at or before it."""
    def picked(first, second, after=()):
        return {TEXT: code(rest=REST[:-2] + [f"je {first:#x}", "xor ecx, ecx", f"jmp {second:#x}", "mov ecx, 2", "call 0x30000", *after, "ret"])}
    at = TEXT + len(code(rest=REST[:-2]))   # the je; the call is 4 on
    assert P._message_text(Image(picked(at + 3, at + 4))) == {"fn": TEXT, "id": 0x1f8}
    refused(picked(at + 3, at + 5))            # past the call
    refused(picked(at + 9, at + 4))
    refused(picked(at - 2, at + 4))            # back
    refused({TEXT: code(rest=REST[:-2] + [f"je {at + 2:#x}", "mov rdx, rcx", "call 0x30000", "ret"])})
    refused({TEXT: code(rest=REST[:-2] + ["jmp rax", "call 0x30000", "ret"])})


def test_a_fifth_argument():
    """START's frame has its return address at rbp + 0xf0, so the fifth argument is at rbp + 0x118."""
    at = "mov rax, qword ptr [rbp + {:#x}]"
    P._message_text(Image({TEXT: code(rest=REST[:-1] + [at.format(0x110), "ret"])}))
    refused({TEXT: code(rest=REST[:-1] + [at.format(0x118), "ret"])}, "reads more than the registers' arguments (5)")


def test_two_ids_or_two_functions():
    refused({TEXT: code(rest=REST[:-1] + ["mov rdx, qword ptr [r15 + 0x200]", "call 0x30000", "ret"])})
    refused({TEXT: code(), OTHER: code(MOVSQ)}, "msg_text_build: expected 1, found 2")


def test_the_sizes_of_what_message_top_cpp_makes():
    def moved(*lines):
        try:
            return P._moved_bytes(Image({TEXT: list(lines)}), TEXT)
        except P.PatchError as e:
            assert "expected 1, found" in str(e), e
    assert moved("mov rsi, rcx", "mov r8d, 0x168", "mov rcx, rbx", "call 0x30000", "ret") == 0x168
    assert moved("mov ecx, 0x1c", "mov rdi, rax", "rep movsq qword ptr [rdi], qword ptr [rsi]", "ret") == 0xe0
    assert moved("mov ecx, 0x88", "mov rdi, rax", "rep movsb byte ptr [rdi], byte ptr [rsi]", "ret") == 0x88
    box = {TEXT: ["lea rcx, [rbp - 0x30]", f"call {OTHER:#x}", "call 0x30000", "ret"],
           OTHER: ["mov ecx, 0x148", "mov rdi, rax", "rep movsb byte ptr [rdi], byte ptr [rsi]", "ret"]}
    assert P._moved_bytes(Image(box), TEXT) == 0x148
    # none, two different ones, or a number that is no size of a move
    assert moved("mov r8d, 0x168", "ret") is None
    assert moved("mov r8d, 0x168", "call 0x30000", "mov r8d, 0x100", "call 0x30000") is None
    assert moved("mov ecx, 0x168", "call rax") is None


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
