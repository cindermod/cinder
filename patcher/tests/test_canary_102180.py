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


STACK_ARGS = P._stack_args


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(P, "rip_target", lambda x: int(x.op_str.split("rip + ")[1].rstrip("]"), 16))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: img.sites(f))
    monkeypatch.setattr(P, "_text_bytes", lambda img: b"\0" * 0x100000)
    monkeypatch.setattr(P, "_stack_args", lambda img, f: 6)


# ---- the sound commands: small numbers as tags

SEND, RINGS, DROPS, PLAYS, OTHERS = 0x3000, 0x4000, 0x5000, 0x6000, 0x7000
TAKEN = [("push", "rbp"), ("mov", "rdx, rcx"), ("mov", "rcx, qword ptr [rcx]"), ("sub", "rcx, 2"), ("mov", "eax, 9"), ("cmovae", "rax, rcx"), ("ret", "")]


def sound_img(monkeypatch, tag="2", drop=TAKEN, other="3", sent=None):
    ring = [("lea", "rcx, [rbp - 0x60]"), ("movss", "dword ptr [rcx + 0x18], xmm6"), ("mov", f"qword ptr [rcx], {tag}"), ("call", hex(SEND)), ("ret", "")]
    if tag == "old":
        ring[2:3] = [("movabs", "rax, 0x8000000000000000"), ("mov", "qword ptr [rcx], rax")]
    img = Img({SEND: [("mov", "qword ptr [rbp + 0x38], rcx"), ("call", hex(DROPS)), ("ret", "")], DROPS: drop, RINGS: ring,
               PLAYS: [("lea", "rcx, [rbp - 0x60]"), ("mov", f"qword ptr [rcx], {other}"), ("call", hex(SEND)), ("ret", "")],
               OTHERS: sent or [("mov", "qword ptr [rax - 0x30], r11"), ("call", hex(SEND)), ("ret", "")]})
    monkeypatch.setattr(P, "funcs_referencing", lambda i, s: [(RINGS, 0)])
    monkeypatch.setattr(P, "_sound_play", lambda i: PLAYS)
    monkeypatch.setattr(P, "_callees", lambda i, f: {int(x.op_str, 16) for x in i.funcs[f] if x.mnemonic == "call"})
    return img


def test_the_rings_tag(monkeypatch):
    img = sound_img(monkeypatch)
    assert P._sound_send(img) == SEND and P._sound_ring_tag(img) == 2
    img = sound_img(monkeypatch, tag="old", drop=[("ret", "")], other="2")          # there 2 may be anything's number
    assert P._sound_send(img) == SEND
    with pytest.raises(P.FieldDefault):                                              # and the map says nothing
        P._sound_ring_tag(img)


@pytest.mark.parametrize("change", [
    dict(drop=[("ret", "")]),                                                         # nothing says where the tags start
    dict(drop=[(m, "rcx, 3" if m == "sub" else o) for m, o in TAKEN]),
    dict(other="2"),                                                                  # somebody else sends that tag
    dict(sent=[("mov", "qword ptr [rax - 0x28], 2"), ("call", hex(SEND)), ("ret", "")]),
    dict(tag="4"),
])
def test_a_ring_that_is_not_the_only_one_with_its_tag(monkeypatch, change):
    img = sound_img(monkeypatch, **change)
    with pytest.raises(P.PatchError):
        P._sound_send(img)
    with pytest.raises(P.FieldDefault):
        P._sound_ring_tag(img)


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


def value_code(*code):
    """The closure's start, then `code`, then a return."""
    return Img({0x3000: [("mov", "rsi, rcx"), ("mov", "rax, qword ptr [rcx]"), ("mov", "rcx, qword ptr [rax]"),
                         ("mov", "qword ptr [rax], 0xffffffffffffffff"), *code, ("ret", "")]})


FAR = ("movups", "xmm0, xmmword ptr [rdi + 0x20]")


@pytest.mark.parametrize("code, end", [
    ([("test", "rax, rax"), ("movups", "xmm0, xmmword ptr [rax + 0x20]")], 0x30),             # a look at the pointer
    ([("mov", "rdi, rax"), ("mov", "rax, qword ptr [r8 + 0x18]"), FAR], 0x30),                # a copy of it
    ([("lea", "rdi, [rax + 0x10]"), ("mov", "eax, dword ptr [rdi + 0x14]")], 0x28),           # a pointer into it
    ([("mov", "rax, qword ptr [rsi]"), ("mov", "rcx, qword ptr [rax + 0x28]")], 0x30),        # taken from the env again
    ([("mov", "rdi, rax"), ("call", "0x7000"), FAR], 0x30),                                   # kept over a call
    ([("mov", "rdi, rax"), ("xor", "edi, edi"), FAR], 0x8),                                   # no longer it
    ([("mov", "rdi, rax"), ("je", "0x301c"), ("ret", ""), FAR], 0x30),                        # behind a jump
    ([("nop", "")] * 60 + [("mov", "rcx, qword ptr [rax + 0x28]")], 0x30),                    # far down
])
def test_the_value_is_followed(code, end):
    assert P._set_value_reads(value_code(*code), 0x3000) == end


