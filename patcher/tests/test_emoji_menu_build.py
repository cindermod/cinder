"""phxpatch._emoji_build: the emoji menu's builder is taken only when exactly one function builds
the chain kind of that menu (both groups of its labels, and called from somewhere); with two it is
refused. The other kind, made of the server menu's records (2.0.101989), has its opener and click
closure found by _emoji_record_menu. Made-up addresses and code, no Discord files."""
import os
import struct
import sys
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

FAV, COPY = P._EMOJI_FAVORITE, P._EMOJI_COPY


def make_img(funcs, called, pattern=None, monkeypatch=None):
    """funcs: {function: labels it references}; called: functions with a call site."""
    strs = {t: 0x1000 + 0x40 * i for i, t in enumerate(FAV + COPY)}
    sites = {}
    for k, (f, labels) in enumerate(sorted(funcs.items())):
        for n, t in enumerate(labels):
            sites.setdefault(strs[t], []).append(f + 0x10 + n)

    class Img:
        def strings(self, t):
            return [strs[t]] if t in strs else []

        def refs(self, at):
            return sites.get(at, [])

        def func_of(self, site):
            for f in funcs:
                if f <= site < f + 0x100:
                    return f, f + 0x100
            raise P.PatchError("no function")
    monkeypatch.setattr(P, "_call_sites", lambda img, f: [0x99] if f in called else [])
    monkeypatch.setattr(P, "_jmp_sites", lambda img, f: [])

    def pat(img, name):
        if pattern is None:
            raise P.PatchError("no pattern")
        return [pattern]
    monkeypatch.setattr(P, "pattern_copies", pat)

    monkeypatch.setattr(P, "sym_menu_guild_item_new", lambda img: ITEM_NEW)
    monkeypatch.setattr(P, "_menu_ins", lambda img, f: [])
    return Img()


ALL = FAV + COPY


def test_one_builder(monkeypatch):
    # as on 2.0.101321: one builder, plus the message menu's two halves (one group each)
    img = make_img({0x5000: ALL, 0x7000: COPY, 0x8000: FAV}, {0x5000, 0x7000, 0x8000}, monkeypatch=monkeypatch)
    assert P._emoji_menu_builders(img) == [0x5000]
    assert P._emoji_build(img) == 0x5000


def test_one_builder_matching_its_pattern(monkeypatch):
    img = make_img({0x5000: ALL}, {0x5000}, pattern=0x5000, monkeypatch=monkeypatch)
    assert P._emoji_build(img) == 0x5000


def test_two_builders_refused(monkeypatch):
    # neither makes the server menu's records
    img = make_img({0x5000: ALL, 0x9000: ALL[1:]}, {0x5000, 0x9000}, monkeypatch=monkeypatch)
    with pytest.raises(P.Refused, match="built by 2 functions"):
        P._emoji_build(img)
    with pytest.raises(P.Refused):   # cached, and the same for the chain symbols
        P._chain_fns(img)


def test_pattern_on_another_function_refused(monkeypatch):
    img = make_img({0x5000: ALL}, {0x5000}, pattern=0x6000, monkeypatch=monkeypatch)
    with pytest.raises(P.Refused, match="pattern fits 0x6000"):
        P._emoji_build(img)


def test_uncalled_twin_left_out(monkeypatch):
    img = make_img({0x5000: ALL, 0x9000: ALL}, {0x5000}, monkeypatch=monkeypatch)
    assert P._emoji_build(img) == 0x5000


def test_only_the_halves_is_none(monkeypatch):
    img = make_img({0x7000: COPY, 0x8000: FAV}, {0x7000, 0x8000}, monkeypatch=monkeypatch)
    with pytest.raises(P.Refused, match="built by 0 functions"):
        P._emoji_build(img)


def test_one_of_a_group_is_not_enough(monkeypatch):
    img = make_img({0x5000: FAV[:1] + COPY}, {0x5000}, monkeypatch=monkeypatch)
    assert P._emoji_menu_builders(img) == []


# --- the kind made of the server menu's records

BASE = 0x140000000
BUILDER, OPEN, CLICK, STICKER_OPEN, STICKER_CLICK, CALLER, STICKER_CALLER = range(0x10000, 0x17000, 0x1000)
ITEM_NEW, VTABLE, STICKER_VTABLE, EMOJI_VIEW, STICKER_VIEW = 0x9000, 0x20100, 0x20200, 0x20300, 0x20400
IDS = ["movabs rcx, " + hex(int.from_bytes(t, "little")) for t in P._EMOJI_CLICK_IDS if len(t) == 8] + [
    "cmp dword ptr [rax], 0x79706f63"]


def code(f, lines):
    """Instructions four bytes apart, from "mnemonic operands"; "=name" lines name the next one's address."""
    out, named = [], {}
    for line in lines:
        if line.startswith("="):
            named[line[1:]] = f + 4 * len(out)
            continue
        m, _, ops = line.partition(" ")
        out.append(SimpleNamespace(mnemonic=m, op_str=ops, address=f + 4 * len(out), size=4))
    return out, named


