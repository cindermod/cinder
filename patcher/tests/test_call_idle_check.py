"""DisableCallIdle's finder (phxpatch._call_idle_check): the `cmp rax, 1` right after the call idle
handler's call to the camp-in-dm accessor, on real instruction bytes (2.0.101989's around the
check, and changed ones). The real build is checked by test_build_scans.py; these are the cases a
build could bring.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_call_idle_check.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
import pytest
from capstone import Cs, CS_ARCH_X86, CS_MODE_64

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

ACCESSOR, HANDLER = 0x5000, 0x1000


def call(at, target):
    return b"\xe8" + (target - (at + 5)).to_bytes(4, "little", signed=True)


class Img:
    """Functions as byte strings at their RVAs; funcs_referencing answers from `names`."""

    def __init__(self, funcs):
        self.funcs = funcs
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)

    def func_of(self, rva):
        for b, code in self.funcs.items():
            if b <= rva < b + len(code):
                return b, b + len(code)
        raise phxpatch.PatchError(f"no function covers {rva:#x}")

    def disasm(self, b, e):
        return self.cs.disasm(self.funcs[b][: e - b], b)


def handler(check=b"\x48\x83\xf8\x01", jump=b"\x0f\x85\x08\x00\x00\x00", nop=b"\x90"):
    # call accessor; nop; cmp rax, 1; jne +8 (inside); 8 x nop; ret
    head = call(HANDLER, ACCESSOR) + nop
    return head + check + jump + b"\x90" * 8 + b"\xc3", HANDLER + len(head)


def find(funcs, handlers=(HANDLER,)):
    img = Img(funcs)
    names = {"CallIdleManager2026-10-camp-in-dm": {(ACCESSOR, 0)}, "call_idle_disconnect": {(h, 0) for h in handlers}}
    real = phxpatch.funcs_referencing
    phxpatch.funcs_referencing = lambda _img, text: names[text]
    try:
        return phxpatch._call_idle_check(img)
    finally:
        phxpatch.funcs_referencing = real


ACC = b"\x31\xc0\xc3"   # the accessor's body does not matter here


def test_the_989_check():
    code, cmp = handler()
    assert find({HANDLER: code, ACCESSOR: ACC}) == cmp
    code, cmp = handler(nop=b"")             # no nop after the call
    assert find({HANDLER: code, ACCESSOR: ACC}) == cmp
    code, cmp = handler(jump=b"\x75\x08")    # a short jne
    assert find({HANDLER: code, ACCESSOR: ACC}) == cmp


@pytest.mark.parametrize("check,jump", [
    (b"\x48\x83\xf8\x02", b"\x0f\x85\x08\x00\x00\x00"),   # another value
    (b"\x48\x83\xf9\x01", b"\x0f\x85\x08\x00\x00\x00"),   # another register (rcx)
    (b"\x48\x83\xf8\x01", b"\x0f\x84\x08\x00\x00\x00"),   # je: the answer means the opposite
])
def test_another_check_is_refused(check, jump):
    code, _ = handler(check, jump)
    with pytest.raises(phxpatch.PatchError):
        find({HANDLER: code, ACCESSOR: ACC})


def test_a_jne_out_of_the_handler_is_refused():
    code, _ = handler(jump=b"\x0f\x85\x00\x10\x00\x00")
    with pytest.raises(phxpatch.PatchError):
        find({HANDLER: code, ACCESSOR: ACC})


def test_not_exactly_one_check():
    code, _ = handler()
    with pytest.raises(phxpatch.PatchError):            # no handler calls the accessor
        find({HANDLER: b"\x90" * 8 + b"\xc3", ACCESSOR: ACC})
    other = 0x3000
    code2 = call(other, ACCESSOR) + b"\x48\x83\xf8\x01\x75\x02\x90\x90\xc3"
    with pytest.raises(phxpatch.PatchError):            # two handlers with the check
        find({HANDLER: code, other: code2, ACCESSOR: ACC}, handlers=(HANDLER, other))


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
