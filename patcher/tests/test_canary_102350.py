"""phxpatch on what canary 2.0.102350 changed: the formatted text painter draws each line with a helper around the runs
paint and no longer reads the span's text, on Linux and on Windows.

On code made up here. Run with `python -m pytest patcher/tests/test_canary_102350.py`.
"""
import os
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402
from test_canary_102307 import Image  # noqa: E402

RUNS = 0x9000
HELPER = ["mov eax, dword ptr [rdx + 0x18]", "call 0x9000", "ret"]
READS = ["mov edi, dword ptr [r14 + 0x60]", "mov r8d, dword ptr [r14 + 8]",
         "mov r9d, dword ptr [r14 + 0x68]", "mov rdx, qword ptr [r14 + 0x20]"]
PAINTER = READS + ["call 0x1000"] * 3
COPIED = ["mov r9, rdi", "mov ebx, dword ptr [rdi + 0x60]", "mov ecx, dword ptr [r9 + 8]", "mov edx, dword ptr [r9 + 0x68]",
          "mov rsi, qword ptr [r9 + 0x20]"] + ["call 0x1000"] * 3      # as on Linux
ONCE = READS + ["call 0x1000"]


def sites(img, target):
    return [f + k for f, body in img.code.items() for k, x in enumerate(body) if x == f"call {target:#x}"]


def windows(img, monkeypatch):
    monkeypatch.setattr(P, "sym_shaped_line_paint_runs", lambda img: RUNS)
    return P.sym_rich_text_glyph_runs(img)


def linux(img, monkeypatch):
    # the runs paint is itself found as a small caller of paint_line
    img.code[RUNS] = ["mov rdi, r9", "call 0xa000"]
    monkeypatch.setattr(P, "_lx_paint_line", lambda img: 0xa000)
    return P._lx_rich_text_glyph_runs(img)


@pytest.fixture(params=[windows, linux])
def find(request, monkeypatch):
    monkeypatch.setattr(P, "_call_sites", sites)
    return lambda *functions: request.param(Image(*functions), monkeypatch)


@pytest.mark.parametrize("painter", [PAINTER, COPIED])
def test_the_painter_over_the_helper_is_found(find, painter):
    assert find(HELPER, ONCE, painter) == 0x3000


@pytest.mark.parametrize("other", [
    ONCE,                                                                     # draws one line only
    [x.replace("[r14 + 0x20]", "[rsi + 0x20]") for x in PAINTER],             # the layout is of something else
    [x for x in PAINTER if "0x68" not in x],                                  # has one index only
    [x for x in PAINTER if "0x60" not in x],
    [x for x in PAINTER if "+ 8]" not in x],                                  # no kind
    [x.replace("r14", "rsp") for x in PAINTER],                               # its own variables
])
def test_other_callers_of_the_helper_are_not(find, other):
    with pytest.raises(P.PatchError):
        find(HELPER, other)


def test_two_are_refused(find):
    with pytest.raises(P.PatchError):
        find(HELPER, PAINTER, PAINTER)


def test_a_painter_that_reads_the_text_goes_first(find):
    old = ["add rcx, 0x28", "add rdi, 0x28", "call 0x9000"]
    assert find(HELPER, PAINTER, old) == 0x3000
