"""Finders that had to learn 2.0.102180's shapes, on code made up here: App::update_entity by Discord's own
calls, the value its set_value closure reads, the message menu builder with a part of it in a function of
its own, and the user menu builders with a third one. No Discord files."""
import os
import struct
import sys
from collections import namedtuple

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

I = namedtuple("I", "mnemonic op_str address")
NAME, VTABLE = 0x800000, 0x810000


class Img:
    """funcs: {rva: [(mnemonic, operands), ...]}, one instruction every 4 bytes."""
    text_rva, base = 0x1000, 0x140000000

    def __init__(self, funcs, data=b""):
        self.funcs = {f: [I(m, o, f + 4 * k) for k, (m, o) in enumerate(ops)] for f, ops in funcs.items()}
        self.data = data

    def func_of(self, rva):
        for f, ins in self.funcs.items():
            if f <= rva < f + 4 * len(ins):
                return f, f + 4 * len(ins)
        raise P.PatchError("no function")

    def disasm(self, beg, end):
        return [x for f in self.funcs for x in self.funcs[f] if beg <= x.address < end]

    def strings(self, text):
        return [NAME]

    def refs(self, at):
        return [x.address for f in self.funcs for x in self.funcs[f] if x.op_str == f"r8, [rip + {at:#x}]"]

    def rva_to_off(self, rva):
        return rva - VTABLE

    def sites(self, target):
        return [x.address for f in self.funcs for x in self.funcs[f] if x.mnemonic == "call" and x.op_str == hex(target)]


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(P, "rip_target", lambda x: int(x.op_str.split("rip + ")[1].rstrip("]"), 16))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: img.sites(f))
    monkeypatch.setattr(P, "_text_bytes", lambda img: b"\0" * 0x100000)
    monkeypatch.setattr(P, "_stack_args", lambda img, f: 6)


# ---- App::update_entity

UPDATE = [("inc", "qword ptr [rcx + 0x618]"), ("mov", "esi, dword ptr [rdx]"), ("mov", "edi, dword ptr [rdx + 4]"), ("ret", "")]


def caller(target, length="r9d, 0x22", vtable=True, env=True):
    return ([("lea", f"rax, [rip + {VTABLE:#x}]"), ("mov", "qword ptr [rsp + 0x28], rax")] if vtable else []) + \
        ([("mov", "qword ptr [rsp + 0x20], rdi")] if env else []) + \
        [("lea", f"r8, [rip + {NAME:#x}]"), ("mov", length), ("mov", "rdx, r15"), ("call", hex(target)), ("ret", "")]


def update_img(callers, update=UPDATE, align=8):
    text = 0x140000000 + 0x2000
    funcs = {0x9000: update, 0xa000: update, **{0x20000 + 0x100 * k: c for k, c in enumerate(callers)}}
    return Img(funcs, struct.pack("<5Q", text, 0x18, align, text, text))


def test_update_entity_by_its_calls():
    # the panic beside each call (the entity is already being updated) gets the name too, but no vtable
    calls = [caller(0x9000)] * 5 + [caller(0xa000, vtable=False)] * 9
    assert P.sym_ui_update_entity(update_img(calls)) == 0x9000


@pytest.mark.parametrize("calls", [
    [caller(0x9000)] * 4,                                 # too few
    [caller(0x9000)] * 9 + [caller(0xa000)],              # two functions
    [caller(0x9000, length="r9d, 0x21")] * 9,             # another type's name
    [caller(0x9000, env=False)] * 9])
def test_update_entity_refused(calls):
    with pytest.raises(P.PatchError, match="calls for a FieldState go to"):
        P.sym_ui_update_entity(update_img(calls))


def test_update_entity_needs_a_vtable():
    with pytest.raises(P.PatchError, match="calls for a FieldState go to"):
        P.sym_ui_update_entity(update_img([caller(0x9000)] * 9, align=3))


def test_update_entity_takes_the_app_and_the_entity(monkeypatch):
    for update in (UPDATE[1:], [UPDATE[0], UPDATE[3]]):
        with pytest.raises(P.PatchError, match="does not take"):
            P.sym_ui_update_entity(update_img([caller(0x9000)] * 9, update))
    monkeypatch.setattr(P, "_stack_args", lambda img, f: 7)
    with pytest.raises(P.PatchError, match="does not take"):
        P.sym_ui_update_entity(update_img([caller(0x9000)] * 9))


def closure(*more):
    return Img({0x3000: [("mov", "rax, qword ptr [rcx]"), ("mov", "rcx, qword ptr [rax]"),
                         ("mov", "qword ptr [rax], 0xffffffffffffffff"), ("movdqu", "xmm0, xmmword ptr [rax + 8]"),
                         *more, ("mov", "rax, qword ptr [r8 + 0x18]"), ("mov", "rdx, qword ptr [rax + 0x90]"), ("ret", "")]})


@pytest.mark.parametrize("more, end", [([], 0x18), ([("mov", "rax, qword ptr [rax + 0x18]")], 0x20),
                                       ([("movups", "xmm1, xmmword ptr [rax + 0x18]")], 0x28)])
def test_what_the_closure_reads(monkeypatch, more, end):
    img = closure(*more)
    assert P._set_value_reads(img, 0x3000) == end
    monkeypatch.setattr(P, "sym_ui_field_set_value_call", lambda img: 0x3000)
    if end <= 0x20:
        P.LAYOUT_CHECKS["ui_update_entity"](img, 0x9000)
    else:
        with pytest.raises(P.PatchError, match="reads 0x28 bytes"):
            P.LAYOUT_CHECKS["ui_update_entity"](img, 0x9000)


