"""phxpatch's settings_body, chat_column and their background setters: what a theme's own page background hooks on Windows
(ui/theme_pages.cpp). Made-up code, with the near misses that must not get into a map. The Linux finders
(scanner/src/finders/pages.rs) have the same tests."""
import os
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
SETTINGS, CHAT, NODE, DIV, WRITE, HSLA, COPY, OTHER, FRIENDS = (0x1000 * k for k in range(1, 10))
COLOURS = ["ansi-black", "app-frame-border", "background-base-low", "background-base-lower", "background-base-lowest", "text-default"]
WRITES = ["mov rax, qword ptr [rax + 0x448]", "mov qword ptr [rax + 0x150], 0", "movups xmm0, xmmword ptr [rsi]",
          "movups xmmword ptr [rax + 0x158], xmm0", "xorps xmm0, xmm0", "movups xmmword ptr [rax + 0x168], xmm0",
          "movups xmmword ptr [rax + 0x178], xmm0", "movups xmmword ptr [rax + 0x188], xmm0", "ret"]
CODE = {
    SETTINGS: ["mov edx, dword ptr [rcx + 8]", "mov byte ptr [rbp + 0x387], 1", "mov rcx, rax", f"call {NODE:#x}",
               "mov edx, dword ptr [rcx + 0x14]", f"call {OTHER:#x}", "ret"],
    CHAT: ["mov r8d, dword ptr [rax + 0x10]", "lea rcx, [rbp + 0x520]", f"call {DIV:#x}", "mov r8d, dword ptr [rax + 4]", f"call {OTHER:#x}",
           "mov r8d, dword ptr [rax + 0xc]", f"call {DIV:#x}", "ret"],
    FRIENDS: ["mov r8d, dword ptr [rax + 0xc]", f"call {OTHER:#x}", "mov r8d, dword ptr [rax + 0xc]", f"call {DIV:#x}", "ret"],
    NODE: ["mov rsi, rcx", f"call {HSLA:#x}", "mov rcx, rsi", f"call {WRITE:#x}", "ret"],
    DIV: ["mov edi, r8d", "mov r8d, 0x88", f"call {COPY:#x}", "mov edx, edi", f"call {HSLA:#x}", f"call {WRITE:#x}", "ret"],
    WRITE: WRITES, HSLA: ["ret"], COPY: ["ret"], OTHER: ["ret"],
}


class Image:
    def __init__(self, **changed):
        code = {**CODE, **{globals()[k]: v for k, v in changed.items()}}
        self.code = {at: [I(at + 4 * k, *line.partition(" ")[::2]) for k, line in enumerate(lines)] for at, lines in code.items()}
        self._theme_colours = COLOURS

    def func_of(self, rva):
        for f, ins in self.code.items():
            if f <= rva < f + 4 * len(ins):
                return f, f + 4 * len(ins)
        raise P.PatchError("no function")

    def disasm(self, beg, end):
        return [x for ins in self.code.values() for x in ins if beg <= x.address < end]


@pytest.fixture(autouse=True)
def named(monkeypatch):
    """The functions that name the settings' two parts, and those of ui\\chat_column.rs; a test can change them."""
    who = {"us-sidebar-native": {SETTINGS, OTHER}, "dom-user-settings": {SETTINGS}, "chat_column.rs": {CHAT, OTHER},
           "friends-page": {FRIENDS, OTHER}}
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: {img.func_of(f) for f in who[text]})
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: who[path.rpartition("\\")[2]])
    return who


def find(name, img):
    return dict((n, f) for n, f, *_ in P.SYMBOLS)[name](img)


def swap(f, old, *new):
    k = CODE[f].index(old)
    return [*CODE[f][:k], *new, *CODE[f][k + 1:]]


def test_both_pages_and_what_sets_their_background():
    img = Image()
    assert [find(n, img) for n in ("settings_body", "settings_body_background", "chat_column", "chat_column_background", "friends_page")] == [SETTINGS, NODE, CHAT, DIV, FRIENDS]


BORDER = [line.replace("0x15", "0x19").replace("0x16", "0x1a") for line in WRITES]      # the same code for another place


@pytest.mark.parametrize("write", [
    BORDER,
    WRITES[:7] + ["ret"],                                                                               # a shorter field
    swap(WRITE, "xorps xmm0, xmm0", "movaps xmm0, xmm1"),                                               # what a gradient has there
    swap(WRITE, "movups xmmword ptr [rax + 0x168], xmm0", "movups xmmword ptr [rcx + 0x168], xmm0"),    # another object
])
def test_a_setter_of_something_else(write):
    for name in ("settings_body", "settings_body_background", "chat_column", "chat_column_background"):
        with pytest.raises(P.PatchError) as e:
            find(name, Image(WRITE=write))
        assert not isinstance(e.value, P.Absent)


@pytest.mark.parametrize("code", [
    swap(SETTINGS, "mov edx, dword ptr [rcx + 8]", "mov edx, dword ptr [rcx + 0xc]"),         # another colour
    swap(SETTINGS, "mov edx, dword ptr [rcx + 8]", "mov edx, dword ptr [rsp + 8]"),         # a local
    swap(SETTINGS, "mov rcx, rax", "mov edx, eax"),                                         # the call gets something else
    swap(SETTINGS, "mov rcx, rax", "jne 0x1010"),
    [*CODE[SETTINGS][:4], "mov edx, dword ptr [rcx + 8]", f"call {OTHER:#x}", "ret"],       # two functions get it
])
def test_settings_that_draw_another_way(code):
    with pytest.raises(P.PatchError):
        find("settings_body", Image(SETTINGS=code))


def test_two_functions_or_none_name_the_settings(named):
    named["dom-user-settings"] = {SETTINGS, OTHER}
    with pytest.raises(P.PatchError, match="found 2"):
        find("settings_body", Image())
    named["dom-user-settings"] = {CHAT}
    with pytest.raises(P.PatchError, match="found 0"):
        find("settings_body", Image())


@pytest.mark.parametrize("code", [
    swap(CHAT, "mov r8d, dword ptr [rax + 0x10]", "mov r8d, dword ptr [rax + 0x14]"),        # only one of its two areas
    swap(CHAT, "mov r8d, dword ptr [rax + 4]", "xor r8d, r8d"),                                 # no frame's border
    [*CODE[CHAT][:6], f"call {NODE:#x}", "ret"],                                            # two setters
])
def test_another_part_of_the_chat_column(code):
    with pytest.raises(P.PatchError, match="found 0"):
        find("chat_column", Image(CHAT=code))


def test_two_chat_columns(named):
    with pytest.raises(P.PatchError, match="found 2"):
        find("chat_column", Image(OTHER=CODE[CHAT]))


@pytest.mark.parametrize("code", [
    CODE[FRIENDS][:2] + ["ret"],                                                                # only what is under the mouse
    swap(CHAT, "mov r8d, dword ptr [rax + 0xc]", "mov r8d, dword ptr [rax + 8]")[5:],          # another colour
])
def test_a_friends_page_without_a_background(code):
    with pytest.raises(P.PatchError, match="friends_page: expected 1, found 0"):
        find("friends_page", Image(FRIENDS=code))


def test_two_friends_pages():
    with pytest.raises(P.PatchError, match="found 2"):
        find("friends_page", Image(OTHER=CODE[FRIENDS]))


def test_a_div_changed_in_its_place_is_another_function():
    img = Image(DIV=["mov rsi, rcx", f"call {HSLA:#x}", f"call {WRITE:#x}", "ret"])
    assert find("chat_column", img) == CHAT
    with pytest.raises(P.Absent):
        find("chat_column_background", img)
