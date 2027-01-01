"""phxpatch on what canary 2.0.102307 changed: the formatted text painter reads the span's text through another
register, the settings dispatcher no longer names its source file, and buttons have look-alikes.

On code made up here. Run with `python -m pytest patcher/tests/test_canary_102307.py`.
"""
import os
import struct
import sys
from collections import namedtuple

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
OTHER = ["mov rcx, r15", "lea rcx, [rsp + 0x28]", "mov rax, qword ptr [rax + 0x28]", "call 0x9000"]


class Image:
    """Functions at 0x1000, 0x2000, ... that all call the runs paint."""

    def __init__(self, *functions):
        self.code = {0x1000 * (n + 1): f for n, f in enumerate(functions)}

    def func_of(self, rva):
        beg = rva & ~0xfff
        return beg, beg + len(self.code[beg])

    def strings(self, text):
        return []

    def disasm(self, beg, end):
        return [I(beg + k, *line.partition(" ")[::2]) for k, line in enumerate(self.code[beg])]


def find(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "sym_shaped_line_paint_runs", lambda img: 0x9000)
    monkeypatch.setattr(P, "_call_sites", lambda img, target: list(img.code))
    return P.sym_rich_text_glyph_runs(img)


@pytest.mark.parametrize("reads", ["add rcx, 0x28", "lea rcx, [r12 + 0x28]"])
def test_the_span_painter_is_found(monkeypatch, reads):
    assert find(monkeypatch, OTHER, [reads, "call 0x9000"], OTHER) == 0x2000


def test_none_or_two_are_refused(monkeypatch):
    span = ["lea rcx, [r12 + 0x28]", "call 0x9000"]
    for functions in ([OTHER], [span, span]):
        with pytest.raises(P.PatchError):
            find(monkeypatch, *functions)


# ---- the settings page's offset and the body dispatcher, without host/section.rs

CHANGED = ["mov rbx, rcx", "mov cl, byte ptr [rbx + 0x428]", "cmp cl, byte ptr [rbx + 0x240]", "je 0x1010",
           "mov byte ptr [rbx + 0x240], cl"]


def page_offset(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [img.func_of(f) for f in img.code])
    return P._section_page_offset(img)


def test_the_page_offset_comes_from_the_comparison(monkeypatch):
    assert page_offset(monkeypatch, ["mov cl, byte ptr [rbx + 0x10]", "ret"], CHANGED) == 0x428


@pytest.mark.parametrize("wrong", [
    [x for x in CHANGED if not x.endswith("], cl")],                       # the previous page is not kept
    [x.replace("cmp cl, byte ptr [rbx", "cmp cl, byte ptr [rsi") for x in CHANGED],      # of another object
])
def test_other_comparisons_are_no_page(monkeypatch, wrong):
    with pytest.raises(P.PatchError):
        page_offset(monkeypatch, wrong)


class Tables:
    """Functions of 0x100 bytes from 0x1000 on, each with a jump table on the page byte."""
    text_rva, is_elf = 0x1000, False

    def __init__(self, *functions):
        self.n, self.data = len(functions), bytearray(0x1000 + 0x100 * len(functions) + 0x100 * len(functions))
        for k, cases in enumerate(functions):
            f, table = 0x1000 + 0x100 * k, 0x1000 + 0x100 * (len(functions) + k)
            code = bytes.fromhex("0fb68628040000") + b"\x48\x8d\x0d" + struct.pack("<i", table - f - 14) + bytes.fromhex("48630481")
            self.data[f:f + len(code)] = code
            struct.pack_into("<31i", self.data, table, *(f + c - table for c in cases))
        self.text = self.data[0x1000:0x1000 + 0x100 * self.n]

    def func_of(self, rva):
        beg = rva & ~0xff
        return beg, beg + 0x100

    def rva_to_off(self, rva):
        return rva

    def disasm(self, beg, end):
        import capstone
        md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        return list(md.disasm(bytes(self.data[beg:end]), beg))