@pytest.mark.parametrize("code", [
    [("mov", "rcx, qword ptr [rax + rdx]")],
    [("mov", "rcx, qword ptr [rax + rdx*8 + 8]")],
    [("mov", "rcx, qword ptr [rdx + rax]")],
    [("mov", "qword ptr [rbp - 8], rax")],
    [("push", "rax")],
    [("add", "rax, 0x10")],
    [("mov", "al, 1")],
    [("mov", "rcx, rax"), ("call", "0x7000")],
    [("mov", "rdi, rax"), ("jmp", "0x9000")],
    [("mov", "rdi, rax"), ("jmp", "0x3000")],
    [("mov", "rdi, rax"), ("jmp", "rdx")],
    [("rep movsb", "byte ptr [rdi], byte ptr [rax]")],
])
def test_a_value_out_of_sight_is_refused(monkeypatch, code):
    img = value_code(*code)
    with pytest.raises(P.PatchError, match="set_value closure"):
        P._set_value_reads(img, 0x3000)
    monkeypatch.setattr(P, "sym_ui_field_set_value_call", lambda img: 0x3000)
    with pytest.raises(P.PatchError):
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


def test_a_context_read_with_an_index_is_no_field():
    img = ctx_builder()
    img.funcs[0x6000][-1:-1] = [I("mov", "rax, qword ptr [r13 + rcx]", 0x6000)] * 40
    assert P._menu_ctx_message(img, 0x6000) == 0x40
    only = Img({0x6000: [("mov", "r13, qword ptr [rdx]")] + [("mov", "rax, qword ptr [r13 + rcx]")] * 9})
    with pytest.raises(P.PatchError, match="menu_ctx_message"):
        P._menu_ctx_message(only, 0x6000)


# ---- the new notice bar's constructor

BANNER = [("push", "rbp"), ("push", "rsi"), ("push", "rdi"), ("push", "rbx"), ("sub", "rsp, 0xa8"), ("lea", "rbp, [rsp + 0x80]"),
          ("mov", "bl, r9b"), ("mov", "dil, r8b"), ("mov", "rsi, rcx"), ("call", "0x9800"), *[("nop", "")] * 8,
          ("mov", "rax, qword ptr [rbp + 0x70]"),
          ("xor", "eax, eax"), ("mov", "byte ptr [rsi + 0x148], al"), ("mov", "byte ptr [rsi + 0x149], dil"),
          ("mov", "byte ptr [rsi + 0x14a], bl"), ("mov", "cx, 0xfffe"), ("mov", "word ptr [rsi + 0x40], cx"),
          ("mov", "word ptr [rsi + 0x70], cx"), ("mov", "qword ptr [rsi + 0x130], rax"), ("mov", "rax, rsi"), ("ret", "")]
ATTACH = [("lea", "rax, [rip + 0x100]"), ("mov", "qword ptr [rdx + 0x130], rcx"), ("mov", "qword ptr [rdx + 0x138], rax"), ("ret", "")]


def banner_img(monkeypatch, banner=BANNER, attach=ATTACH, table=(0, 0x10, 8, 0x7000, 0x7000, 0x7000)):
    import struct
    img = Img({0x1000: [("call", "0x6000"), ("call", "0x2000"), ("call", "0x3000"), ("ret", "")], 0x2000: banner,
               0x3000: attach, 0x6000: [("ret", "")]}, struct.pack("<6Q", *table[:3], *(0x140000000 + t for t in table[3:])))
    img.base, img.rva_to_off = 0x140000000, lambda rva: 0
    monkeypatch.setattr(P, "_stack_args", STACK_ARGS)
    monkeypatch.setattr(P, "_notice_render", lambda i: (0x1000, 0x1000))
    monkeypatch.setattr(P, "sym_shown_notice_dismiss_click", lambda i: 0x7000)
    monkeypatch.setattr(P, "rip_target", lambda x: 0x8000)
    return img


def test_the_new_notice_bar(monkeypatch):
    assert P.sym_global_banner_new(banner_img(monkeypatch)) == 0x2000


