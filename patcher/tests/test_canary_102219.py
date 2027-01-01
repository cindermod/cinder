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

FOOTER = [("mov", "rbx, rcx"), ("call", "0x7000"), ("mov", "rcx, rbx"), ("mov", "rdx, rax"), ("call", "0x7200"), ("mov", "rax, rbx"), ("ret", "")]
BOXES = [("mov", "rsi, rcx"), ("call", "0x9000"), ("mov", "qword ptr [rsi], rax"), ("mov", "qword ptr [rsi + 8], rcx"),
         ("lea", "rax, [rip + 0x8800]"), ("mov", "qword ptr [rsi + 0x10], rax"), ("mov", "qword ptr [rsi + 0x18], 0"),
         ("mov", "rax, rsi"), ("ret", "")]


def but(code, old, *new):
    """code with the instruction `old` replaced by those of new."""
    assert old in code
    return [y for x in code for y in (new if x == old else [x])]


@pytest.fixture
def footer(monkeypatch):
    TABLE, FOOT, BUILDER = 0x1000, 0x5300, 0x7000

    def make(foot_args=4, more=None, hooked=True, foot=None, boxes=None):
        first = OPEN if hooked else 0x4f00
        img = Img({TABLE: [*stores(["r10"] * 12, first=first), ("ret", "")], FOOT: foot or FOOTER,
                   BUILDER: [("ret", "")], 0x7100: boxes or BOXES, 0x7200: [("jmp", "0x7100")], **(more or {})})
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


@pytest.mark.parametrize("how", [
    dict(foot=but(FOOTER, ("call", "0x7200"), ("call", "0x7100"))),                                      # without the jmp between
])
def test_a_footer_that_returns_an_element(footer, how):
    assert P.sym_ui_site_settings_footer(footer(**how)) == 0x5300


@pytest.mark.parametrize("how", [
    dict(foot=but(FOOTER, ("mov", "rcx, rbx"), ("mov", "rcx, rdi"))),                                    # not to its out
    dict(foot=but(FOOTER, ("mov", "rax, rbx"), ("mov", "qword ptr [rbx], rax"), ("mov", "rax, rbx"))),   # writes to it as well
    dict(foot=but(FOOTER, ("mov", "rax, rbx"), ("mov", "rcx, rbx"), ("call", "0x9000"), ("mov", "rax, rbx"))),
    dict(foot=[("call", "0x7000"), ("ret", "")]),
    dict(boxes=but(BOXES, ("mov", "qword ptr [rsi + 0x18], 0"))),
    dict(boxes=but(BOXES, ("lea", "rax, [rip + 0x8800]"), ("mov", "rax, rdi"))),
    dict(boxes=but(BOXES, ("mov", "qword ptr [rsi + 8], rcx"), ("mov", "qword ptr [rsi + 0x20], rcx"))),
])
def test_a_footer_that_returns_something_else(footer, how):
    with pytest.raises(P.PatchError, match="isn't seen to return an AnyElement"):
        P.sym_ui_site_settings_footer(footer(**how))


def test_a_footer_as_before_is_taken_as_it_is(footer, monkeypatch):
    img = footer()
    monkeypatch.setattr(P, "_ui_site", lambda name: lambda img: 0x9000)
    assert P.sym_ui_site_settings_footer(img) == 0x9000


# ---- the notice bar's constructor behind a wrapper

WRAP, INNER = 0x2000, 0x3000
WRAPPER = [("push", "rbx"), ("mov", "qword ptr [rbp + 0x128], r9"), ("mov", "bl, r8b"), ("mov", "rsi, rcx"), ("call", "0x9000"),
           ("cmp", "bl, 3"), ("setne", "r9b"), ("mov", "rax, qword ptr [rbp + 0x128]"), ("mov", "qword ptr [rsp + 0x20], rax"),
           ("lea", "rcx, [rbp - 0x50]"), ("mov", "r8d, ebx"), ("call", hex(INNER)), ("lea", "rdx, [rbp - 0x50]"),
           ("mov", "byte ptr [rdx + 0x14c], 1"), ("mov", "r8d, 0x150"), ("mov", "rcx, rsi"), ("call", "0x9400"), ("mov", "rax, rsi"), ("ret", "")]
MEMCPY = [("mov", "rax, rcx"), ("lea", "r10, [rip - 0x9403]"), ("cmp", "r8, 0xf"), ("ret", "")]


def wrapped(monkeypatch, code=WRAPPER, args=4, more=None):
    img = Img({WRAP: code, INNER: [("ret", "")], 0x9000: [("ret", "")], 0x9400: MEMCPY, **(more or {})})
    monkeypatch.setattr(P, "_stack_args", lambda i, f: args)
    monkeypatch.setattr(P, "_banner_layout", lambda i, f: None if f == INNER else "another layout")
    return P._banner_inside(img, WRAP)


