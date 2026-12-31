"""phxpatch._picker (runtime/ui/composer.cpp): Enter and the arrow keys in the message box's picker.

On code made up here in the shape of 2.0.101989's, 2.0.101321's and 2.0.102307's: that they are found, and what is
refused. The real builds are checked by test_build_scans.py. Run with `python -m pytest patcher/tests`
or `python patcher/tests/test_picker.py`.
"""
import os, struct, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
SEND, CLASSIFY, COMMIT, ENTER, MOVE, MENTION, USABLE, OTHER, FAR = range(0x1000, 0xa000, 0x1000)
ROW = 0xb000
THUNKS = 0xa000               # one `jmp` per table entry, 16 bytes apart
TABLE, BASE = 0x20040, 0x140000000
CALLS_BOTH = [f"call {COMMIT:#x}", f"call {CLASSIFY:#x}", "ret"]


def send(s=0x980):
    return ["push rbp", "mov r15, rcx", f"cmp dword ptr [rcx + {s:#x}], 2", "jne 0x1040",
            f"cmp byte ptr [r15 + {s + 0xb4:#x}], 0", "je 0x1020"] + CALLS_BOTH


def enter(s=0x980):
    return ["mov rbx, rcx", f"cmp dword ptr [rcx + {s:#x}], 2", "je 0x4200",
            f"mov rax, qword ptr [rbx + {s + 0xa8:#x}]", f"cmp rax, qword ptr [rbx + {s + 0x48:#x}]", "jae 0x4100",
            "imul rdx, rax, 0x130", f"add rdx, qword ptr [rbx + {s + 0x40:#x}]", f"call {OTHER:#x}",
            f"cmp byte ptr [rbx + {s + 0xb4:#x}], 1", "jne 0x4180", f"lea r14, [rbx + {s:#x}]", "mov rcx, r14",
            f"call {USABLE:#x}", "test al, al", "jne 0x4200", f"call {OTHER:#x}",
            f"mov qword ptr [rbx + {s:#x}], 2", f"call {OTHER:#x}", "call qword ptr [rip + 0x100]", "ret"]


def enter_321(s=0x7d0):
    """The index check without a jump, the state's address in rsi."""
    return ["mov r15, rcx", f"cmp dword ptr [rcx + {s:#x}], 2", "je 0x4200",
            f"mov rax, qword ptr [r15 + {s + 0xa8:#x}]", "imul rcx, rax, 0x130", f"add rcx, qword ptr [r15 + {s + 0x40:#x}]",
            "xor edx, edx", f"cmp rax, qword ptr [r15 + {s + 0x48:#x}]", "cmovb rdx, rcx", f"call {OTHER:#x}",
            f"lea rsi, [r15 + {s:#x}]", f"cmp byte ptr [r15 + {s + 0xb4:#x}], 1", "jne 0x4180", "mov rcx, rsi",
            f"call {USABLE:#x}", "test al, al", "jne 0x4200", "mov rcx, rsi", f"call {OTHER:#x}",
            f"mov qword ptr [r15 + {s:#x}], 2", f"call {OTHER:#x}", f"call {OTHER:#x}", "ret"]


def enter_307(s=0x9f8):
    """The row and whether it is usable come from two functions that get the state's address."""
    return ["mov rbx, rcx", f"cmp dword ptr [rcx + {s:#x}], 2", "je 0x4200", f"lea r14, [rbx + {s:#x}]",
            "mov rcx, r14", f"call {ROW:#x}", "mov rdx, rax", f"call {OTHER:#x}",
            "cmp qword ptr [r14], 2", "je 0x4200", "mov rcx, r14", f"call {USABLE:#x}", "test rax, rax", "je 0x4180",
            f"call {COMMIT:#x}", "ret", f"call {OTHER:#x}", "mov qword ptr [r14], 2", f"call {OTHER:#x}",
            "call qword ptr [rip + 0x100]", "ret"]


ROW_307 = ["mov rdx, qword ptr [rcx + 0xa8]", "xor eax, eax", "cmp rdx, qword ptr [rcx + 0x48]", f"jae {ROW + 10:#x}",
           "cmp byte ptr [rcx + 0xb4], 0", f"je {ROW + 10:#x}", "mov rcx, qword ptr [rcx + 0x40]", "imul rdx, rdx, 0x130",
           "lea r8, [rcx + rdx]", "cmovne rax, r8", "ret"]
