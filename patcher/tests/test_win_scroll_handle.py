"""phxpatch._win_scroll_handle and scroll_handle_new on Windows (runtime/ui/native_page.cpp draws its scrollbars
with them), on code made up here. No Discord files."""
import os
import re
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str address")


def lines(text, at):
    parts = [x.strip().partition(" ") for x in text.strip().splitlines()]
    return [I(mnemonic, ops, at + 4 * k) for k, (mnemonic, _, ops) in enumerate(parts)]


def scan(monkeypatch, funcs):
    """The finders read these functions, whatever bytes they look for first."""
    code = {f: lines(text, f) for f, text in funcs.items()}
    monkeypatch.setattr(P, "_lx_scan", lambda img, pattern, **limits: list(code))
    monkeypatch.setattr(P, "_lx_body", lambda img, f, limit=None: code[f])


PREPAINT = """push r13
mov rsi, rcx
mov r13, qword ptr [rcx + 0x458]
test r13, r13
mov rax, qword ptr [r13 + 0x10]
movups xmmword ptr [r13 + 0x50], xmm0
mov byte ptr [r13 + 0x6a], 0"""


@pytest.mark.parametrize("code, field", [
    (PREPAINT, 0x458),
    (PREPAINT.replace("[rcx + 0x458]", "[rsi + 0x460]"), 0x460),   # through the register rcx was moved to
    (PREPAINT.replace("test r13", "test rcx"), 0x458),
])
def test_field(monkeypatch, code, field):
    scan(monkeypatch, {0x1000: code})
    assert P.DERIVED_FIELDS["ui_scroll_handle"](None) == field


@pytest.mark.parametrize("code", [
    PREPAINT.replace("[rcx +", "[rdx +"),                             # not the Interactivity
    PREPAINT.replace("mov rsi, rcx", "mov rcx, rdx"),                 # rcx is something else by then
    PREPAINT.replace("mov rsi, rcx", "mov rcx, qword ptr [rcx]"),     # what rcx points to
    PREPAINT.replace("0x458", "0x58"),                                # too low for this field
    PREPAINT.replace("[r13 + 0x50]", "[r12 + 0x50]"),                 # the bounds of something else
    PREPAINT.replace("mov rax, qword", "mov r13, qword"),             # another state by then
])
def test_not_the_field(monkeypatch, code):
    scan(monkeypatch, {0x1000: code})
    with pytest.raises(P.PatchError, match="ui_scroll_handle.*found 0"):
        P._win_scroll_handle(None)


def test_two_fields_are_none(monkeypatch):
    scan(monkeypatch, {0x1000: PREPAINT, 0x2000: PREPAINT.replace("0x458", "0x460")})
    with pytest.raises(P.PatchError, match="found 2"):
        P._win_scroll_handle(None)


NEW = """mov dword ptr [rax + 0x20], 0xffffffff
mov byte ptr [rax + 0x28], 2
mov byte ptr [rsi + 0x38], 2
mov qword ptr [rsi + 0x40], rdi
mov qword ptr [rsi + 0x48], rax
movups xmmword ptr [rsi + 0x50], xmm6
mov rax, rsi"""


def new(img=None):
    return next(fn for name, fn, _ in P.SYMBOLS if name == "scroll_handle_new")(img)


def test_new(monkeypatch):
    other = NEW.replace("[rsi + 0x48], rax", "[rsi + 0x40], rax")   # has the bytes, but another state
    scan(monkeypatch, {0x1000: other, 0x2000: NEW})
    assert new() == 0x2000
    scan(monkeypatch, {0x1000: other})
    with pytest.raises(P.PatchError, match="scroll_handle_new"):
        new()
    scan(monkeypatch, {0x1000: NEW, 0x2000: NEW})
    with pytest.raises(P.PatchError, match="scroll_handle_new"):
        new()


def test_the_bytes_looked_for(monkeypatch):
    seen = []
    monkeypatch.setattr(P, "_lx_scan", lambda img, pattern, **limits: seen.append(pattern) or [])
    for find in (new, P._win_scroll_handle):
        with pytest.raises(P.PatchError):
            find(None)
    assert re.search(seen[0], bytes.fromhex("c74020ffffffffc6402802"), re.S)
    for text in ("41c6456a00", "41c644246a00", "c6476a00"):
        assert re.search(seen[1], bytes.fromhex(text), re.S), text


def test_a_build_may_lack_them():
    assert "scroll_handle_new" in P.OPTIONAL_SYMBOLS
    assert "scroll_handle_new" not in cinder_symbols.required("w")