SHARED = [0x20 if p in range(1, 20) else 0x30 + p for p in range(31)]
OWN = [0x30 + p for p in range(31)]


def test_the_dispatcher_is_the_table_with_the_shared_empty_case():
    assert P._dispatch_by_table(Tables(OWN, SHARED, OWN), 0x428) == 0x1100


@pytest.mark.parametrize("functions", [[OWN], [SHARED, SHARED], [[*SHARED[:30], 0x400]]])
def test_no_or_two_dispatchers_are_refused(functions):
    with pytest.raises(P.PatchError):
        P._dispatch_by_table(Tables(*functions), 0x428)


# ---- whether a page has a view of its own

LOOKUP = ["push rbx", "cmp qword ptr [rcx + 0x18], 0", "je 0x2004", "mov al, 1", "xor eax, eax", "ret"]
ASKS = ["mov al, byte ptr [rbp + 0x189]", "lea rdx, [rbp + 0x2f0]", "mov byte ptr [rdx], al", "lea rcx, [rbx + 0xe8]", "call 0x2000",
        "nop", "test al, al", "je 0x1020", "mov rax, qword ptr [rax + 0x38]", "call qword ptr [rip + 0x100]", "test al, al", "je 0x1030"]


def has_view(monkeypatch, body, lookup, calls=1, elsewhere=(22,)):
    img = Image(body, lookup)
    for name, fake in {"sym_settings_page_dispatch": lambda img: 0x1000, "_settings_page_reads": lambda img, f: ([], []),
                       "_drawn_elsewhere": lambda img, ins, reads: list(elsewhere), "_call_sites": lambda img, f: [0x1000] * calls,
                       "funcs_referencing": lambda img, text: [img.func_of(0x1000)]}.items():
        monkeypatch.setattr(P, name, fake)
    return P.sym_settings_page_has_view(img)


def test_the_lookup_of_the_views_is_found(monkeypatch):
    assert has_view(monkeypatch, ASKS, LOOKUP) == 0x2000


def test_a_dispatcher_that_draws_the_pages_has_none(monkeypatch):
    with pytest.raises(P.Absent):
        has_view(monkeypatch, ASKS, LOOKUP, elsewhere=())


@pytest.mark.parametrize("body, lookup, calls", [
    (ASKS, LOOKUP, 2),                                                          # somebody else asks it too
    (ASKS, [x.replace("0x18", "0x20") for x in LOOKUP], 1),                     # not a map's
    ([x for x in ASKS if x != "mov byte ptr [rdx], al"], LOOKUP, 1),            # not about a page
    ([x.replace("0x38", "0x40") for x in ASKS], LOOKUP, 1),                     # the settings are not asked
])
def test_other_questions_are_refused(monkeypatch, body, lookup, calls):
    with pytest.raises(P.PatchError):
        has_view(monkeypatch, body, lookup, calls)


# ---- an argument after a stretch of code that is jumped over

def holds(*code):
    return P._holds_argument([I(0x10 + k, *line.partition(" ")[::2]) for k, line in enumerate(code)], len(code) - 1, "r14", "r8")


def test_code_that_is_jumped_over_changes_nothing():
    assert holds("mov r14, r8", "je 0x14", "mov r14, rdx", "jmp 0x20", "movzx eax, byte ptr [r14]")


@pytest.mark.parametrize("code", [
    ("mov r14, r8", "je 0x13", "mov r14, rdx", "movzx eax, byte ptr [r14]"),                           # runs on into it
    ("mov r14, r8", "je 0x15", "mov r14, rdx", "je 0x15", "jmp 0x20", "movzx eax, byte ptr [r14]"),    # one of two jumps comes after
])
def test_code_that_may_have_run_counts(code):
    assert not holds(*code)


def test_a_jump_back_from_further_down_counts():
    ins = [I(0x10 + k, *line.partition(" ")[::2]) for k, line in enumerate(
        ["mov r14, r8", "je 0x14", "mov r14, rdx", "jmp 0x20", "movzx eax, byte ptr [r14]", "je 0x14"])]
    assert not P._holds_argument(ins, 4, "r14", "r8")