def test_the_notice_bar_behind_a_wrapper(monkeypatch):
    assert wrapped(monkeypatch) == INNER


@pytest.mark.parametrize("old, new", [
    ("r8d, ebx", "r8d, 3"),                                              # not the kind it was given
    ("rax, qword ptr [rbp + 0x128]", "rax, qword ptr [rbp + 0x120]"),    # not the text
    ("bl, r8b", "bl, r9b"),
    ("byte ptr [rdx + 0x14c], 1", "byte ptr [rdx + 0x40], 1"),           # writes where the runtime does
    ("byte ptr [rdx + 0x14c], 1", "byte ptr [rdx], 1"),
    ("byte ptr [rdx + 0x14c], 1", "byte ptr [rbp - 0x10], 1"),           # or somewhere in the banner on its stack
    (hex(INNER), "0x9000"),
])
def test_a_wrapper_that_does_more(monkeypatch, old, new):
    code = [(m, new if o == old else o) for m, o in WRAPPER]
    assert code != WRAPPER and wrapped(monkeypatch, code) is None


@pytest.mark.parametrize("old, new", [
    (("mov", "rax, rsi"), [("lea", "rcx, [rsi + 0x18]"), ("call", "0x9000"), ("mov", "rax, rsi")]),    # a call that may write to the notice
    (("mov", "r8d, 0x150"), [("lea", "rcx, [rbp - 0x50]"), ("call", "0x9000"), ("lea", "rdx, [rbp - 0x50]"), ("mov", "r8d, 0x150")]),
    (("mov", "r8d, 0x150"), [("mov", "r8d, 0x148")]),
    (("mov", "rcx, rsi"), [("mov", "rcx, rdi")]),
    (("lea", "rdx, [rbp - 0x50]"), [("lea", "rdx, [rbp - 0x48]")]),
    (("call", "0x9400"), [("call", "0x9000")]),
    (("call", "0x9400"), [("call", "rax")]),
])
def test_a_wrapper_with_another_call_behind(monkeypatch, old, new):
    assert wrapped(monkeypatch, but(WRAPPER, old, *new)) is None


def test_a_wrapper_that_is_not_the_only_one(monkeypatch):
    assert wrapped(monkeypatch, more={0x4000: [("call", hex(INNER)), ("ret", "")]}) is None
    assert wrapped(monkeypatch, args=5) is None


# ---- the switch without Discord's row around it

def gone(img):
    raise P.PatchError("ui_switch_row: expected 1 forms.rs row around a Switch, found 0")


def test_a_switch_as_a_child_only_without_the_row(monkeypatch):
    monkeypatch.setattr(P, "_win_type_into_any", lambda img, name, what: (0x7000, 0x260))
    monkeypatch.setattr(P, "_win_switch", lambda img: {"size": 0x260})
    monkeypatch.setattr(P, "_win_div_child", lambda img, into_any, name: into_any + 1)
    monkeypatch.setattr(P, "sym_ui_switch_row", gone)
    assert P.sym_ui_child_switch(None) == 0x7001
    monkeypatch.setattr(P, "_win_switch", lambda img: {"size": 0x258})
    with pytest.raises(P.PatchError, match="a Switch has 0x258"):
        P.sym_ui_child_switch(None)
    monkeypatch.setattr(P, "sym_ui_switch_row", lambda img: 0x100)
    with pytest.raises(P.Absent):
        P.sym_ui_child_switch(None)


def test_a_name_another_one_stands_in_for_is_not_missing(monkeypatch):
    def absent(img):
        raise P.Absent("not needed")
    monkeypatch.setattr(P, "file_key", lambda img: "discord.exe")
    monkeypatch.setattr(P, "SYMBOLS", [("ui_child_switch", absent, "discord.exe"), ("ui_switch_row", gone, "discord.exe")])
    monkeypatch.setattr(P, "_anchor", lambda img, name: (None, ""))
    monkeypatch.setattr(P, "LAYOUT_CHECKS", {})
    img = type("One", (), {"is_elf": False})()
    found, errors = P.symbols(img)
    assert found == {} and [n for n, _ in errors] == ["ui_switch_row"]


SCALE = bytes.fromhex("0fb6c1f30f2ac0" "8b0500000000" "65488b0c2558000000" "488b04c1" "f30f598000300000" "c3")
PLAIN = bytes.fromhex("0fb6c1f30f2ac0" "c3")


