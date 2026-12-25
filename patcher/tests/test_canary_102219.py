"""Finders that had to learn canary 2.0.102219's shapes, on code made up here. No Discord files."""
import os
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str address")


class Img:
    """funcs: {rva: [(mnemonic, operands), ...]}, one instruction every 4 bytes. Addresses are written as [rip + ADDRESS]."""

    def __init__(self, funcs):
        self.funcs = {f: [I(m, o, f + 4 * k) for k, (m, o) in enumerate(ops)] for f, ops in funcs.items()}

    def func_of(self, rva):
        for f, ins in self.funcs.items():
            if f <= rva < f + 4 * len(ins):
                return f, f + 4 * len(ins)
        raise P.PatchError("no function")

    def disasm(self, beg, end):
        return [x for ins in self.funcs.values() for x in ins if beg <= x.address < end]

    def refs(self, at):
        return [x.address for ins in self.funcs.values() for x in ins if x.op_str.endswith(f"[rip + {at:#x}]")]

    def sites(self, target):
        return [x.address for ins in self.funcs.values() for x in ins if x.mnemonic == "call" and x.op_str == hex(target)]


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(P, "rip_target", lambda x: int(x.op_str.split("rip + ")[1].rstrip("]"), 16))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: img.sites(f))


# ---- the table of the window and menu openers

OPEN, CLOSE, MENU = 0x5000, 0x5100, 0x5200


def stores(regs, base="rcx", first=0x5000, slot=0x600):
    """One hook per register name: OPEN, CLOSE and MENU, then others."""
    out = []
    for k, r in enumerate(regs):
        out += [("lea", f"{r}, [rip + {first + 0x100 * k:#x}]"), ("mov", f"qword ptr [{base} + {slot + 8 * k:#x}], {r}")]
    return out


def openers(monkeypatch, *code):
    img = Img({0x1000: [*code, ("ret", "")]})
    monkeypatch.setattr(P, "pattern_copies", lambda i, name: {"modal_open_fn": [OPEN], "modal_close_fn": [CLOSE], "context_menu_open_fn": [MENU]}[name])
    return img, [P._hook(n) for n in ("modal_open_fn", "modal_close_fn", "context_menu_open_fn")]


@pytest.mark.parametrize("regs", [["r11"] * 12, ["r10"] * 12, ["r11"] * 2 + ["r10"] * 5 + ["rax"] * 5])
def test_the_openers_through_any_register(monkeypatch, regs):
    img, finders = openers(monkeypatch, ("mov", "rcx, rbx"), *stores(regs))
    assert [f(img) for f in finders] == [OPEN, CLOSE, MENU]
    assert P._workspace_hooks(img)[MENU] == 0x610


@pytest.mark.parametrize("code", [
    stores(["r10"] * 7),                                                                       # too short for the table
    stores(["r10"] * 3) + [("call", "0x9000")] + stores(["r10"] * 9, first=0x6000),            # rcx is another thing after a call
    stores(["r10"] * 3) + [("lea", "rcx, [rsp + 0x20]")] + stores(["r10"] * 9, first=0x6000),  # or after a write
    stores(["r10"] * 9) + stores(["r10"] * 9, base="rdx"),                                     # two tables
    [x for pair in zip(stores(["r10"] * 12)[::2], stores(["rax"] * 12)[1::2]) for x in pair],  # another register is stored
])
def test_a_table_that_is_not_clear(monkeypatch, code):
    img, finders = openers(monkeypatch, *code)
    for f in finders:
        with pytest.raises(P.PatchError, match="hook table writer stores"):
            f(img)


def test_an_opener_outside_the_table(monkeypatch):
    img, finders = openers(monkeypatch, *stores(["r10"] * 1), *stores(["r10"] * 9, first=0x6000, slot=0x700))
    assert finders[0](img) == OPEN
    with pytest.raises(P.PatchError, match="0 of its 1 matches are hooks"):
        finders[1](img)


# ---- the settings footer behind its builder

@pytest.fixture
def footer(monkeypatch):
    TABLE, FOOT, BUILDER = 0x1000, 0x5300, 0x7000

    def make(foot_args=4, more=None, hooked=True):
        first = OPEN if hooked else 0x4f00
        img = Img({TABLE: [*stores(["r10"] * 12, first=first), ("ret", "")], FOOT: [("call", hex(BUILDER)), ("ret", "")],
                   BUILDER: [("ret", "")], **(more or {})})
        if not hooked:
            img.funcs[TABLE] = [x for x in img.funcs[TABLE] if hex(FOOT) not in x.op_str]
        monkeypatch.setattr(P, "pattern_copies", lambda i, name: [OPEN])
        monkeypatch.setattr(P, "_string_funcs", lambda i, text: {BUILDER})
        monkeypatch.setattr(P, "_stack_args", lambda i, f: {FOOT: foot_args, BUILDER: 8}.get(f, 4))
        return img

    def known(name):
        def find(img):
            raise P.PatchError(f"{name}: expected 1 site, found 0")
        return find
    monkeypatch.setattr(P, "_ui_site", known)
    return make


def test_the_footer_is_the_hook_that_calls_the_builder(footer):
    assert P.sym_ui_site_settings_footer(footer()) == 0x5300


@pytest.mark.parametrize("how, why", [
    (dict(foot_args=5), "not a hook of the workspace with 4 arguments"),
    (dict(more={0x8000: [("call", "0x5300"), ("ret", "")]}), "not a hook"),          # called by itself too
    (dict(more={0x8000: [("call", "0x7000"), ("ret", "")]}), "called in 2 functions"),
    (dict(hooked=False), "not a hook"),
])
def test_a_footer_that_is_not_clear(footer, how, why):
    with pytest.raises(P.PatchError, match=why):
        P.sym_ui_site_settings_footer(footer(**how))


def test_a_footer_as_before_is_taken_as_it_is(footer, monkeypatch):
    img = footer()
    monkeypatch.setattr(P, "_ui_site", lambda name: lambda img: 0x9000)
    assert P.sym_ui_site_settings_footer(img) == 0x9000
