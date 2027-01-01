"""The field voice_sound_bytes (how voice_sound_play gets a sound's bytes), on code made up here. No Discord files."""
import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_canary_102219 import Img, P  # noqa: E402

PLAY, LOOP, ACTOR, ENGINE, DEREF = 0x1000, 0x2000, 0x3000, 0x8000, 0x9000


def arg(n):
    """Stack argument n of a function that starts as START does."""
    return f"[rbp + {8 * n + 0x28:#x}]"


START = [("push", "rbp"), ("push", "r14"), ("push", "rdi"), ("sub", "rsp, 0x80"), ("lea", "rbp, [rsp + 0x70]"), ("mov", "r14, r9"), ("mov", "rdi, rdx")]
TO_ENGINE = [("mov", "qword ptr [rsp + 0x20], r10"), ("lea", "rcx, [rbp + 8]"), ("mov", "rdx, rdi"), ("mov", "r9, r14"), ("call", hex(ENGINE)), ("nop", "")]
COW = [*START, ("mov", f"rcx, qword ptr {arg(8)}"), ("mov", f"eax, dword ptr {arg(12)}"), ("call", hex(DEREF)), ("nop", ""),
       ("movss", f"xmm0, dword ptr {arg(9)}"), ("mov", f"r10, qword ptr {arg(5)}"), ("movss", "dword ptr [rsp + 0x38], xmm0"),
       ("mov", "qword ptr [rsp + 0x30], rdx"), ("mov", "qword ptr [rsp + 0x28], rax"), *TO_ENGINE,
       ("mov", f"rcx, qword ptr {arg(8)}"), ("cmp", "qword ptr [rcx], -1"), ("ret", "")]
PAIR = [*START, ("mov", f"r10, qword ptr {arg(5)}"), ("mov", f"rcx, qword ptr {arg(8)}"), ("mov", f"rdx, qword ptr {arg(9)}"),
        ("movss", f"xmm0, dword ptr {arg(10)}"), ("mov", f"r8d, dword ptr {arg(13)}"), ("movss", "dword ptr [rsp + 0x38], xmm0"),
        ("mov", "qword ptr [rsp + 0x30], rdx"), ("mov", "qword ptr [rsp + 0x28], rcx"), *TO_ENGINE, ("ret", "")]
RING = [*START, ("mov", f"rcx, qword ptr {arg(6)}"), ("mov", "rax, qword ptr [rcx]"), ("cmp", "rax, -2"), ("je", hex(LOOP)),
        ("movups", "xmm0, xmmword ptr [rcx + 8]"), ("ret", "")]
CALLER = [("mov", "r9d, 0"), ("cmovne", "r9, rsi"), ("call", hex(PLAY)), ("ret", "")]


def form(monkeypatch, play, ring=RING, caller=CALLER):
    img = Img({PLAY: play, LOOP: ring, ACTOR: caller})
    monkeypatch.setattr(P, "_voice_sounds", lambda img: {"play": PLAY, "loop": LOOP})
    monkeypatch.setattr(P, "_call_sites", lambda img, f: img.sites(f))
    return P._voice_sound_bytes(img)


def swap(ops, old, new):
    """ops with the one operand string `old` (or the ones of it) replaced."""
    assert any(o == old for _, o in ops)
    return [(m, new if o == old else o) for m, o in ops]


def test_the_two_forms(monkeypatch):
    assert form(monkeypatch, COW) == 1
    assert form(monkeypatch, PAIR) == 2


@pytest.mark.parametrize("play, why", [
    (swap(PAIR, "qword ptr [rsp + 0x30], rdx", "qword ptr [rsp + 0x30], r8"), "another way"),            # the length is another argument
    (swap(swap(PAIR, "qword ptr [rsp + 0x28], rcx", "qword ptr [rsp + 0x28], r11"), f"r10, qword ptr {arg(5)}", f"r11, qword ptr {arg(5)}"), "name"),
    (swap(PAIR, "dword ptr [rsp + 0x38], xmm0", "dword ptr [rsp + 0x38], xmm1"), "another way"),         # the volume too
    (swap(PAIR, "r9, r14", "r9, rcx"), "name"),
    (swap(PAIR, f"rdx, qword ptr {arg(9)}", "rdx, qword ptr [rcx + 8]"), "another way"),                 # a length from behind the pointer
    (swap(COW, "qword ptr [rcx], -1", "qword ptr [rcx], 0"), "isn't a Cow"),
    (swap(COW, "qword ptr [rsp + 0x28], rax", "qword ptr [rsp + 0x28], rdi"), "another way"),
    ([x for x in COW if x != ("call", hex(DEREF))], "another way"),                                      # nothing made the two
    ([x for x in PAIR if "rsp + 0x38" not in x[1]], "no call"),
    ([*PAIR[:9], ("je", hex(PLAY)), *PAIR[9:]], "no call"),                                              # not one line
])
def test_a_play_that_is_not_sure(monkeypatch, play, why):
    with pytest.raises(P.PatchError, match="voice_sound_bytes: .*" + re.escape(why)):
        form(monkeypatch, play)


def test_the_name_has_to_be_optional(monkeypatch):
    with pytest.raises(P.PatchError, match="may be null"):
        form(monkeypatch, PAIR, caller=[("mov", "r9, rsi"), ("call", hex(PLAY)), ("ret", "")])


@pytest.mark.parametrize("ring", [
    swap(RING, "rax, -2", "rax, -1"), swap(RING, f"rcx, qword ptr {arg(6)}", f"rcx, qword ptr {arg(7)}"),
    swap(RING, "xmm0, xmmword ptr [rcx + 8]", "xmm0, xmmword ptr [rcx + 0x10]"),
])
def test_a_ring_that_is_not_sure(monkeypatch, ring):
    with pytest.raises(P.PatchError, match="loop"):
        form(monkeypatch, PAIR, ring)


def test_without_the_functions_there_is_no_field(monkeypatch):
    def none(img):
        raise P.PatchError("voice_sounds: none")
    monkeypatch.setattr(P, "_voice_sounds", none)
    with pytest.raises(P.FieldDefault):
        P._voice_sound_bytes(None)
