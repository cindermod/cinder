"""What had to learn canary 2.0.102335's shapes, on code made up here. No Discord files."""
import os
import sys

import capstone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import fields  # noqa: E402
import map_notes  # noqa: E402
import native_fields  # noqa: E402
import phxpatch as P  # noqa: E402

FUNC = 0x1000


class Img:
    def __init__(self, code):
        self.data = code

    def func_of(self, rva):
        return FUNC, FUNC + len(self.data)

    def rva_to_off(self, rva):
        return rva - FUNC


def read(name, *code):
    """The field, by every window for it, from the instructions in `code` (hex)."""
    img = Img(bytes.fromhex("".join(code)))
    out = []
    for spec in [native_fields.FIELDS[name], *fields.ALT_WINDOWS[name]]:
        try:
            out.append(fields.find(img, P, FUNC, spec))
        except P.PatchError:
            out.append(None)
    return out


# mov rdi, r8; mov rsi, rcx; add rdx, 0x10; mov eax, [rdx + 0x10]; mov rcx, [rdx + 8]; mov [rbp - 8], r9
COUNTER = ("4c89c7", "4889ce", "4883c210", "8b4210", "488b4a08", "4c894df8")
# call; nop; mov rax, [rsi + 0x478]; inc qword ptr [rax]; je; mov cl, 1; mov [rbp + 0x10], cl; mov [rbp + 0x11], cl
PLUS = ("e800000000", "90", "488b8678040000", "48ff00", "7400", "b101", "884d10", "884d11")


def test_the_character_counters_rest():
    assert read("char_counter_remaining", *COUNTER) == [None, None, None, 8]
    assert read("char_counter_remaining", *COUNTER, *COUNTER)[-1] is None            # two places fit
    assert read("char_counter_remaining", *COUNTER[:3], *COUNTER[4:])[-1] is None


def test_the_plus_buttons_bounds():
    assert read("composer_plus_bounds", *PLUS) == [None, None, 0x478]
    assert read("composer_plus_bounds", *PLUS, *PLUS)[-1] is None
    assert read("composer_plus_bounds", *PLUS[:3], *PLUS[4:])[-1] is None


CHAIN = ["menu_emoji_build", "menu_chain_item_new", "menu_chain_icon", "menu_chain_push", "menu_chain_set_click"]


def told(found, gone):
    m = {"discord": {"platform": "win", "arch": "x64"}, "symbols": dict.fromkeys(found, {}), "fields": {}, "missing": gone}
    m = map_notes.explain(m)
    return m["missing"], m.get("not_in_this_build", {})


def test_the_emoji_menus_older_kind():
    missing, why = told(["menu_emoji_open", "menu_emoji_click"], CHAIN)
    assert missing == [] and sorted(why) == sorted(CHAIN)
    assert set(why.values()) == {"Cinder uses menu_emoji_open and menu_emoji_click instead"}
    assert told(["menu_emoji_open"], CHAIN) == (sorted(CHAIN), {})                   # half of the newer kind is no menu


def test_the_emoji_search():
    assert told(["emoji_search_scoped"], ["emoji_search"])[0] == []
    assert told(["emoji_search"], ["emoji_search_scoped"])[0] == []
    assert told([], ["emoji_search", "emoji_search_scoped"])[0] == ["emoji_search", "emoji_search_scoped"]


def test_this_files_code_is_what_it_says():
    cs = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
    assert [x.mnemonic for x in cs.disasm(bytes.fromhex("".join(COUNTER)), 0)] == ["mov", "mov", "add", "mov", "mov", "mov"]
    assert [x.mnemonic for x in cs.disasm(bytes.fromhex("".join(PLUS)), 0)] == ["call", "nop", "mov", "inc", "je", "mov", "mov", "mov"]
