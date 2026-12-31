"""The Windows text field finders (runtime/ui/native_page.cpp's search box and text options):
phxpatch._win_text_input, sym_ui_text_input_placeholder, sym_ui_child_text_input and
sym_ui_field_state_new.

On code made up here, in the shape of canary 2.0.102155, where Leyline's TextInput grew from 0x310
to 0x328 bytes at its end:
- TextInput's size is taken only when it is a proven one and TextInput::new still clones the entity
  to +0x298 and sets the placeholder at +0x1d8 to None; another size, or a moved field, is refused,
  and the map's field ui_text_input_size is then 0 (text fields off), never left out.
- The placeholder setter is the one that stores at +0x1d8 and moves a TextInput of that size.
- Div::child::<TextInput> is the copy that calls Div::child::<AnyElement>'s push; of identical copies the
  most called is taken, a copy with another push is not, and different code is refused.
- App::new::<FieldState>: a closure with one of its calls through a pointer is not taken for the
  plain one (it was, when only direct calls counted). Of the closures with the fewest calls, those
  of the constructor called most (FieldState::new) are taken, not the most called closure; without
  a clear lead (3 times the next constructor's callers), or with different code, it is refused. That
  constructor must be a wrapper passing its builder the flag 0, as FieldState::new does; the other
  wrapper passes 1, and a flag set in another way is refused.
The real builds are covered by test_build_scans.py.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_win_text_input.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import contextlib, os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import numpy as np  # noqa: E402
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

FIELD_STATE = "mana_gpui::field_state::FieldState"
NAME = 0xF000                         # where the made-up type name sits (strings/refs below)
RET = 0xE000                          # a function that only returns (every other callee)


def call(at, target):
    return b"\xe8" + struct.pack("<i", target - (at + 5))


class FakeImage:
    """Just enough of phxpatch.Image: .text is all of data at rva 0; functions as given."""
    is_elf = False

    def __init__(self, size=0x10000):
        self.data = bytearray(b"\xcc" * size)
        self.funcs = []
        self.named = {}
        self.text_rva = self.text_off = self.base = 0
        self._funcs = None
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.put(RET, b"\xc3")

    def put(self, at, code):
        self.data[at:at + len(code)] = code
        self.funcs.append((at, at + len(code)))
        return at

    def code(self, at, parts):
        """Lay out parts (bytes, or ("call", target)) from at; a function."""
        out = bytearray()
        for p in parts:
            out += call(at + len(out), p[1]) if isinstance(p, tuple) else p
        return self.put(at, bytes(out))

    @property
    def text(self):
        return np.frombuffer(bytes(self.data), dtype=np.uint8)

    def _build_funcs(self):
        f = sorted(self.funcs)
        self._funcs = (np.array([b for b, _ in f], dtype=np.int64), np.array([e for _, e in f], dtype=np.int64))

    def rva_to_off(self, rva):
        return rva

    def func_of(self, rva):
        for b, e in self.funcs:
            if b <= rva < e:
                return b, e
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(bytes(self.data[beg:end]), beg))

    def strings(self, text):
        return [NAME] if text in self.named else []

    def refs(self, rva):
        return [site for name, site in self.named.items()] if rva == NAME else []


@contextlib.contextmanager
def replaced(**fns):
    saved = {k: getattr(P, k) for k in fns}
    for k, v in fns.items():
        setattr(P, k, v)
    try:
        yield
    finally:
        for k, v in saved.items():
            setattr(P, k, v)


def refused(fn, *args):
    try:
        fn(*args)
    except P.PatchError as e:
        return str(e)
    return ""


# ---------------------------------------------------------------- TextInput's size and layout

NEW, TI_ANY = 0x1000, 0x1200


def text_input(size=0x328, entity=0x298, placeholder=0x1d8):
    img = FakeImage()
    img.code(NEW, [bytes.fromhex("56" "4883ec20" "4889ce"),                       # push rsi; sub rsp; mov rsi, rcx
                   b"\x48\x81\xc1" + struct.pack("<I", entity), ("call", RET),   # add rcx, entity; call clone
                   bytes.fromhex("c786f800000000000000"),                         # mov dword [rsi + 0xf8], 0
                   b"\xc6\x86" + struct.pack("<I", placeholder) + b"\xff",        # mov byte [rsi + ph], 0xff
                   bytes.fromhex("4889f0" "4883c420" "5e" "c3")])
    img.put(TI_ANY, b"\xc3")
    return img, replaced(pattern_copies=lambda img, name: [NEW],
                         _win_type_into_any=lambda img, name, what: (TI_ANY, size))


def test_proven_sizes_are_taken():
    for size in (0x310, 0x328):
        img, patch = text_input(size)
        with patch:
            assert P._win_text_input(img) == {"into_any": TI_ANY, "size": size}


def test_unproven_size_is_refused():
    img, patch = text_input(0x340)
    with patch:
        assert "0x340 bytes" in refused(P._win_text_input, img)


def test_the_map_says_0_when_not_proven():
    # never left out: a map without the field is read as an older one, of 0x310 bytes
    assert P.DERIVED_FIELDS["ui_text_input_size"] is P._win_text_input_size
    for size, field in ((0x328, 0x328), (0x340, 0)):
        img, patch = text_input(size)
        with patch:
            assert P.DERIVED_FIELDS["ui_text_input_size"](img) == field
    img, patch = text_input(placeholder=0x1f0)
    with patch:
        assert P._win_text_input_size(img) == 0


def test_moved_placeholder_is_refused():
    img, patch = text_input(placeholder=0x1f0)
    with patch:
        assert "placeholder" in refused(P._win_text_input, img)


def test_moved_entity_is_refused():
    img, patch = text_input(entity=0x2b0)
    with patch:
        assert "entity" in refused(P._win_text_input, img)


def test_placeholder_setter_moves_that_size():
    setter = 0x2000
    img, patch = text_input(0x328)
    img.code(setter, [bytes.fromhex("4889c8" "488d8ad8010000"),                 # mov rax, rcx; lea rcx, [rdx + 0x1d8]
                      bytes.fromhex("41b828030000"), ("call", RET), b"\xc3"])   # mov r8d, 0x328; call memcpy
    with patch:
        assert P.sym_ui_text_input_placeholder(img) == setter
    img, patch = text_input(0x310)                                              # 0x310 does not fit this setter
    img.code(setter, [bytes.fromhex("4889c8" "488d8ad8010000" "41b828030000"), ("call", RET), b"\xc3"])
    with patch:
        assert "expected 1 setter, found 0" in refused(P.sym_ui_text_input_placeholder, img)


# ---------------------------------------------------------------- Div::child::<TextInput>

CHILD_ANY, PUSH, OTHER_PUSH, MEMCPY = 0x3100, 0x3200, 0x3300, 0x3400


def child(img, at, push, extra=b""):
    return img.code(at, [("call", TI_ANY), ("call", push), extra,
                         bytes.fromhex("41b888000000"), ("call", MEMCPY), b"\xc3"])   # mov r8d, 0x88; memcpy


def callers(img, at, target, n):
    for i in range(n):
        img.code(at + 0x10 * i, [("call", target), b"\xc3"])


def div_children(copies):
    """copies: [(address, push, callers, extra code)]."""
    img = FakeImage()
    img.put(TI_ANY, b"\xc3")
    for f in (PUSH, OTHER_PUSH, MEMCPY):
        img.put(f, b"\xc3")
    img.code(CHILD_ANY, [("call", RET), ("call", PUSH), ("call", MEMCPY), b"\xc3"])
    for i, (at, push, n, extra) in enumerate(copies):
        child(img, at, push, extra)
        callers(img, 0x8000 + 0x400 * i, at, n)
    return img, replaced(_win_text_input=lambda img: {"into_any": TI_ANY, "size": 0x328},
                         pattern_copies=lambda img, name: {"ui_child_any": [CHILD_ANY]}[name])


def test_most_called_identical_copy_with_the_push():
    img, patch = div_children([(0x4000, PUSH, 1, b""), (0x5000, PUSH, 3, b""), (0x6000, OTHER_PUSH, 5, b"")])
    with patch:
        assert P.sym_ui_child_text_input(img) == 0x5000


def test_no_copy_with_the_push():
    img, patch = div_children([(0x6000, OTHER_PUSH, 5, b"")])
    with patch:
        assert "<AnyElement>'s push" in refused(P.sym_ui_child_text_input, img)


def test_different_copies_are_refused():
    img, patch = div_children([(0x4000, PUSH, 1, b""), (0x5000, PUSH, 3, bytes.fromhex("4831c0"))])  # xor rax, rax
    with patch:
        assert "different" in refused(P.sym_ui_child_text_input, img)


# ---------------------------------------------------------------- App::new::<FieldState>

HELPER, CTOR_A, CTOR_B, BUILDER = 0x1000, 0x7000, 0x7100, 0x7400
FLAG_0, FLAG_1 = bytes.fromhex("31d2"), bytes.fromhex("b201")       # xor edx, edx; mov dl, 1


def wrapper(img, at, flag):
    """A constructor in the shape of FieldState::new: passes the flag in rdx to the builder."""
    img.code(at, [bytes.fromhex("56" "4883ec20" "4d89c1" "4989d0" "4889ce") + flag, ("call", BUILDER),
                  bytes.fromhex("4889f0" "4883c420" "5e" "c3")])


def closure(img, at, ctor, extra=b""):
    """A 0x150-byte App::new::<FieldState> closure with 11 calls: the helper, its constructor (None: one
    through a pointer, `call [rip + x]`) and 9 others."""
    parts = [("call", HELPER), ("call", ctor) if ctor else b"\xff\x15" + struct.pack("<i", 0x100), extra]
    parts += [("call", RET)] * 9
    code = bytearray()
    for p in parts + [b"\xc3"]:
        code += call(at + len(code), p[1]) if isinstance(p, tuple) else p
    img.put(at, bytes(code) + b"\x90" * (0x150 - len(code)))


def field_states(closures, ctor_callers=(), flags=(FLAG_0, FLAG_1)):
    """closures: [(address, constructor, callers, extra code)]; ctor_callers: [(constructor, more callers)];
    flags: how CTOR_A and CTOR_B set theirs."""
    img = FakeImage()
    img.put(HELPER, bytes.fromhex("488d05") + struct.pack("<i", NAME - (HELPER + 7)) + b"\x90" * 0x58 + b"\xc3")
    img.named[FIELD_STATE] = HELPER
    img.put(BUILDER, b"\xc3")
    for f, flag in zip((CTOR_A, CTOR_B), flags):
        wrapper(img, f, flag)
    for i, (at, ctor, n, extra) in enumerate(closures):
        closure(img, at, ctor, extra)
        callers(img, 0x8000 + 0x200 * i, at, n)
    for i, (ctor, n) in enumerate(ctor_callers):
        callers(img, 0xb000 + 0x400 * i, ctor, n)
    return img, replaced(_stack_args=lambda img, f: 4)


def test_closure_with_an_indirect_call_is_not_the_plain_one():
    # the indirect one makes 10 direct calls and was taken when only those counted
    img, patch = field_states([(0x2000, None, 1, b""), (0x3000, CTOR_A, 3, b"")])
    with patch:
        assert P.sym_ui_field_state_new(img) == 0x3000


def test_the_closure_of_the_most_called_constructor():
    # B's closure has more callers, but A is called 9 times (FieldState::new), B twice
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x2400, CTOR_A, 4, b""), (0x3000, CTOR_B, 5, b"")],
                              [(CTOR_A, 7), (CTOR_B, 1)])
    with patch:
        assert P.sym_ui_field_state_new(img) == 0x2400


def test_constructors_without_a_clear_lead_are_refused():
    # 5 callers against 3: not 3 times the next, so which is FieldState::new is not clear
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 3, b"")], [(CTOR_A, 4), (CTOR_B, 2)])
    with patch:
        assert "no clear FieldState::new" in refused(P.sym_ui_field_state_new, img)


def test_different_closures_of_one_constructor_are_refused():
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x2400, CTOR_A, 4, bytes.fromhex("31c0")),   # xor eax, eax
                               (0x3000, CTOR_B, 1, b"")], [(CTOR_A, 7)])
    with patch:
        assert "different code" in refused(P.sym_ui_field_state_new, img)


def test_closures_with_their_own_copy_of_a_constant():
    # canary 2.0.102307: each loads its own copy of the 16-byte TypeId, with something else behind it
    def load(at, constant):                                                    # movups xmm0, [rip + x], after the two calls
        return b"\x0f\x10\x05" + struct.pack("<i", constant - (at + 10 + 7))
    typeid = bytes(range(1, 17))
    for second, found in ((typeid, 0x2400), (typeid[:15] + b"\x99", None), (b"\x99" + typeid[1:], None)):
        img, patch = field_states([(0x2000, CTOR_A, 3, load(0x2000, 0xf200)), (0x2400, CTOR_A, 4, load(0x2400, 0xf300)),
                                   (0x3000, CTOR_B, 1, b"")],
                                  [(CTOR_A, 7)])
        img.put(0xf200, typeid + b"\x11" * 8)
        img.put(0xf300, second + b"\x22" * 8)
        with patch, replaced(same_code=lambda img, rvas: False):              # it also looks at what is behind
            if found:
                assert P.sym_ui_field_state_new(img) == found
            else:
                assert "different code" in refused(P.sym_ui_field_state_new, img)


def test_only_the_other_constructor_is_refused():
    # FieldState::new's closures aren't there (or not found): the one left passes 1, however many callers
    img, patch = field_states([(0x2000, CTOR_B, 3, b""), (0x2400, CTOR_B, 4, b""), (0x3000, None, 5, b"")])
    with patch:
        assert "passes 1, FieldState::new passes 0" in refused(P.sym_ui_field_state_new, img)


def test_the_flag_decides_with_both_constructors():
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 4, b"")], [(CTOR_A, 7)])
    with patch:
        assert P.sym_ui_field_state_new(img) == 0x2000
    # the same with the flags the other way round: the most called constructor passes 1
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 4, b"")], [(CTOR_A, 7)], (FLAG_1, FLAG_0))
    with patch:
        assert "passes 1" in refused(P.sym_ui_field_state_new, img)


def test_a_flag_set_another_way_is_refused():
    for flag, said in ((bytes.fromhex("0fb6d0"), "sets its flag with `movzx edx, al`"),   # movzx edx, al
                       (bytes.fromhex("30d2"), "sets its flag with `xor dl, dl`"),
                       (bytes.fromhex("4889c2"), "sets its flag with `mov rdx, rax`"),
                       (b"", "passes no flag")):
        img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 1, b"")], [(CTOR_A, 7)], (flag, FLAG_1))
        with patch:
            assert said in (refused(P.sym_ui_field_state_new, img) or ""), flag.hex()



def test_the_field_of_several_lines():
    # the same closure with the constructor that passes 1; one that does more is not taken, however many call it
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x2400, CTOR_B, 1, b""), (0x2800, CTOR_B, 2, b""),
                               (0x3000, CTOR_B, 5, bytes.fromhex("4831c0"))], [(CTOR_A, 30)])
    with patch:
        assert P.sym_ui_field_state_new(img) == 0x2000
        assert P.sym_ui_field_state_new_multi(img) == 0x2800


def test_no_plain_field_of_several_lines_is_refused():
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 5, bytes.fromhex("4831c0"))], [(CTOR_A, 30)])
    with patch:
        assert "no closure is ui_field_state_new" in refused(P.sym_ui_field_state_new_multi, img)
    # both constructors pass 0: none makes a field of several lines
    img, patch = field_states([(0x2000, CTOR_A, 3, b""), (0x3000, CTOR_B, 1, b"")], [(CTOR_A, 30)], (FLAG_0, FLAG_0))
    with patch:
        assert "constructor that passes 1" in refused(P.sym_ui_field_state_new_multi, img)


# ---------------------------------------------------------------- TextArea, the box of several lines

AREA_NEW, AREA_ANY = 0x1000, 0x1200


def text_area(size=0x1b0, entity=0x148, placeholder=0x110, rows=(b"\xc6\x86\x98\x01\x00\x00\x00", b"\xc6\x86\x9a\x01\x00\x00\x00")):
    """TextArea::new as on 2.0.102170; rows: mov byte [rsi + 0x198], 0 and the same at 0x19a."""
    img = FakeImage()
    img.code(AREA_NEW, [bytes.fromhex("56" "4883ec20" "4889ce"), b"\x48\x81\xc1" + struct.pack("<I", entity), ("call", RET),
                        b"\xc6\x86" + struct.pack("<I", placeholder) + b"\xff", *rows, bytes.fromhex("4889f0" "4883c420" "5e" "c3")])
    img.put(AREA_ANY, b"\xc3")
    return img, replaced(_win_type_into_any=lambda img, name, what: (AREA_ANY, size))


def test_the_box_of_several_lines():
    img, patch = text_area()
    with patch:
        assert P._win_text_area(img) == {"into_any": AREA_ANY, "new": AREA_NEW, "size": 0x1b0, "placeholder": 0x110, "rows": 0x198}


NEWER: dict = dict(size=0x1c0, entity=0x150, placeholder=0x118, rows=(b"\xc6\x86\xa0\x01\x00\x00\x00", b"\xc6\x86\xa2\x01\x00\x00\x00"))


def test_the_box_of_several_lines_since_canary_102307():
    img, patch = text_area(**NEWER)
    with patch:
        assert P._win_text_area(img) == {"into_any": AREA_ANY, "new": AREA_NEW, "size": 0x1c0, "placeholder": 0x118, "rows": 0x1a0}
        assert P.DERIVED_FIELDS["ui_text_area_rows"](img) == 0x1a0
    # each size only with its own places
    for part, old in (("size", 0x1b0), ("entity", 0x148), ("placeholder", 0x110)):
        img, patch = text_area(**{**NEWER, part: old})
        with patch:
            assert "found 0" in refused(P._win_text_area, img), part


def test_a_box_of_another_layout_is_refused():
    both = b"\xc7\x86\x98\x01\x00\x00\x00\x00\x00\x00"               # mov dword [rsi + 0x198], 0: no Option<u8> pairs
    for (img, patch), said in ((text_area(size=0x1b8), "0x1b8 bytes"), (text_area(entity=0x150), "found 0"),
                               (text_area(placeholder=0x118), "found 0"), (text_area(rows=(both,)), "found 0"),
                               (text_area(rows=()), "found 0")):
        with patch:
            assert said in refused(P._win_text_area, img), said


def test_the_placeholder_of_the_box_of_several_lines():
    code = [bytes.fromhex("4889c8" "488d8a10010000" "41b8b0010000"), ("call", RET), b"\xc3"]   # lea rcx, [rdx + 0x110]; 0x1b0
    img, patch = text_area()
    for at, n in ((0x2000, 1), (0x2100, 3), (0x2200, 0)):
        img.code(at, code if n else [b"\x90"] + code)                    # the last: other code, but nothing calls it
        callers(img, 0x8000 + 0x10 * at // 0x100 * 0x10, at, n)
    # cleanup code of something else, which has a value at 0x110 and one at 0x1b0
    img.code(0x2300, [bytes.fromhex("4889c8" "4883b9b0010000ff" "488d8a10010000"), ("call", RET), b"\xc3"])
    callers(img, 0x9000, 0x2300, 6)
    with patch:
        assert P.sym_ui_text_area_placeholder(img) == 0x2100
    img, patch = text_area()
    for i, at in enumerate((0x2000, 0x2100)):
        img.code(at, [b"\x90"] * i + code)
        callers(img, 0x8000 + 0x400 * i, at, 1)
    with patch:
        assert "not copies of one" in refused(P.sym_ui_text_area_placeholder, img)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