USABLE_307 = ["mov rdx, qword ptr [rcx + 0xa8]", "cmp byte ptr [rcx + 0xb4], 1", f"jne {USABLE + 8:#x}",
              "cmp rdx, qword ptr [rcx + 0x48]", f"jae {USABLE + 8:#x}", "mov rcx, qword ptr [rcx + 0x40]", "setne al", "ret",
              "xor eax, eax", "ret"]


def move(s=0x980):
    return [f"cmp dword ptr [rcx + {s:#x}], 2", "jne 0x5010", "ret", "mov r12, rcx",
            f"mov r9, qword ptr [r12 + {s + 0xa8:#x}]", f"cmp dword ptr [r12 + {s + 0xb0:#x}], 2", "ret"]


def build(s=0x980, enter=enter):
    return {
        SEND: send(s), CLASSIFY: ["ret"], COMMIT: ["ret"], ENTER: enter(s), MOVE: move(s),
        MENTION: [f"cmp dword ptr [rcx + {s:#x}], 2", "je 0x6040", f"cmp dword ptr [rcx + {s + 0xb0:#x}], 0x40", "ret"],
        USABLE: ["mov rax, qword ptr [rcx + 0xa8]", "cmp rax, qword ptr [rcx + 0x48]", "jae 0x7020", "ret"],
        OTHER: ["ret"], FAR: ["ret"],
    }


def build_307():
    return {**build(0x9f8, enter_307), ROW: ROW_307, USABLE: USABLE_307}


ENTRIES = [OTHER, OTHER, OTHER, OTHER, OTHER, MOVE, ENTER, OTHER, MENTION, OTHER]


class Section:
    def __init__(self, rva, size):
        self.VirtualAddress = self.PointerToRawData = rva
        self.SizeOfRawData = size


class Image:
    text_rva, base = 0, BASE

    def __init__(self, funcs, entries=ENTRIES, read_at=TABLE):
        self.funcs, self.read_at = funcs, read_at
        data = bytearray(0x21000)
        for f, lines in funcs.items():
            for k, line in enumerate(lines):
                if line.startswith("cmp dword ptr [") and line.endswith("], 2"):
                    data[f + 0x100 + 0x10 * k:f + 0x105 + 0x10 * k] = struct.pack("<IB", int(line.split("+ ")[1][:-4], 16), 2)
        for i, fn in enumerate(entries):
            at = THUNKS + 0x10 * i
            data[at - 1] = 0xcc
            data[at:at + 5] = b"\xe9" + struct.pack("<i", fn - at - 5)
            data[TABLE + 8 * i:TABLE + 8 * i + 8] = struct.pack("<Q", BASE + at)
        self.data, self._text_bytes, self.secs = data, bytes(data[:0x10000]), {".rdata": Section(0x20000, 0x1000)}

    def rva_to_off(self, rva):
        return rva

    def refs(self, rva):
        return [FAR] if rva == self.read_at else []

    def func_of(self, rva):
        f = rva & ~0xfff
        if f not in self.funcs:
            raise P.PatchError(f"no function covers {rva:#x}")
        return f, f + 0x400

    def disasm(self, beg, end):
        if THUNKS <= beg < THUNKS + 0x1000:
            return [I(beg, "jmp", hex(beg + 5 + struct.unpack("<i", self.data[beg + 1:beg + 5])[0]))]
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg]) if beg + k < end]


def picker(funcs, args=None, **kw):
    img = Image(funcs, **kw)
    sites = {}
    for f in funcs:
        for x in img.disasm(f, f + 0x400):
            if x.mnemonic == "call" and x.op_str.startswith("0x"):
                sites.setdefault(int(x.op_str, 16), []).append(x.address)
    saved = P._call_sites, P.pattern_copies, P._stack_args
    P._stack_args = lambda img, f: (args or {}).get(f, 4)       # 4: nothing from the stack
    P._call_sites = lambda img, f: sites.get(f, [])
    P.pattern_copies = lambda img, name: [{"submit_classify": CLASSIFY, "autocomplete_enter": COMMIT}[name]]
    try:
        return P._picker(img)
    finally:
        P._call_sites, P.pattern_copies, P._stack_args = saved


def refused(why, funcs, **kw):
    try:
        got = picker(funcs, **kw)
    except P.PatchError as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def changed(f, old, new, **kw):
    funcs = build(**kw)
    assert old in funcs[f], old
    funcs[f] = [new if line == old else line for line in funcs[f]]
    return funcs


def test_found():
    assert picker(build()) == {"enter": ENTER, "move": MOVE, "state": 0x980, "index": 0xa28, "kind": 0xa30}
    assert picker(build(0x7d0, enter_321)) == {"enter": ENTER, "move": MOVE, "state": 0x7d0, "index": 0x878, "kind": 0x880}


