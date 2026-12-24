"""phxpatch.sym_settings_page_title: a title function whose Developer Options isn't the page Cinder
borrows is refused, so symbols() doesn't take it from the anchor rules instead.

On code made up here. Run with `python -m pytest patcher/tests` or
`python patcher/tests/test_settings_title.py`.
"""
import os, struct, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str target")
TITLE, TABLE, CASES, DEV, OTHER = 0x1000, 0x2000, 0x3000, 0x5000, 0x5100


class Image:
    is_elf = False

    def __init__(self, dev_page):
        self.dev_page, self.data = dev_page, bytearray(0x6000)
        for page in range(31):
            struct.pack_into("<i", self.data, TABLE + 4 * page, CASES + 0x60 * page - TABLE)

    def rva_to_off(self, rva):
        return rva

    def strings(self, text):
        return [DEV]

    def func_of(self, rva):
        return TITLE, TITLE + 0x100

    def disasm(self, beg, end):
        if beg == TITLE:
            return [I(beg, "lea", "rcx, [rip]", TABLE), I(beg + 7, "movsxd", "rax, dword ptr [rcx + rax*4]", None)]
        return [I(beg, "lea", "rdx, [rip]", DEV if beg == CASES + 0x60 * self.dev_page else OTHER), I(beg + 7, "ret", "", None)]


def in_the_map(dev_page):
    """The title function symbols() puts in the map, with anchor rules that would find it."""
    put = {"SYMBOLS": [("settings_page_title", P.sym_settings_page_title, "discord.exe")], "LAYOUT_CHECKS": {},
           "file_key": lambda img: "discord.exe", "_anchor": lambda img, name: (TITLE, None),
           "_settings_title_fn": lambda img: TITLE, "_settings": lambda img: {"calls": {TITLE}},
           "rip_target": lambda x: x.target}
    saved = {k: getattr(P, k) for k in put}
    try:
        for k, v in put.items():
            setattr(P, k, v)
        out, errors = P.symbols(Image(dev_page))
    finally:
        for k, v in saved.items():
            setattr(P, k, v)
    return {n: s["rva"] for n, s in out.items()}, [e for _, e in errors]


def test_the_borrowed_page():
    assert in_the_map(P.SETTINGS_BORROWED_PAGE) == ({"settings_page_title": TITLE}, [])


def test_another_page_is_refused():
    found, errors = in_the_map(P.SETTINGS_BORROWED_PAGE - 1)
    assert not found and "Developer Options is page" in errors[0], (found, errors)


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