@pytest.mark.parametrize("text, called, at", [
    (b"\xcc" * 8 + SCALE + PLAIN, {8}, 8), (b"\xcc" * 8 + SCALE + SCALE, {8 + len(SCALE)}, 8 + len(SCALE)),
    (PLAIN, {0}, None), (SCALE + SCALE, {0, len(SCALE)}, None), (SCALE, set(), None), (SCALE[:-1] + b"\x90", {0}, None),
])
def test_the_spacing_scale_without_the_row(monkeypatch, text, called, at):
    monkeypatch.setattr(P, "sym_ui_switch_row", gone)
    monkeypatch.setattr(P, "_text_bytes", lambda img: text)
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [1] if f - 0x1000 in called else [])
    img = type("Text", (), {"text_rva": 0x1000})()
    if at is None:
        with pytest.raises(P.PatchError, match="functions scale a token"):
            P.sym_ui_spacing(img)
    else:
        assert P.sym_ui_spacing(img) == 0x1000 + at


# ---- the server list's item builder without rail/pending.rs

@pytest.mark.parametrize("found, pending, args, fine", [
    ({"rail-home": {1, 2}, "rail.rs": {1, 3}, "rail/items.rs": {1, 2}}, {9}, 8, True),
    ({"rail-home": {1, 2}, "rail.rs": {1, 2}, "rail/items.rs": {1, 2}}, {9}, 8, False),   # two of them
    ({"rail-home": {1}, "rail.rs": {3}, "rail/items.rs": {1}}, {9}, 8, False),            # none
    ({"rail-home": {1}, "rail.rs": {1}, "rail/items.rs": {1}}, set(), 8, False),          # that file is gone from the build
    ({"rail-home": {1}, "rail.rs": {1}, "rail/items.rs": {1}}, {9}, 7, False),
    ({"rail-home": {1, 2}, "rail.rs": {1, 2}, "rail/items.rs": {1, 2}}, {1}, 7, True),    # as before: all three
])
def test_the_server_lists_items(monkeypatch, found, pending, args, fine):
    monkeypatch.setattr(P, "_string_funcs", lambda img, text: set(found[text]))
    monkeypatch.setattr(P, "_crate_location_funcs", lambda img, crate, path: set(found.get(path, pending)))
    monkeypatch.setattr(P, "_stack_args", lambda img, f: args)
    monkeypatch.setattr(P, "_takes_rail_item", lambda img, f: False)   # the way for no Location in rail.rs: test_canary_102318.py
    if fine:
        assert P.sym_ui_site_rail_item(None) == 1
    else:
        with pytest.raises(P.PatchError, match="ui_site_rail_item"):
            P.sym_ui_site_rail_item(None)


# ---- the message box by its own parts

def test_the_message_box(monkeypatch):
    ids = {"composer-shaker": {1, 2}, "composer-scroller": {1, 2}, "composer-field": {1, 2}, "ta-attach": {1, 2}}
    monkeypatch.setattr(P, "_crate_location_funcs", lambda img, crate, path: {1, 3})
    monkeypatch.setattr(P, "_string_funcs", lambda img, text: ids[text])
    assert P.sym_composer_render(None) == 1
    ids["ta-attach"] = {2}
    with pytest.raises(P.PatchError, match="composer_render"):
        P.sym_composer_render(None)


# ---- a canvas that moves its state to its own stack first

MOVED = [("mov", "r15, rdx"), ("mov", "rdx, rcx"), ("lea", "r14, [rbp + 0xb00]"), ("mov", "r8d, 0xc8"), ("mov", "rcx, r14"),
         ("call", "0x9000"), ("lea", "r14, [rbp + 0xb70]"), ("ret", "")]


@pytest.mark.parametrize("old, new", [
    (None, None), ("r14, [rbp + 0xb70]", "r14, [rbp + 0xb78]"), ("rdx, rcx", "rdx, r8"), ("r8d, 0xc8", "r8d, 0xd0"),
    ("rcx, r14", "rcx, r13"), ("r15, rdx", "[rbp + 0xb70], rdx"),
])
def test_a_canvas_that_copies_its_state(old, new):
    img = Img({0x1000: [(m, new if o == old else o) for m, o in MOVED]})
    assert P._copies_canvas(img.disasm(*img.func_of(0x1000))) is (old in (None, "r15, rdx"))


# ---- the message row's id, with the row in a register

def test_the_rows_message_id():
    import fields
    alt, base = fields.ALT_WINDOWS["row_message_id"][0], __import__("native_fields").FIELDS["row_message_id"]
    # the same reads, without the one that got the row from the stack
    assert base["pattern"] == alt["pattern"][:2] + ["mov r, qword ptr m"] + alt["pattern"][2:] and base["at"] == alt["at"] + 1


def test_the_character_counters_rest():
    import fields
    lea, add = fields.ALT_WINDOWS["char_counter_remaining"]
    # canary 2.0.102220: the same reads after an add instead of a lea
    assert add == lea | {"pattern": ["add r, i"] + lea["pattern"][1:]}


# ---- the user menu's builder, with the menu of an unknown user on the same list

