"""phxpatch.sym_ui_site_channel_toolbar (runtime/ui/ui_inject.cpp, the site channel_toolbar): the buttons at the right of
the channel header, by their row's id and a Location in nav/toolbar.rs. On code made up here.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_channel_toolbar.py`.
"""
import os, struct, sys
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder_symbols  # noqa: E402
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str size")
Section = namedtuple("Section", "VirtualAddress SizeOfRawData PointerToRawData")
BASE, BAR, OTHER, LOC, FILE, ID = 0x140000000, 0x10000, 0x20000, 0x100, 0x200, 0x80
PATH = P._DESKTOP_SRC + "discord-desktop-workspace/src\\nav\\toolbar.rs"


class Image:
    base = BASE
    secs = {".rdata": Section(0, 0x1000, 0)}

    def __init__(self, refs=(BAR,), path=PATH, says=None, lea=True):
        self.ref, self.lea = refs, lea
        self.data = bytearray(0x1000)
        self.data[FILE:FILE + len(path)] = path.encode()
        struct.pack_into("<2Q2I", self.data, LOC, BASE + FILE, says or len(path), 10, 5)

    def strings(self, text):
        return [ID] if text == "tb-toolbar" else []

    def refs(self, rva):
        return list(self.ref) if rva == ID else []

    def rva_to_off(self, rva):
        return rva

    def func_of(self, rva):
        beg = rva & ~0xffff
        return beg, beg + 3

    def disasm(self, beg, end):
        lea = f"r8, [rip - {beg + 2 - LOC:#x}]" if self.lea else "r8, [rbp + 0x10]"
        return [I(beg, "push", "rbp", 1), I(beg + 1, "lea", lea, 1), I(beg + 2, "ret", "", 1)]


def find(**kw):
    try:
        return P.sym_ui_site_channel_toolbar(Image(**kw))
    except P.PatchError as e:
        return str(e)


def test_found():
    assert find() == BAR


def test_anything_else_is_refused():
    assert find(refs=()).startswith("ui_site_channel_toolbar: 0 ")
    assert find(refs=(BAR, OTHER)).startswith("ui_site_channel_toolbar: 2 ")
    assert find(path=PATH.replace("toolbar", "sidebar")).startswith("ui_site_channel_toolbar: 0 ")
    assert find(says=len(PATH) - 1).startswith("ui_site_channel_toolbar: 0 ")
    assert find(lea=False).startswith("ui_site_channel_toolbar: 0 ")


def test_listed():
    assert ("ui_site_channel_toolbar", "w", "") in [x for _, g in cinder_symbols.GROUPS for x in g]
    assert ("ui_site_channel_toolbar", P.sym_ui_site_channel_toolbar, "discord.exe") in P.SYMBOLS


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