# ---- buttons, and the footer behind two jumps

def named(monkeypatch, *functions):
    img = Image(*functions)
    monkeypatch.setattr(P, "funcs_referencing", lambda img, name: [(f, f + 0x80) for f in img.code])
    monkeypatch.setattr(P, "_calls_in", lambda img, beg, end: [x for x in img.disasm(beg, end) if x.mnemonic == "call"])
    return P._win_type_into_any(img, "Button", "ui_button")


FILLS = ["mov r8d, 0x378", "call 0x9000", "ret"]
HANDS_ON = ["mov r8d, 0x378", "call 0x9000", "call 0x9100", "ret"]


def test_the_half_that_only_fills_in_an_element_is_not_into_any(monkeypatch):
    assert named(monkeypatch, FILLS, HANDS_ON) == (0x2000, 0x378)
    assert named(monkeypatch, FILLS) == (0x1000, 0x378)              # alone it is what older builds have


@pytest.mark.parametrize("functions", [
    [HANDS_ON, HANDS_ON], [FILLS, FILLS],
    [FILLS, [x.replace("0x378", "0x360") for x in HANDS_ON]],        # of two types
])
def test_other_pairs_are_refused(monkeypatch, functions):
    with pytest.raises(P.PatchError):
        named(monkeypatch, *functions)


class Constructors:
    """Constructors that move a label in from r9 first, 0x100 bytes apart, each writing up to its last offset."""
    text_rva = 0x1000

    def __init__(self, *lasts):
        self.data = bytearray()
        for last in lasts:
            code = (bytes.fromhex("4889c8" "498b4910" "488988") + struct.pack("<I", 0xc0) + bytes.fromhex("410f1001" "0f1180")
                    + struct.pack("<I", 0xb0) + b"\xc6\x80" + struct.pack("<I", last) + b"\x01\xc3")
            self.data += code + b"\xcc" * (0x100 - len(code))

    def disasm(self, beg, end):
        import capstone
        md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        return list(md.disasm(bytes(self.data[beg - 0x1000:end - 0x1000]), beg))


def button(monkeypatch, *lasts):
    img = Constructors(*lasts)
    monkeypatch.setattr(P, "_win_type_into_any", lambda img, name, what: (0x7000, 0x378))
    monkeypatch.setattr(P, "_text_bytes", lambda img: bytes(img.data))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [])
    monkeypatch.setattr(P, "_win_rc_slot", lambda img, size, what: 0x2e8)
    monkeypatch.setattr(P, "same_code", lambda img, rvas: False)
    return P._win_button_find(img)["new"]


def test_the_constructor_that_fills_a_whole_button(monkeypatch):
    assert button(monkeypatch, 0x112, 0x371, 0xf3) == 0x1100
    assert button(monkeypatch, 0x112) == 0x1000                      # alone it is taken as before


@pytest.mark.parametrize("lasts", [(0x371, 0x371), (0x112, 0xf3), (0x112, 0x400)])
def test_none_or_two_whole_buttons_are_refused(monkeypatch, lasts):
    with pytest.raises(P.PatchError):
        button(monkeypatch, *lasts)


@pytest.mark.parametrize("jumps, found", [({}, True), ({0x9000: 0x9100}, True), ({0x9000: 0x9100, 0x9100: 0x9200}, True),
                                          ({0x9000: 0x9100, 0x9100: 0x9200, 0x9200: 0x9300}, False)])
def test_the_footer_behind_jumps(monkeypatch, jumps, found):
    img = Image(["mov rbx, rcx", "mov rcx, rbx", "mov rdx, rax", "call 0x9000", "mov rax, rbx", "ret"])
    last = max([0x9000, *jumps.values()])
    monkeypatch.setattr(P, "_thunk_target", lambda img, f: jumps.get(f, f))
    monkeypatch.setattr(P, "_makes_any", lambda img, f: f == last)
    assert P._hands_out_any(img, 0x1000) is found


# ---- the message menu, whose builder gets the context itself