KIND, ITEMS, COLLECT, DROP = 0x1000, 0x1100, 0x1300, 0x1400
HANDS_ON = [("lea", "rcx, [rbp + 0x10]"), ("call", hex(ITEMS)), ("lea", "rdx, [rbp + 0x10]"), ("call", hex(COLLECT)), ("ret", "")]
KEEPS = [("lea", "rcx, [rbp + 0x10]"), ("call", hex(ITEMS)), ("lea", "rcx, [rbp + 0x40]"), ("call", hex(DROP)), ("ret", "")]


def user_menu(monkeypatch, *builders):
    img = Img({KIND: [("call", hex(ITEMS)), ("call", hex(COLLECT)), ("ret", "")], ITEMS: [("call", hex(KIND)), ("ret", "")],
               COLLECT: [("ret", "")], DROP: [("ret", "")], **{0x2000 + 0x100 * k: b for k, b in enumerate(builders)}})
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: {KIND})
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [(KIND, None)])
    monkeypatch.setattr(P, "func_refs", lambda img, f: set())
    return P._user_menu_kinds_find(img)


@pytest.mark.parametrize("builders, at", [([HANDS_ON], 0x2000), ([KEEPS, HANDS_ON], 0x2100), ([HANDS_ON, KEEPS], 0x2000)])
def test_the_user_menu_hands_its_list_on(monkeypatch, builders, at):
    v = user_menu(monkeypatch, *builders)
    assert (v["build"], v["collect"], v["items"], v["kind"]) == (at, COLLECT, ITEMS, KIND)


@pytest.mark.parametrize("builders", [
    [KEEPS], [HANDS_ON, HANDS_ON], [HANDS_ON[:-1] + HANDS_ON],
    [[*HANDS_ON[:2], ("lea", "rdx, [rbp + 0x20]"), *HANDS_ON[3:]]],     # another list
    [[*HANDS_ON[:3], ("call", hex(DROP)), ("ret", "")]],                # not the collector
    [HANDS_ON[:-1] + KEEPS],                                            # a second list in the builder
])
def test_a_user_menu_that_is_not_sure(monkeypatch, builders):
    with pytest.raises(P.PatchError, match="user menu kinds"):
        user_menu(monkeypatch, *builders)


# ---- the call sounds: one more argument for the one-shot

ACTOR = 0x1000


def sound(last, slot, load="movss"):
    """A function that reads its stack arguments 5 to `last`, `slot` as a float."""
    return [("push", "rsi"), ("sub", "rsp, 0x90"), ("lea", "rbp, [rsp + 0x80]"),
            *((load, f"xmm0, dword ptr [rbp + {8 * s + 0x18:#x}]") if s == slot else ("mov", f"rax, qword ptr [rbp + {8 * s + 0x18:#x}]")
              for s in range(5, last + 1)), ("ret", "")]


def call(f, last, slot, store="movss"):
    return [*((store, f"dword ptr [rsp + {8 * s - 8:#x}], xmm8") if s == slot else ("mov", f"qword ptr [rsp + {8 * s - 8:#x}], rax")
              for s in range(5, last + 1)), ("call", hex(f))]


def sounds(monkeypatch, *shapes, load="movss", store="movss"):
    funcs = {0x4000 + 0x200 * k: s for k, s in enumerate(shapes)}
    img = Img({ACTOR: [x for f, (last, slot) in funcs.items() for x in call(f, last, slot, store)] + [("ret", "")],
               **{f: sound(last, slot, load) for f, (last, slot) in funcs.items()}})
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [(ACTOR, None)])
    monkeypatch.setattr(P, "_callees", lambda img, f: set(funcs))
    monkeypatch.setattr(P, "_callers", lambda img, f: {ACTOR})

    def before(img, site):
        run = [x for x in img.disasm(ACTOR, site)]
        cut = max([k for k, x in enumerate(run) if x.mnemonic == "call"], default=-1)
        return run[cut + 1:]
    monkeypatch.setattr(P, "_last_run", before)
    return P._voice_sounds(img)


@pytest.mark.parametrize("play", [(12, 9), (13, 10)])
def test_the_call_sounds(monkeypatch, play):
    assert sounds(monkeypatch, play, (6, 5), (11, 9)) == {"play": 0x4000, "loop": 0x4200}


@pytest.mark.parametrize("shapes, how", [
    (((13, 9), (6, 5)), {}), (((12, 10), (6, 5)), {}), (((12, 9), (13, 10), (6, 5)), {}), (((13, 10), (13, 10), (6, 5)), {}),
    (((13, 10), (6, 5)), {"load": "mov"}), (((13, 10), (6, 5)), {"store": "mov"}),
])
def test_call_sounds_that_are_not_clear(monkeypatch, shapes, how):
    with pytest.raises(P.PatchError, match="voice_sounds"):
        sounds(monkeypatch, *shapes, **how)
