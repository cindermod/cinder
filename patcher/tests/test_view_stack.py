"""gpui Window's stack of views being drawn (phxpatch._window_view_stack, for moving pictures behind a page), on code made up here."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols as C  # noqa: E402
import phxpatch as P  # noqa: E402


def d(n):
    return struct.pack("<i", n).hex()


def getter(at=0x2e38, length=None, window="91", lo="44d1f8", hi="54d1fc", end="4883c428c3"):
    """Window::current_view: mov rdx, [rcx + at + 8]; test rdx, rdx; je; mov rcx, [rcx + at]; mov eax, [rcx + rdx*8 - 8];
    mov edx, [rcx + rdx*8 - 4]; add rsp, 0x28; ret"""
    return "4883ec28" + "488b" + window + d(at + 8 if length is None else length) + "4885d2" + "7414" + "488b89" + d(at) + \
        "8b" + lo + "8b" + hi + end


def inlined(at=0x2e38):
    """mov rax, [rcx + at + 8]; test rax, rax; je; mov r8, [rcx + at]; mov edx, [r8 + rax*8 - 8]; mov r8d, [r8 + rax*8 - 4]; jmp"""
    return "488b81" + d(at + 8) + "4885c0" + "7418" + "4c8b81" + d(at) + "418b54c0f8" + "458b44c0fc" + "e900000000"


class FakeImage:
    text_rva = 0x1000

    def __init__(self, *codes):
        self.data = self._text_bytes = b"\xcc" * 32 + b"".join(bytes.fromhex(c) + b"\xcc" * 32 for c in codes)

    def rva_to_off(self, rva):
        return rva - self.text_rva


@pytest.mark.parametrize("at", [0x2e38, 0x41d0])
def test_found(at):
    assert P._window_view_stack(FakeImage(inlined(at), getter(at), inlined(at))) == at


@pytest.mark.parametrize("codes, why", [
    ([], "found 0"),
    ([getter(), inlined(0x2e50)], "found 2"),                 # another stack of ids: no guess
    ([inlined(), inlined()], "no function returns the last"),
    ([inlined(), getter(end="c20800")], None),                # ret 8 is a return too
    ([getter(length=0x2e48)], "found 0"),                     # the count isn't right behind the pointer
    ([getter(window="92")], "found 0"),                       # the count comes from another struct ([rdx + ..])
    ([getter(at=0x198)], "found 0"),                          # not in something as big as a window
    ([getter(hi="54d1f8")], "found 0"),                       # the same half twice
    ([getter(lo="54d1f8", hi="44d1fc")], "no function returns the last"),   # the halves the other way round
    ([getter(end="e900000000")], "no function returns the last"),           # hands it on, doesn't return it
])
def test_only_what_is_certain(codes, why):
    if why is None:
        assert P._window_view_stack(FakeImage(*codes)) == 0x2e38
        return
    with pytest.raises(P.PatchError, match=why):
        P._window_view_stack(FakeImage(*codes))


def test_looked_for_on_windows_and_linux():
    assert P.DERIVED_FIELDS["window_view_stack"] is P._window_view_stack and "window_view_stack" in C.LINUX_RUST_ONLY_FIELDS