HEAD = ["mov rdi, r8", "mov rbx, rdx", "mov rsi, rcx", "movzx eax, byte ptr [r8]", "lea rcx, [rip + 0x100]", "jmp rax"]
CASES = ["mov rax, qword ptr [rbx]", "mov rax, qword ptr [rbx + 0x10]", "mov rax, qword ptr [rbx + 0x18]", "mov rax, qword ptr [rbx + 0x48]"]
MESSAGE = ["mov r14, qword ptr [rbx + 0x40]", "mov rcx, qword ptr [r14]"] * 6
WALK = ["mov r14, qword ptr [rdx + 8]", "mov r15, qword ptr [rdx + 0x18]", "add r14, 0x10", "mov rdx, qword ptr [rdx + 0x20]",
        "call 0x1000", "mov qword ptr [rsi + 8], 8"]


def but(lines, old, new):
    assert old in lines
    return [new if x == old else x for x in lines]


def menu(monkeypatch, builder, walk=WALK):
    img = Image(builder, walk)
    monkeypatch.setattr(P, "sym_message_menu_entry_item", lambda img: 0x1000)
    monkeypatch.setattr(P, "_call_sites", lambda img, target: [0x2000])
    monkeypatch.setattr(P, "_message_menu_collect_pairs", refused)
    return img


def refused(img):
    raise P.Refused("by reference")


def test_a_menu_with_the_context_itself(monkeypatch):
    img = menu(monkeypatch, HEAD + CASES + MESSAGE)
    assert P._menu_ctx_direct(img, 0x1000) == "rbx" and P._menu_ctx_message(img, 0x1000) == 0x40
    assert P.sym_message_menu_collect_direct(img) == 0x2000
    with pytest.raises(P.Absent):                                    # never under the older name
        P.sym_message_menu_collect(img)


ONCE = ["mov r14, qword ptr [rdx + 8]", "mov r15, qword ptr [rdx + 0x18]", "mov rdi, qword ptr [rdx + 0x20]", "add r14, 0x10",
        "mov rdx, rdi", "call 0x1000", "mov qword ptr [rsi + 8], 8"]


def test_a_walk_that_reads_the_context_once(monkeypatch):
    """Canary 2.0.102344: before the first entry, into a register that goes to the builder each time."""
    builder = HEAD + CASES + MESSAGE
    assert P.sym_message_menu_collect_direct(menu(monkeypatch, builder, ONCE)) == 0x2000
    for walk in (but(ONCE, "mov rdx, rdi", "mov rdx, rbx"), but(ONCE, "mov rdx, rdi", "mov r8, rdi"),
                 but(ONCE, "mov rdi, qword ptr [rdx + 0x20]", "lea rdi, [rdx + 0x20]")):
        with pytest.raises(P.PatchError, match="found 0"):
            P.sym_message_menu_collect_direct(menu(monkeypatch, builder, walk))


def test_a_menu_with_a_pointer_to_the_context(monkeypatch):
    old = but(HEAD, "mov rbx, rdx", "mov rbx, qword ptr [rdx]") + CASES + MESSAGE
    img = menu(monkeypatch, old, but(WALK, "mov rdx, qword ptr [rdx + 0x20]", "lea rbx, [rdx + 0x20]"))
    assert P._menu_ctx_direct(img, 0x1000) is None and P.sym_message_menu_collect(img) == 0x2000
    with pytest.raises(P.Absent):
        P.sym_message_menu_collect_direct(img)


@pytest.mark.parametrize("builder", [
    HEAD + ["mov rax, qword ptr [rbx]"] * 20,                        # only ever reads what the pointer points to
    but(HEAD, "mov rbx, rdx", "nop") + CASES + MESSAGE,
    but(HEAD, "movzx eax, byte ptr [r8]", "nop") + CASES + MESSAGE,
])
def test_no_context_itself(monkeypatch, builder):
    assert P._menu_ctx_direct(menu(monkeypatch, builder), 0x1000) is None