def test_found_on_307():
    want = {"enter": ENTER, "move": MOVE, "state": 0x9f8, "index": 0xaa0, "kind": 0xaa8}
    assert picker(build_307()) == want
    assert picker(build_307(), entries=ENTRIES[2:] + [OTHER, OTHER]) == want


def test_307_refusals():
    def but(f, old, new):
        funcs = build_307()
        assert old in funcs[f], old
        return {**funcs, f: [new if line == old else line for line in funcs[f]]}
    no = "picker_enter: expected 1, found 0"
    for f in (ROW, USABLE):    # each has to answer 0 for an index past the rows, before it reads them
        refused(no, but(f, "cmp rdx, qword ptr [rcx + 0x48]", "cmp rdx, qword ptr [rcx + 0x50]"))
        refused(no, but(f, "mov rdx, qword ptr [rcx + 0xa8]", "mov rdx, qword ptr [rcx + 0xa0]"))
        refused(no, but(f, "xor eax, eax", "mov al, 1"))
    refused(no, but(ROW, f"jae {ROW + 10:#x}", "nop"))
    refused(no, but(USABLE, f"jae {USABLE + 8:#x}", f"jae {USABLE + 5:#x}"))
    refused(no, but(ENTER, "test rax, rax", "test al, al"))
    refused(no, but(ENTER, "je 0x4180", "jne 0x4180"))
    refused(no, but(ENTER, "mov qword ptr [r14], 2", "mov qword ptr [r14], 1"))
    refused(no, but(ENTER, "call qword ptr [rip + 0x100]", "nop"))


def test_pane_send():
    refused("picker: pane_send: expected 1, found 0", {**build(), SEND: send()[:-3] + [f"call {CLASSIFY:#x}", "ret"]})
    refused("picker: pane_send: expected 1, found 2", {**build(), FAR: CALLS_BOTH})
    refused("does not ask for a highlighted row", changed(SEND, "cmp byte ptr [r15 + 0xa34], 0", "cmp byte ptr [r15 + 0xa38], 0"))


def test_an_index_past_the_rows_has_to_be_safe():
    no = "picker_enter: expected 1, found 0"
    # read without a check, checked against something else, or the check comes after the use
    refused(no, changed(ENTER, "cmp rax, qword ptr [rbx + 0x9c8]", "cmp rax, qword ptr [rbx + 0x9c0]"))
    refused(no, changed(ENTER, "jae 0x4100", "nop"))
    refused(no, changed(ENTER, "mov rax, qword ptr [rbx + 0xa28]", "mov rax, qword ptr [rbx + 0xa20]"))
    # `usable` says yes without looking at the count
    refused(no, changed(USABLE, "cmp rax, qword ptr [rcx + 0x48]", "cmp rax, qword ptr [rcx + 0x50]"))
    refused(no, changed(USABLE, "jae 0x7020", "nop"))


def test_nothing_highlighted_has_to_close_and_send():
    no = "picker_enter: expected 1, found 0"
    refused(no, changed(ENTER, "cmp byte ptr [rbx + 0xa34], 1", "cmp byte ptr [rbx + 0xa35], 1"))
    refused(no, changed(ENTER, "jne 0x4200", "je 0x4200"))
    refused(no, changed(ENTER, "mov qword ptr [rbx + 0x980], 2", "mov qword ptr [rbx + 0x980], 1"))
    refused(no, changed(ENTER, "call qword ptr [rip + 0x100]", "nop"))
    refused("picker_enter: expected 1, found 2", {**build(), FAR: enter()})


def test_the_hooks_pass_on_the_registers_only():
    for n in (5, None):        # None: a prologue _stack_args can't read
        refused("picker_enter: 0x4000 reads more", build(), args={ENTER: n})
        refused("picker_move: 0x5000 reads more", build(), args={MOVE: n})


def test_the_table():
    refused("the table with picker_enter as entry 6 or 4: expected 1, found 0", build(), read_at=TABLE + 8)
    refused("does not compare 0xa30 with '@'", build(), entries=ENTRIES[:8] + [OTHER, OTHER])
    refused("does not move the picker's highlighted row", build(), entries=ENTRIES[:5] + [OTHER] + ENTRIES[6:])
    refused("does not move the picker's highlighted row", changed(MOVE, "mov r9, qword ptr [r12 + 0xa28]", "mov r9, qword ptr [r12 + 0xa20]"))


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