# ---- the message menu's builder

LEAF = 0x5000
BUILDER = [("mov", "r13, qword ptr [rdx]"), ("movzx", "eax, byte ptr [r8]"), ("jmp", "rax"), ("call", hex(LEAF)), ("call", "0x7000")]
PART = [("mov", "rbx, r9"), ("mov", "rdi, r8"), ("call", hex(LEAF)), ("ret", "")]


def menu(monkeypatch, funcs):
    img = Img(funcs)
    code = b"\x90" * 0x20 + b"\x0f\xb6\x01\x48\x8d\x15" + b"\x90" * 0x5a
    img.data = code
    img.strings = lambda text: [NAME]
    img.refs = lambda at: [LEAF - 0x20 + 0x80]
    img.rva_to_off = lambda rva: 0
    return img


def test_menu_builder_with_a_part(monkeypatch):
    assert P.sym_message_menu_entry_item(menu(monkeypatch, {0x6000: BUILDER, 0x7000: PART})) == 0x6000
    assert P.sym_message_menu_entry_item(menu(monkeypatch, {0x6000: BUILDER})) == 0x6000


def test_menu_builder_refused(monkeypatch):
    with pytest.raises(P.PatchError, match="found 2"):
        P.sym_message_menu_entry_item(menu(monkeypatch, {0x6000: BUILDER, 0x7000: BUILDER}))
    with pytest.raises(P.PatchError, match="found 0"):
        P.sym_message_menu_entry_item(menu(monkeypatch, {0x7000: PART}))
    # the second user of the ids is called from elsewhere too
    with pytest.raises(P.PatchError, match="not a part of"):
        P.sym_message_menu_entry_item(menu(monkeypatch, {0x6000: BUILDER, 0x7000: PART, 0x8000: [("call", "0x7000")]}))


# ---- the user menu's builders

def kinds(monkeypatch, some, members=("0x4000",)):
    KIND, ITEMS, BUILD, COLLECT = 0x1000, 0x1100, 0x1200, 0x1300
    one = [("call", hex(KIND)), ("call", hex(COLLECT)), ("ret", "")]
    img = Img({KIND: [("call", hex(ITEMS)), ("call", hex(COLLECT)), ("ret", "")], ITEMS: [("call", hex(KIND)), ("ret", "")],
               BUILD: [("lea", "rcx, [rbp + 0x10]"), ("call", hex(ITEMS)), ("lea", "rdx, [rbp + 0x10]"), ("call", hex(COLLECT)), ("ret", "")],
               COLLECT: [("ret", "")], 0x4000: one, 0x5000: one, 0x6000: one, 0x7000: [("call", m) for m in members]})
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: {KIND})
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [(KIND, None)])
    monkeypatch.setattr(P, "_menu_ins", lambda img, f: img.disasm(*img.func_of(f)))
    monkeypatch.setattr(P, "_reg_slot", lambda ins, i, reg: "slot")
    monkeypatch.setattr(P, "func_refs", lambda img, f: {"S:guild settings members page"} if f == 0x7000 else set())
    monkeypatch.setattr(P, "_r8_some_to", lambda img, f, kind: f in some)
    return P._user_menu_kinds_find(img)


def test_user_menus_with_a_third(monkeypatch):
    v = kinds(monkeypatch, {0x5000})
    assert (v["guild"], v["members"]) == (0x5000, 0x4000)


@pytest.mark.parametrize("some, members", [((), ("0x4000",)), ((0x5000, 0x6000), ("0x4000",)), ((0x5000,), ()),
                                           ((0x6000,), ("0x4000", "0x5000"))])
def test_user_menus_not_told_apart(monkeypatch, some, members):
    v = kinds(monkeypatch, some, members)
    assert "guild" not in v and "members" not in v


# ---- the message's offset in the menu's context

def ctx_builder(message=20, other=8, ids=6):
    body = [("mov", "r13, qword ptr [rdx]")]
    for k in range(message):
        body += [("mov", "rax, qword ptr [r13 + 0x40]"), ("mov", "rcx, qword ptr [rax]" if k < ids else "rcx, qword ptr [rax + 8]"), ("nop", "")]
    body += [("mov", "rax, qword ptr [r13 + 0x10]"), ("nop", ""), ("nop", ""), ("nop", "")] * other
    return Img({0x6000: body + [("ret", "")]})


def test_the_message_in_the_context(monkeypatch):
    import fields
    assert P._menu_ctx_message(ctx_builder(), 0x6000) == 0x40
    for img in (ctx_builder(other=11), ctx_builder(ids=2), Img({0x6000: [("ret", "")]})):
        with pytest.raises(P.PatchError, match="menu_ctx_message"):
            P._menu_ctx_message(img, 0x6000)
    check = P.LAYOUT_CHECKS["message_menu_entry_item"]
    monkeypatch.setattr(fields, "find", lambda img, p, func, spec: 0x40)
    check(ctx_builder(), 0x6000)
    monkeypatch.setattr(fields, "find", lambda img, p, func, spec: 0x38)
    with pytest.raises(P.PatchError, match="would be 0x38"):
        check(ctx_builder(), 0x6000)