def vt(f, k, vtable):
    """`lea rax, [rip + vtable]` as instruction k of f."""
    return f"lea rax, [rip + {vtable - (f + 4 * k + 4):#x}]"


def closure(f, view, ids=IDS):
    return [vt(f, 0, view), *ids]


def caller(opener, vec=0x160, url=0x1b0, at=0x78):
    return [f"cmp qword ptr [rbp + {url:#x}], -1", "setne r8b", "mov byte ptr [rbp + 0x204], 1",
            f"lea rcx, [rbp + {vec:#x}]", "lea rdx, [rbp + 0xd8]", "=site", f"call {BUILDER:#x}", "nop ",
            "jle 0x100", "lea r8, [rbp + 0xc0]", "mov qword ptr [r8], rdx", "call 0x500",
            f"mov rax, qword ptr [rbp + {vec + 0x10:#x}]", "lea r8, [rbp - 0x60]", "mov qword ptr [r8 + 0x10], rax",
            f"movups xmm0, xmmword ptr [rbp + {vec:#x}]", "movaps xmmword ptr [r8], xmm0",
            f"mov rax, qword ptr [rbp + {url + 0x10:#x}]", f"mov qword ptr [r8 + {at + 0x10:#x}], rax",
            f"movaps xmm0, xmmword ptr [rbp + {url:#x}]", f"movups xmmword ptr [r8 + {at:#x}], xmm0",
            f"call {opener:#x}", "ret "]


def record_img(monkeypatch, **change):
    """2.0.101989's new menu: the emoji and the sticker picker, each with a caller, an opener and a click closure."""
    funcs = {BUILDER: [f"call {ITEM_NEW:#x}", "ret "], CALLER: caller(OPEN), STICKER_CALLER: caller(STICKER_OPEN, at=0x60),
             OPEN: [vt(OPEN, 0, VTABLE), "ret "], STICKER_OPEN: [vt(STICKER_OPEN, 0, STICKER_VTABLE), "ret "],
             CLICK: closure(CLICK, EMOJI_VIEW), STICKER_CLICK: closure(STICKER_CLICK, STICKER_VIEW), 0x5000: ["call 0x500", "ret "]}
    funcs.update(change.pop("funcs", {}))
    img = make_img({0x5000: ALL, BUILDER: ALL}, {0x5000, BUILDER}, monkeypatch=monkeypatch, **change)
    made = {f: code(f, lines) for f, lines in funcs.items()}
    img.base, img.data = BASE, bytearray(0x1000)
    img.secs = {".rdata": SimpleNamespace(VirtualAddress=0x20000, SizeOfRawData=0x1000)}
    img.rva_to_off = lambda rva: rva - 0x20000
    for at, f in ((VTABLE, CLICK), (STICKER_VTABLE, STICKER_CLICK)):
        img.data[at - 0x20000:at - 0x20000 + 48] = struct.pack("<6Q", BASE + 0x700, 0x98, 8, BASE + 0x800, BASE + f, BASE + f)
    for at, name in ((EMOJI_VIEW, b"legacy_emoji::EmojiPickerView"), (STICKER_VIEW, b"sticker::StickerTab")):
        name = b"discord_desktop_expression_picker_view::" + name
        img.data[at - 0x20000:at - 0x20000 + len(name)] = name
    img.func_of = lambda rva: (rva & ~0xFFF, (rva & ~0xFFF) + 0x1000)
    monkeypatch.setattr(P, "sym_menu_guild_item_new", lambda img: ITEM_NEW)
    monkeypatch.setattr(P, "_menu_ins", lambda img, f: made[f][0])
    sites = [n["site"] for _, n in made.values() if "site" in n]
    monkeypatch.setattr(P, "_call_sites", lambda img, f: sites if f == BUILDER else [0x99] if f == 0x5000 else [])
    return img


def test_one_builder_of_each_kind(monkeypatch):
    img = record_img(monkeypatch)
    assert P._emoji_menu_builders(img) == [0x5000, BUILDER]
    assert P._emoji_build(img) == 0x5000
    assert P._emoji_record_menu(img) == {"open": OPEN, "click": CLICK}


def test_only_the_record_kind(monkeypatch):
    img = record_img(monkeypatch, funcs={0x5000: [f"call {ITEM_NEW:#x}"]})
    monkeypatch.setattr(P, "_emoji_menu_builders", lambda img: [BUILDER])
    with pytest.raises(P.Refused, match="chain is built by 0 functions"):
        P._emoji_build(img)
    assert P._emoji_record_menu(img)["open"] == OPEN