def test_the_walk_and_the_builder_have_to_agree(monkeypatch):
    with pytest.raises(P.PatchError, match="found 0"):
        P.sym_message_menu_collect_direct(menu(monkeypatch, HEAD + CASES + MESSAGE, but(WALK, "mov rdx, qword ptr [rdx + 0x20]", "lea rbx, [rdx + 0x20]")))


# ---- the server menu, some of whose items are made in functions of their own

@pytest.fixture
def server_menu(monkeypatch):
    """(names, callers): functions 1-3 are of the menu's file, 8 and 9 are not."""
    ids = P._MENU_IDS["menu_guild_build"][1]
    names, callers = {t: {1} for t in ids}, {}
    names["CREATE_CHANNEL"], callers[8] = {8}, [1, 2]
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: {1, 2, 3})
    monkeypatch.setattr(P, "_funcs_naming", lambda img, t: names[t])
    monkeypatch.setattr(P, "_call_sites", lambda img, f: callers.get(f, []))
    img = type("Img", (), {"func_of": staticmethod(lambda rva: (rva, rva + 1))})()
    return names, callers, lambda: P._menu_by_ids(img, "menu_guild_build")


def test_a_server_menu_with_helpers(server_menu):
    assert server_menu[2]() == 1


def test_a_helper_others_call_too_is_none(server_menu):
    names, callers, find = server_menu
    callers[8] = [1, 9]
    with pytest.raises(P.PatchError, match="CREATE_CHANNEL"):
        find()


def test_a_builder_names_most_items_itself(server_menu):
    names, callers, find = server_menu
    for t in names:
        names[t] = {8}
    with pytest.raises(P.PatchError, match="all its ids"):
        find()


# ---- where a menu item and a server menu record keep their parts

def part_setter(at, value, size=0x270):
    """fn(out, item, value) as Discord has one for each part."""
    write = {"word": b"\x66\x44\x89\x84\x02", "unless": b"\x41\x80\xf0\x01\x44\x88\x84\x02", "byte": b"\x44\x88\x84\x02", "two": b"\xc6\x84\x02"}[value]
    return (bytes.fromhex("56 4883ec20 4889ce 488b0a 4883e902 b801000000 480f43c1 4885c0 740d 4883f801 7510 b830000000 eb05 b820000000") +
            write + at.to_bytes(4, "little") + (b"\x02" if value == "two" else b"") + b"\x41\xb8" + size.to_bytes(4, "little")).ljust(0x80, b"\xcc")


ITEM_SETTERS = [(0x220, "word", 133), (0x226, "word", 140), (0x228, "word", 22), (0x231, "unless", 72), (0x23c, "byte", 31), (0x23c, "two", 41),
                (0x232, "byte", 1)]
FRESH = ["mov rax, rcx", "mov cl, 0xff", "mov byte ptr [rax + 0xf0], cl", "movups xmm0, xmmword ptr [rdx]", "movups xmmword ptr [rax + 0xd8], xmm0",
         "mov byte ptr [rax + 0x108], cl", "ret"]


