"""RevealAllSpoilers' finder (phxpatch._spoiler_is_open): what a build could change. The patterns
themselves are checked on the real build by test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_spoiler_is_open.py`.
"""
import os, sys, types
import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

LOOKUP, ASK, TEXT, OTHER = 0x1000, 0x2000, 0x3000, 0x4000


RUN = ["mov qword ptr [rax], rdx", "mov word ptr [rax + 8], r8w", "mov rdx, rax"]

GOOD = [types.SimpleNamespace(mnemonic=x.split(" ", 1)[0], op_str=x.split(" ", 1)[1]) for x in RUN]


def find(monkeypatch, lookups=(LOOKUP,), asks=(ASK,), callers={LOOKUP: {ASK, OTHER}, ASK: {TEXT, OTHER}}, text=(TEXT,), sites=5, jumps=(), run=RUN, compares=()):
    monkeypatch.setattr(phxpatch, "find_pattern", lambda img, pat: list(lookups if pat.startswith("56 57") else asks))
    monkeypatch.setattr(phxpatch, "_callers", lambda img, f: callers.get(f, set()))
    monkeypatch.setattr(phxpatch, "func_refs", lambda img, f: {"L:x/discord-desktop-chat-timeline-view/src\\text.rs"} if f in text else {"S:other"})
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, f: list(range(sites)))
    monkeypatch.setattr(phxpatch, "_compares_sets", lambda img, site: site in compares)
    monkeypatch.setattr(phxpatch, "_jmp_sites", lambda img, f: list(jumps))
    ins = [types.SimpleNamespace(mnemonic=x.split(" ", 1)[0], op_str=x.split(" ", 1)[1]) for x in run]
    monkeypatch.setattr(phxpatch, "_last_run", lambda img, site: ins if site == 4 else GOOD)
    return phxpatch._spoiler_is_open(None)


def test_the_lookup_is_found(monkeypatch):
    assert find(monkeypatch) == LOOKUP
    assert find(monkeypatch, run=["mov qword ptr [rdx], rdi", "mov word ptr [rdx + 8], si"]) == LOOKUP
    assert find(monkeypatch, sites=7, compares=(5, 6)) == LOOKUP          # canary 2.0.102307


# a == b as canary 2.0.102307 has it
EQUAL = ["push rsi", "mov rbx, qword ptr [rcx + 0x18]", "cmp rbx, qword ptr [rdx + 0x18]", "jne 0x90", "mov rsi, rdx", "mov rcx, rdi",
         "call 0x7000", "test rax, rax", "sete bl", "je 0x92", "mov rcx, rsi", "mov rdx, rax", "call 0x1000", "test al, al", "ret"]


@pytest.mark.parametrize("old, new, equal", [
    ("ret", "ret", True),
    ("cmp rbx, qword ptr [rdx + 0x18]", "cmp rbx, qword ptr [rdx + 0x20]", False),      # something else is compared first
    ("mov rcx, rsi", "mov rcx, rdi", False),                                            # it asks another set
    ("mov rdx, rax", "mov rdx, rbx", False),                                            # with another key
    ("test rax, rax", "test rbx, rbx", False),
])
def test_a_comparison_of_two_sets(old, new, equal):
    ins = [types.SimpleNamespace(mnemonic=x.partition(" ")[0], op_str=x.partition(" ")[2]) for x in (new if x == old else x for x in EQUAL)]
    img = types.SimpleNamespace(func_of=lambda rva: (0, 0x5f), disasm=lambda b, e: ins)
    assert phxpatch._compares_sets(img, 0x40) is equal


@pytest.mark.parametrize("change", [
    dict(lookups=()), dict(lookups=(LOOKUP, OTHER)),          # not there, or two of them
    dict(asks=()), dict(asks=(ASK, OTHER)),
    dict(callers={LOOKUP: {OTHER}, ASK: {TEXT}}),             # the text asks something else
    dict(callers={LOOKUP: {ASK}, ASK: {OTHER}}),              # something else than the text asks
    dict(text=()),
    dict(sites=4), dict(sites=6), dict(jumps=(1,)), dict(sites=5, compares=(2,)),           # someone else uses the lookup too
    dict(run=RUN[1:]), dict(run=RUN[:2]),                     # another key, or not the one passed
    dict(run=["mov qword ptr [rax], rdx", "mov dword ptr [rax + 8], r8d", "mov rdx, rax"]),
])
def test_another_build_is_refused(monkeypatch, change):
    with pytest.raises(phxpatch.PatchError):
        find(monkeypatch, **change)


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