@pytest.mark.parametrize("builders", [[BUILDER], [0x5000], [0x5000, BUILDER]])
def test_refused_when_nothing_tells_the_kinds_apart(monkeypatch, builders):
    # without menu_guild_item_new, a record builder that is alone looked like the older kind
    img = record_img(monkeypatch)
    monkeypatch.setattr(P, "_emoji_menu_builders", lambda img: builders)

    def not_found(img):
        raise P.PatchError("menu_guild_item_new: no dominant record constructor")
    monkeypatch.setattr(P, "sym_menu_guild_item_new", not_found)
    for find in (P._emoji_build, P.sym_menu_emoji_build, P._chain_fns, P._emoji_record_menu):
        with pytest.raises(P.Refused, match="can't be told apart .*no dominant record constructor"):
            find(img)


def test_two_record_builders_refused(monkeypatch):
    img = record_img(monkeypatch, funcs={0x5000: [f"call {ITEM_NEW:#x}"]})
    with pytest.raises(P.Refused, match="2 functions make the emoji menu's records"):
        P._emoji_record_menu(img)


def test_no_record_kind_is_not_a_refusal(monkeypatch):
    img = make_img({0x5000: ALL}, {0x5000}, monkeypatch=monkeypatch)
    with pytest.raises(P.PatchError) as e:
        P._emoji_record_menu(img)
    assert not isinstance(e.value, P.Refused)


@pytest.mark.parametrize("lines", [
    caller(OPEN, at=0x80),                                                   # the URL elsewhere
    [x for x in caller(OPEN) if not x.startswith("setne")],                  # not asked whether there is a URL
    [x.replace("movaps xmmword ptr [r8], xmm0", "movaps xmmword ptr [r8 + 0x18], xmm0") for x in caller(OPEN)],   # the list elsewhere
    [x.replace("[rbp + 0x170]", "[rbp + 0x190]") for x in caller(OPEN)],     # another length
    [y for x in caller(OPEN) for y in ([x, "je 0x100"] if x.startswith("lea r8, [rbp - 0x60]") or x.endswith("[r8], xmm0") else [x])],
])
def test_other_arguments_refused(monkeypatch, lines):
    img = record_img(monkeypatch, funcs={CALLER: lines})
    with pytest.raises(P.Refused):
        P._emoji_record_menu(img)
    with pytest.raises(P.Refused):   # cached
        P._emoji_record_menu(img)


@pytest.mark.parametrize("missing", range(len(IDS)))
def test_click_closure_without_one_of_the_ids_refused(monkeypatch, missing):
    img = record_img(monkeypatch, funcs={CLICK: closure(CLICK, EMOJI_VIEW, IDS[:missing] + IDS[missing + 1:])})
    with pytest.raises(P.Refused, match="expected 1 emoji menu"):
        P._emoji_record_menu(img)


def test_closure_of_an_unknown_picker_refused(monkeypatch):
    img = record_img(monkeypatch, funcs={CLICK: closure(CLICK, 0x20500)})
    with pytest.raises(P.Refused, match="expected 1 emoji menu"):
        P._emoji_record_menu(img)


def test_two_emoji_menus_refused(monkeypatch):
    img = record_img(monkeypatch, funcs={STICKER_CLICK: closure(STICKER_CLICK, EMOJI_VIEW), STICKER_CALLER: caller(STICKER_OPEN)})
    with pytest.raises(P.Refused, match="expected 1 emoji menu"):
        P._emoji_record_menu(img)


# --- the Mac's finder (mac_symbols.py)

def mac_map(funcs, monkeypatch):
    """(rva or None, problems) for menu_emoji_build from build_map_image, with an image that has only these labels."""
    import macho
    import mac_symbols as mac
    import native_anchors
    img = make_img(funcs, set(), monkeypatch=monkeypatch)
    img.rva_to_off = lambda rva: rva
    img.data = bytes(0x10000)
    monkeypatch.setattr(native_anchors, "ANCHORS", {"menu_emoji_build": [{"refs": ["S:" + t for t in ALL], "need": 6}]})

    def nothing(*_):
        raise macho.MachOError("not in this image")
    for name in ("gateway_parsers", "crash_gate_branches", "rest_future", "rest_request", "tokio", "rust_dealloc", "bytes_static_clone"):
        monkeypatch.setattr(mac, name, nothing)
    m, problems = mac.build_map_image(img, "mac-1")
    return m["symbols"].get("menu_emoji_build", {}).get("rva"), [p for p in problems if p.startswith("menu_emoji_build")]


def test_mac_takes_the_only_builder(monkeypatch):
    assert mac_map({0x5000: ALL, 0x7000: COPY, 0x8000: FAV}, monkeypatch) == (0x5000, [])


def test_mac_refuses_two_builders(monkeypatch):
    # the rule fits the old one better, as on 2.0.101989
    rva, problems = mac_map({0x5000: ALL, 0x6000: FAV[:2] + COPY[:3]}, monkeypatch)
    assert rva is None and len(problems) == 1 and "built by 2 functions (0x5000, 0x6000), its rule fits 0x5000" in problems[0]


def test_mac_looks_for_the_same_labels():
    import mac_symbols as mac
    assert (mac.EMOJI_FAVORITE, mac.EMOJI_COPY) == (P._EMOJI_FAVORITE, P._EMOJI_COPY)
