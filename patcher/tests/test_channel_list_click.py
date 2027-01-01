"""VoiceChatDoubleClick's finder (phxpatch._channel_list_click) on a small made-up program shaped as
2.0.101989's, and what a build could change. The real build is checked by test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_channel_list_click.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys, types
import pytest
from capstone import Cs, CS_ARCH_X86, CS_MODE_64

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

BASE, TEXT, RDATA = 0x140000000, 0x1000, 0x8000
NAV = "L:x/discord-desktop-workspace/src\\nav\\nav_core.rs"
CAPTURE = bytes.fromhex("49897820")                                    # mov [r8 + 0x20], rdi
REORDER = bytes.fromhex("4889d04989ca4c89c14c89ca4d89d04989c1")        # (self, event, window, app) -> (window, app, self, event)
EVENT = "48 89 d0 48 8b 49 08 ba 01 00 00 00 80 79 2e 02 74 04 48 8b 51 08 48 89 c1 e9"


class Img:
    """funcs: name -> a list of code bytes, ("call"/"jmp", name) and ("lea", vtable name).
    vtables: name -> (size, call_once, call, the slot after it), functions by name (None: 0)."""
    def __init__(self, funcs, vtables):
        self.cs, self.base, self.text_rva, self.at = Cs(CS_ARCH_X86, CS_MODE_64), BASE, TEXT, {}
        self.cs.detail = False
        size = {"call": 5, "jmp": 5, "lea": 7}
        rva = TEXT
        for name, parts in funcs.items():
            n = sum(len(p) if isinstance(p, bytes) else size[p[0]] for p in parts) + 1
            self.at[name] = (rva, rva + n)
            rva += n + 7
        tables = {name: RDATA + 0x40 * i for i, name in enumerate(vtables)}
        self.data, self.sites = bytearray(0x9000), {}
        for name, parts in funcs.items():
            at = self.at[name][0]
            for p in parts:
                if isinstance(p, bytes):
                    raw = p
                elif p[0] == "lea":
                    raw = b"\x48\x8d\x05" + (tables[p[1]] - at - 7).to_bytes(4, "little", signed=True)
                else:
                    t = self.at[p[1]][0]
                    raw = (b"\xe8" if p[0] == "call" else b"\xe9") + (t - at - 5).to_bytes(4, "little", signed=True)
                    if p[0] == "call":
                        self.sites.setdefault(t, []).append(at)
                self.data[at:at + len(raw)] = raw
                at += len(raw)
            self.data[at] = 0xc3
        va = lambda f: BASE + self.at[f][0] if f else 0
        for name, (sz, once, call, after) in vtables.items():
            self.data[tables[name]:tables[name] + 48] = struct.pack("<6Q", 0, sz, 8, va(once), va(call), va(after))
        self.secs = {".rdata": types.SimpleNamespace(VirtualAddress=RDATA, Misc_VirtualSize=0x1000)}

    def func_of(self, rva):
        for b, e in self.at.values():
            if b <= rva < e:
                return b, e
        raise phxpatch.PatchError(f"no function covers {rva:#x}")

    def disasm(self, b, e):
        return self.cs.disasm(bytes(self.data[b:e]), b)

    def rva_to_off(self, rva):
        return rva


def program(funcs={}, vtables={}):
    f = {
        "builder": [CAPTURE, ("call", "box")],
        "box": [("lea", "row")],
        "once": [b"\x90"],
        "call": [REORDER, ("jmp", "click")],
        "click": [b"\x90", ("call", "defer")],
        "defer": [("lea", "open")],
        "open_call": [("call", "nav")],
        "nav": [b"\x90"],
        "other": [b"\x90"],
    }
    v = {"row": (0x30, "once", "call", "call"), "open": (0x18, "once", "open_call", None)}
    return Img({**f, **funcs}, {**v, **vtables})


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, t: img.sites.get(t, []))
    monkeypatch.setattr(phxpatch, "funcs_referencing", lambda img, text: {img.at["builder"]})
    monkeypatch.setattr(phxpatch, "func_refs", lambda img, f: {NAV} if f == img.at["nav"][0] else set())
    monkeypatch.setattr(phxpatch, "find_pattern", lambda img, pat, leaf=False: [1] if leaf and pat == EVENT else [])


def test_the_click_is_found():
    img = program()
    assert phxpatch._channel_list_click(img) == img.at["click"][0]


@pytest.mark.parametrize("rows, args, keys, found", [
    (["builder", "other"], {"builder": 4, "other": 7}, [], True),      # 2.0.102307: the voice row, the text row has 7
    (["builder", "other"], {"builder": 4, "other": 4}, [], False),
    (["builder"], {"builder": 7}, [], False),
    (["builder"], {"builder": 4}, ["ch-inv-ix"], False),               # a build that still has one of the names
])
def test_a_row_whose_buttons_have_other_names(monkeypatch, rows, args, keys, found):
    img = program()
    at = {img.at[n][0]: k for n, k in args.items()}
    monkeypatch.setattr(img, "strings", lambda key: [1] if key in keys else [], raising=False)
    monkeypatch.setattr(img, "refs", lambda at: [at], raising=False)
    monkeypatch.setattr(phxpatch, "funcs_referencing", lambda img, text: {img.at["builder"]} if text in keys else set())
    monkeypatch.setattr(phxpatch, "_sidebar_rows", lambda img: {img.at[n][0] for n in rows})
    monkeypatch.setattr(phxpatch, "_stack_args", lambda img, f: at[f])
    if found:
        assert phxpatch._channel_list_click(img) == img.at["click"][0]
    else:
        with pytest.raises(phxpatch.PatchError):
            phxpatch._channel_list_click(img)


@pytest.mark.parametrize("img", [
    program({"builder": [bytes.fromhex("49897818"), ("call", "box")]}),       # the channel at +0x18
    program(vtables={"row": (0x38, "once", "call", "call")}),                 # other captures
    program(vtables={"row": (0x30, "once", "call", "once")}),                 # another kind of closure
    program({"call": [REORDER[:-3] + bytes.fromhex("4d89c1"), ("jmp", "click")]}),   # another argument order
    program({"call": [REORDER, ("call", "click")]}),
    program({"open_call": [("call", "other")]}),                              # it opens no channel
    program({"builder": [CAPTURE, ("call", "box"), CAPTURE, ("call", "box2")], "box2": [("lea", "row2")],
             "call2": [REORDER, ("jmp", "other")]}, {"row2": (0x30, "once", "call2", "call2")}),   # two of them
])
def test_another_build_is_refused(img):
    with pytest.raises(phxpatch.PatchError):
        phxpatch._channel_list_click(img)


def test_another_click_event_is_refused(monkeypatch):
    monkeypatch.setattr(phxpatch, "find_pattern", lambda *a, **k: [])
    with pytest.raises(phxpatch.PatchError):
        phxpatch._channel_list_click(program())


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