def item_parts(monkeypatch, setters, fresh=FRESH):
    from types import SimpleNamespace as NS
    code = b"".join(part_setter(at, value) for at, value, _ in setters) + part_setter(0x1d8, "word", 0x220)
    lines = [NS(mnemonic=t.partition(" ")[0], op_str=t.partition(" ")[2]) for t in fresh]
    img = NS(data=code, secs={".text": NS(PointerToRawData=0, SizeOfRawData=len(code), VirtualAddress=0x1000)}, rva_to_off=lambda rva: 0,
             cs=NS(disasm=lambda raw, at: lines))
    monkeypatch.setattr(P, "_menu_grow", lambda img, builders: (0x9000, 0x270))
    monkeypatch.setattr(P, "_call_sites", lambda img, f: range(setters[(f - 0x1000) // 0x80][2]))
    monkeypatch.setattr(P, "sym_menu_item_new_inner", lambda img: 0x9100)
    monkeypatch.setattr(P, "_menu_ins", lambda img, f: [NS(mnemonic="call", op_str="0x9200")])
    return P._menu_item_parts(img)


def test_an_items_parts(monkeypatch):
    want = {"label": 0xf8, "id": 0x110, "icon": 0x240, "icon_2": 0x246, "disabled": 0x251, "danger": 0x25c}
    assert item_parts(monkeypatch, ITEM_SETTERS) == want
    del want["icon_2"]
    assert item_parts(monkeypatch, [s for s in ITEM_SETTERS if s[0] != 0x226]) == want


@pytest.mark.parametrize("setters, fresh", [
    ([s for s in ITEM_SETTERS if s[1] != "unless"], FRESH),
    ([s for s in ITEM_SETTERS if s[1] != "two"], FRESH),
    ([*ITEM_SETTERS, (0x23e, "two", 9), (0x23e, "byte", 9)], FRESH),             # two that could be the red
    ([*ITEM_SETTERS, (0x22a, "word", 90)], FRESH),                               # three icons
    ([(at, v, n // 10) for at, v, n in ITEM_SETTERS], FRESH),                    # hardly used
    (ITEM_SETTERS, but(FRESH, "mov byte ptr [rax + 0xf0], cl", "nop")),          # no id behind the label
])
def test_an_items_parts_that_arent_clear(monkeypatch, setters, fresh):
    with pytest.raises(P.PatchError, match="menu item parts"):
        item_parts(monkeypatch, setters, fresh)


NEW_RECORD = ["movups xmm0, xmmword ptr [rcx]", "movups xmmword ptr [rsi + 0x248], xmm0", "movups xmm0, xmmword ptr [rbp - 0x20]",
              "movups xmmword ptr [rsi + 0x230], xmm0"]
GREY = ["xor al, 1", "lea rdx, [rbp + 0x14d0]", "mov byte ptr [rdx + 0x534], al"]
RED = ["mov byte ptr [rdx + 0x541], 2"]
ICONS = ["mov word ptr [rdx + 0x526], di", "mov word ptr [rdx + 0x52a], di"]


def record_parts(monkeypatch, *others, new=NEW_RECORD, build=(*GREY, *RED)):
    code = {0x1000 * (k + 1): list(v) for k, v in enumerate((new, build, *others))}
    img = Image(*code.values())
    monkeypatch.setattr(P, "_menu_grow", lambda img, builders: (0x9000, 0x548))
    monkeypatch.setattr(P, "sym_menu_guild_item_new", lambda img: 0x1000)
    monkeypatch.setattr(P, "_menu_fn", lambda img, name: 0x2000)
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [at for at in code if at != 0x1000])
    monkeypatch.setattr(P, "_menu_ins", lambda img, f: list(img.disasm(*img.func_of(f))))
    return P._menu_record_parts(img)


def test_a_records_parts(monkeypatch):
    want = {"label": 0x248, "id": 0x230, "icon": 0x526, "disabled": 0x534, "danger": 0x541}
    one = "mov word ptr [rdx + 0x526], 0x18a"
    assert record_parts(monkeypatch, *[[*ICONS, *RED]] * 6, [one]) == {**want, "icon_2": 0x52a}
    assert record_parts(monkeypatch, *[[one]] * 6) == want                        # a build with one icon


@pytest.mark.parametrize("others, more", [
    ([ICONS] * 2, {}),
    ([ICONS] * 6, {"build": RED}),
    ([ICONS] * 6, {"build": GREY}),
    ([ICONS] * 6, {"new": NEW_RECORD[2:]}),
    ([ICONS] * 6 + [["mov word ptr [rdx + 0x52c], si", "mov word ptr [rdx + 0x530], si"]] * 5, {}),
])
def test_a_records_parts_that_arent_clear(monkeypatch, others, more):
    with pytest.raises(P.PatchError, match="menu record parts"):
        record_parts(monkeypatch, *others, **more)


def test_the_parts_of_known_sizes_stay_out_of_the_map(monkeypatch):
    monkeypatch.setattr(P, "_menu_grow", lambda img, builders: (0x9000, 0x4b0 if builders == ("menu_guild_build",) else 0x220))
    for name in ("menu_item_label", "menu_record_danger"):
        with pytest.raises(P.FieldDefault):
            P.DERIVED_FIELDS[name](type("Img", (), {})())


# ---- the user menu: its per-kind builder doesn't name builders.rs any more

U_KIND, U_ITEMS, U_BUILD, U_COLLECT, U_OTHER = 0x1000, 0x2000, 0x3000, 0x4000, 0x5000
CALLS_BACK = [f"call {U_ITEMS:#x}", f"call {U_COLLECT:#x}", "ret"]


def user_menu(monkeypatch, in_file, labelled=(U_KIND, U_OTHER), other=("ret",)):
    img = Image(CALLS_BACK, [f"call {U_KIND:#x}", f"call {U_OTHER:#x}", "ret"],
                ["lea rcx, [rbp + 0x10]", f"call {U_ITEMS:#x}", "lea rdx, [rbp + 0x10]", f"call {U_COLLECT:#x}", "ret"], ["ret"], other)
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [x.address for b, code in img.code.items() for x in img.disasm(b, b + len(code))
                                                          if (x.mnemonic, x.op_str) == ("call", hex(f))])
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: set(in_file))
    monkeypatch.setattr(P, "funcs_referencing", lambda img, text: [(f, None) for f in labelled])
    monkeypatch.setattr(P, "func_refs", lambda img, f: set())
    return P._user_menu_kinds_find(img)


@pytest.mark.parametrize("in_file", [{U_BUILD}, {U_KIND}, {U_KIND, U_BUILD}])
def test_the_user_menu_by_its_file_or_its_shape(monkeypatch, in_file):
    v = user_menu(monkeypatch, in_file)
    assert (v["kind"], v["items"], v["build"], v["collect"]) == (U_KIND, U_ITEMS, U_BUILD, U_COLLECT)


@pytest.mark.parametrize("more", [
    {"in_file": set()},                                                      # nothing of it is in builders.rs
    {"in_file": {U_OTHER}},                                                  # another function with the label is, and it is no such builder
    {"in_file": {U_BUILD}, "labelled": (U_OTHER,)},                          # the label is somewhere else only
    {"in_file": {U_BUILD}, "other": CALLS_BACK},                             # two have the shape
])
def test_a_user_menu_that_is_not_sure(monkeypatch, more):
    with pytest.raises(P.PatchError, match="user menu kinds"):
        user_menu(monkeypatch, **more)


# ---- the time of a message: one more argument, and the date is argument 18

T_OLD, T_NEW = 0x1000, 0x2000


def takes_texts(*arguments, frame=("push rbp", "push rsi", "sub rsp, 0x100", "lea rbp, [rsp + 0x80]")):   # entry rsp is rbp + 0x90
    return [*frame, *(line for n in arguments for line in (f"mov r8, qword ptr [rbp + {0x90 + 8 * n:#x}]", "movups xmm0, xmmword ptr [r8]",
                                                           "movaps xmmword ptr [rbp + 0x10], xmm0", "mov r8, qword ptr [r8 + 0x10]")), "ret"]


def time_build(monkeypatch, code, count=21):
    img = Image(["ret"], code)
    monkeypatch.setattr(P, "_time_text_funcs", lambda img: [T_OLD, T_NEW])
    monkeypatch.setattr(P, "_stack_args", lambda img, f: count if f == T_NEW else 16)
    return P.sym_header_time_build_21(img)


def test_the_time_with_21_arguments(monkeypatch):
    assert time_build(monkeypatch, takes_texts(10, 18)) == T_NEW
    with pytest.raises(P.Absent):
        time_build(monkeypatch, takes_texts(10, 17), 19)         # the older form


@pytest.mark.parametrize("texts, missing", [((10, 17), "18"), ((11, 18), "10"), ((), "10, 18")])
def test_a_time_whose_texts_moved_is_refused(monkeypatch, texts, missing):
    with pytest.raises(P.PatchError, match=rf"argument \[{missing}\]"):
        time_build(monkeypatch, takes_texts(*texts))