@pytest.mark.parametrize("old, new, why", [
    ("byte ptr [rsi + 0x149], dil", "byte ptr [rsi + 0x14a], dil", "0x149"),   # the kind elsewhere
    ("byte ptr [rsi + 0x149], dil", "byte ptr [rsi + 0x149], al", "0x149"),    # not the argument
    ("cx, 0xfffe", "cx, 0xffff", "0x40, "),                                     # another "no button"
    ("qword ptr [rsi + 0x130], rax", "qword ptr [rsi + 0x138], rax", "0x130"),
    ("rax, qword ptr [rbp + 0x70]", "rax, qword ptr [rbp + 0x78]", "5 arguments"),
])
def test_a_new_notice_bar_of_another_form(monkeypatch, old, new, why):
    code = [(m, new if o == old else o) for m, o in BANNER]
    assert code != BANNER
    with pytest.raises(P.PatchError, match=why):
        P.sym_global_banner_new(banner_img(monkeypatch, code))


def test_the_close_button_has_to_be_the_known_one(monkeypatch):
    for how in (dict(table=(0, 0x10, 8, 0x7100, 0x7100, 0x7100)), dict(table=(0, 0x18, 8, 0x7000, 0x7000, 0x7000)),
                dict(attach=ATTACH[:2] + ATTACH[3:])):
        with pytest.raises(P.PatchError, match="found 0"):
            P.sym_global_banner_new(banner_img(monkeypatch, **how))


# ---- one finder never ends the scan

def broken(img, *rva):
    return int("rdx", 0)


def scan(monkeypatch, finders, checks={}, via=lambda *a: (None, None)):
    import anchor_rules
    monkeypatch.setattr(P, "SYMBOLS", [(n, f, "discord.exe") for n, f in finders.items()])
    monkeypatch.setattr(P, "LAYOUT_CHECKS", checks)
    monkeypatch.setattr(P, "file_key", lambda img: "discord.exe")
    monkeypatch.setattr(P, "ANCHORS", {"by_anchor": {}, "broken": {}})
    monkeypatch.setattr(P, "VIA", {"by_via": {}, "broken": {}})
    monkeypatch.setattr(anchor_rules, "resolve_symbol", broken)
    monkeypatch.setattr(anchor_rules, "resolve_via", via)
    img = Img({}, b"\0" * 0x100)
    img.rva_to_off, img.is_elf = lambda rva: 0, False
    return P.symbols(img)


def missing(img):
    raise P.PatchError("not here")


def test_a_broken_finder_is_a_missing_name(monkeypatch):
    def via(img, rule, known):
        raise KeyError("rule")
    out, errors = scan(monkeypatch, {"broken": broken, "by_anchor": missing, "by_via": missing, "bad_check": lambda img: 0x2000,
                                     "good": lambda img: 0x1000}, {"bad_check": broken}, via)
    assert list(out) == ["good"]
    why = dict(errors)
    assert len(errors) == 4 and set(why) == {"broken", "by_anchor", "by_via", "bad_check"}
    assert why["broken"].startswith("its finder failed: ValueError: invalid literal") and "(broken, line " in why["broken"]
    assert why["by_anchor"].startswith("not here; anchors: its finder failed: ValueError")
    assert "KeyError" in why["by_via"] and "ValueError" in why["bad_check"]


def test_a_broken_finder_on_linux(monkeypatch):
    monkeypatch.setattr(P, "LINUX_SYMBOLS", [("broken", broken), ("good", lambda img: 0)])
    img = Img({}, b"\0" * 0x100)
    img.is_elf = True
    out, errors = P.symbols(img)
    assert list(out) == ["good"] and [n for n, _ in errors] == ["broken"] and "ValueError" in errors[0][1]


def test_out_of_memory_still_ends_the_scan(monkeypatch):
    def full(img):
        raise MemoryError
    with pytest.raises(MemoryError):
        scan(monkeypatch, {"full": full, "good": lambda img: 0x1000})


def test_a_broken_field(monkeypatch):
    import fields
    import native_fields
    monkeypatch.setattr(native_fields, "FIELDS", {"wide": {"func": "f"}})
    monkeypatch.setattr(fields, "find", lambda *a: broken(None))
    monkeypatch.setattr(P, "DERIVED_FIELDS", {"broken": broken, "good": lambda img: 8})
    out, errors = fields.fields(None, {"f": {"rva": 0x1000}})
    assert out == {"good": 8} and [n for n, _ in errors] == ["wide", "broken"]
    assert all("its finder failed: ValueError" in e for _, e in errors)
