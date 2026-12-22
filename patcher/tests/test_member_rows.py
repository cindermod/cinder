"""phxpatch._member_rows (runtime/ui/member_row.cpp): the member list's row builders.

On code made up here in the shape of 2.0.101989's, which has a fourth "member-row" builder with other
props: that the three are told apart, and what is refused. The real builds are checked by
test_build_scans.py. Run with `python -m pytest patcher/tests` or `python patcher/tests/test_member_rows.py`.
"""
import os, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
A, B, C, POPOUT, WRAP_A, WRAP_B, OUTER_B, WRAP_C, HOSTED, LIST, OTHER = range(0x10000, 0xc0000, 0x10000)

PROPS = ["mov rbx, rdx", "mov rax, qword ptr [rdx + 8]", "mov rax, qword ptr [rbx + 0x270]", "mov al, byte ptr [rbx + 0x29e]",
         "mov rax, qword ptr [rbx + 0x250]", "movups xmm0, xmmword ptr [rbx + 0x240]", "ret"]


def build():
    """{function: (size, code)}"""
    return {
        A: (0x2f45, PROPS), B: (0x2f35, PROPS), C: (0x2ec7, [x for x in PROPS if "rdx + 8" not in x]),
        POPOUT: (0x2e9f, ["mov rbx, rdx", "mov rax, qword ptr [rbx + 0x240]", "movups xmm0, xmmword ptr [rbx + 0x270]", "ret"]),
        WRAP_A: (0xa8, [f"call {A:#x}", "ret"]), WRAP_B: (0xa8, [f"call {B:#x}", "ret"]),
        OUTER_B: (0x12d, [f"call {B:#x}", f"call {WRAP_B:#x}", "ret"]), WRAP_C: (0xa8, [f"call {C:#x}", "ret"]),
        HOSTED: (0x9b9, [f"call {WRAP_A:#x}", "ret"]),
        LIST: (0x177f, ["mov qword ptr [rbp + 0x320], rcx", "mov qword ptr [rbp + 0x328], rcx", "lea rcx, [rbp + 0x320]",
                        "lea rdx, [rbp + 0x760]", f"call {OUTER_B:#x}", "ret"]),
        OTHER: (0x5bd, [f"call {WRAP_C:#x}", f"call {POPOUT:#x}", "ret"]),
    }


class Image:
    def __init__(self, funcs):
        self.funcs = funcs

    def func_of(self, rva):
        for f, (size, _) in self.funcs.items():
            if f <= rva < f + size:
                return f, f + size
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.funcs[beg][1])]


def rows(funcs, crate="discord-desktop-channel-members/", args={}):
    img = Image(funcs)
    sites = {}
    for f in funcs:
        for x in img.disasm(f, 0):
            if x.mnemonic == "call":
                sites.setdefault(int(x.op_str, 16), []).append(x.address)
    files = {"hosted_row.rs": {HOSTED}, "mana_member_list.rs": {LIST}}
    fakes = {"_location_funcs_any": lambda img, path: files[path.rsplit("\\", 1)[1]] if crate in path else set(),
             "funcs_referencing": lambda img, text: {(f, f + 1) for f in (A, B, C, POPOUT) if f in funcs},
             "_call_sites": lambda img, f: sites.get(f, []),
             "_stack_args": lambda img, f: args.get(f, 5)}
    saved = {n: getattr(P, n) for n in fakes}
    try:
        for n, f in fakes.items():
            setattr(P, n, f)
        return P._member_rows(img)
    finally:
        for n, f in saved.items():
            setattr(P, n, f)


def refused(why, **changes):
    funcs = build()
    for f, (old, new) in changes.items():
        f = globals()[f]
        code = "\n".join(funcs[f][1])
        assert old in code, old
        funcs[f] = funcs[f][0], code.replace(old, new).split("\n")
    try:
        got = rows(funcs)
    except P.PatchError as e:
        assert why in str(e), e
        return
    raise AssertionError(f"not refused: {got}")


def test_three_builders_and_not_the_popouts():
    assert rows(build()) == {"a": A, "b": B, "c": C}


def test_the_lists_own_crate():
    # canary: the member list moved to discord-desktop-channel-members-view
    assert rows(build(), "discord-desktop-channel-members-view/") == {"a": A, "b": B, "c": C}


def test_the_props_have_to_be_the_ones_the_runtime_writes():
    refused("member_row_b: the server member list's row builder: expected 1, found 0", B=("rbx + 0x29e", "rbx + 0x2a6"))
    refused("member_row_b: the server member list's row builder: expected 1, found 0", B=("xmmword ptr [rbx + 0x240]", "xmmword ptr [rbx + 0x248]"))
    refused("member_row_b: the server member list's row builder: expected 1, found 0", B=("mov rbx, rdx", "mov rbx, r8"))
    refused("expected 3 builders", C=("rbx + 0x270", "rbx + 0x278"))


def test_the_servers_id_has_to_be_in_the_props():
    refused("does not store the server's id", LIST=("mov qword ptr [rbp + 0x328], rcx", "nop"))
    refused("does not store the server's id", LIST=("lea rcx, [rbp + 0x320]", "lea rcx, [rbp + 0x400]"))


def test_the_builders_arguments_fit_the_hook():
    assert rows(build(), args={C: 12})["c"] == C
    for f in (A, B, C):
        for n, why in ((13, "takes 13 arguments, not up to 12"), (None, "takes an unknown number of arguments")):
            try:
                rows(build(), args={f: n})
            except P.PatchError as e:
                assert f"{f:#x} {why}" in str(e), e
            else:
                raise AssertionError(f"{f:#x} with {n} arguments was taken")


def test_each_list_draws_its_own_row():
    refused("member_row_a: the hosted list's row builder: expected 1, found 0", HOSTED=(f"call {WRAP_A:#x}", "nop"))
    refused("member_row_b: the server member list's row builder: expected 1, found 2", LIST=("lea rdx, [rbp + 0x760]", f"call {WRAP_A:#x}"))


def test_a_pattern_cannot_point_elsewhere():
    img = Image(build())
    img._member_rows = {"a": A, "b": B, "c": C}
    P.LAYOUT_CHECKS["member_row_b"](img, B)
    try:
        P.LAYOUT_CHECKS["member_row_b"](img, C)
    except P.PatchError as e:
        assert "is not that row's builder" in str(e)
    else:
        raise AssertionError("another row was taken")


def test_reads_through_registers_and_slots():
    reads = lambda *code: P._reads_through([I(0, *c.partition(" ")[::2]) for c in code], "rdx")
    assert reads("mov qword ptr [rbp - 8], rdx", "call 0x10", "mov rax, qword ptr [rbp - 8]", "mov cl, byte ptr [rax + 0x29e]") == {0x29e: {"byte"}}
    assert reads("mov rcx, rdx", "call 0x10", "mov rax, qword ptr [rcx + 8]", "mov rdx, rax", "mov rax, qword ptr [rdx + 0x10]") == {}


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
