"""The finders of Discord's Avatar and DisplayName (patcher/look_elements.py), on small images made up here from the
finders' own patterns: both known layouts are found, and everything that is only nearly right is refused, each
element by itself. No Discord files."""
import os
import re
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import look_elements as L  # noqa: E402
import phxpatch as P  # noqa: E402

# into_any of both types: moves the struct, then stores the type's name and length
INTO_ANY = {L.AVATAR: (
    "56 48 81 ec 00 05 00 00 48 89 ce 48 8d 8c 24 50 03 00 00 41 b8 {size} e8 ?? ?? ?? ?? c7 84 24 e0 04 00 00 00 "
    "00 00 00 48 c7 44 24 30 02 00 00 00 0f 57 c0 0f 11 84 24 e8 04 00 00 48 c7 44 24 20 00 00 00 00 c6 84 24 f8 "
    "04 00 00 00 48 c7 84 24 b0 02 00 00 02 00 00 00 48 8d 05 ?? ?? ?? ?? 48 89 84 24 d0 04 00 00 48 c7 84 24 d8 "
    "04 00 00 25 00 00 00 48 8d 54 24 20 48 89 f1 e8 ?? ?? ?? ?? 48 89 f0 48 81 c4 00 05 00 00 5e c3 "
), L.NAME: (
    "56 57 48 81 ec 98 04 00 00 48 89 ce 48 8d 7c 24 38 41 b8 {size} 48 89 f9 e8 ?? ?? ?? ?? c7 87 40 04 00 00 00 "
    "00 00 00 b8 02 00 00 00 48 89 87 10 01 00 00 0f 57 c0 0f 11 87 48 04 00 00 48 c7 47 f0 00 00 00 00 c6 87 58 "
    "04 00 00 00 48 89 87 90 03 00 00 48 8d 05 ?? ?? ?? ?? 48 89 87 30 04 00 00 48 c7 87 38 04 00 00 3c 00 00 00 "
    "48 8d 54 24 28 48 89 f1 e8 ?? ?? ?? ?? 48 89 f0 48 81 c4 98 04 00 00 5f 5e c3 "
)}
TEXT, RDATA, END = 0x1000, 0x9000, 0xa000
OLD, NEW, NEWER = (0x180, 0x110), (0x1c0, 0x118), (0x1c8, 0x10118)


class Sec:
    VirtualAddress = RDATA


class Img:
    """An image whose offsets are its RVAs: code from TEXT on, .rdata from RDATA on."""
    is_elf, base, text_rva = False, 0x140000000, TEXT

    def __init__(self):
        from capstone import CS_ARCH_X86, CS_MODE_64, Cs
        self.data, self.secs, self.cs = bytearray(END), {".rdata": Sec}, Cs(CS_ARCH_X86, CS_MODE_64)
        self.at, self.rat, self.starts, self.ends = TEXT, RDATA + 16, [], []

    def func(self, code, listed=True, targets=()):
        """Puts code there; each run of ?? is the distance to the next of targets (0: nothing)."""
        targets, start, out = list(targets), self.at, bytearray()
        for m in re.finditer(r"(?:\?\? ?){4}|[0-9a-f]{2}", code):
            if m[0][0] != "?":
                out.append(int(m[0], 16))
                continue
            t = targets.pop(0) if targets else 0
            out += (t - (start + len(out) + 4) if t else 0).to_bytes(4, "little", signed=True)
        self.data[start:start + len(out)] = out
        if listed:
            self.starts.append(start)
            self.ends.append(start + len(out))
        self.at = (start + len(out) + 31) & ~15
        return start

    def rodata(self, raw):
        at = self.rat
        self.data[at:at + len(raw)] = raw
        self.rat = (at + len(raw) + 15) & ~15
        return at

    def done(self):
        self.text = np.frombuffer(bytes(self.data[TEXT:RDATA]), np.uint8)
        self._rdata_blob = bytes(self.data[RDATA:END])
        self._funcs = (np.array(self.starts), np.array(self.ends))
        return self

    def strings(self, text):
        return [RDATA + m.start() for m in re.finditer(re.escape(text.encode()), self._rdata_blob)]

    def func_of(self, rva):
        for b, e in zip(self.starts, self.ends):
            if b <= rva < e:
                return b, e
        raise P.PatchError("no function")

    def disasm(self, beg, end):
        return list(self.cs.disasm(bytes(self.data[beg:end]), beg))

    def refs(self, rva):
        return [x.address for b, e in zip(self.starts, self.ends) for x in self.disasm(b, e) if x.mnemonic == "lea" and P.rip_target(x) == rva]

    def rva_to_off(self, rva):
        return rva


def make(sizes=OLD, **other):
    """An image with every function; other: {part: its code instead}, None leaves it out, a list puts all of them there."""
    img, (avatar, name) = Img(), sizes
    le = lambda n: L._hex(L._le(n))  # noqa: E731
    table, font_table = img.rodata(other.get("table", L.SIZES)), img.rodata(other.get("fonts", L.FONTS))
    names = {n: img.rodata(n.encode() + b"Next") for n in (L.AVATAR, L.NAME)}
    font, animate, effect, weight = L.NAME_FIELDS[name]
    parts = {
        "avatar_any": (INTO_ANY[L.AVATAR].format(size=le(avatar)), True, (0, names[L.AVATAR])),
        "avatar_new": (L.AVATAR_NEW[avatar], False, ()),
        "still": (L.AVATAR_SETTERS[0].format(size=le(avatar)), True, ()),
        "moving": (L.AVATAR_SETTERS[1].format(size=le(avatar)), True, ()),
        "id": (L.AVATAR_ID_SETTER[avatar], True, ()),
        "avatar_render": (f"55 80 ba {le(L.AVATAR_SCALE[avatar])} 0d 48 8d 05 ?? ?? ?? ?? {L.AVATAR_ID_READ[avatar]} 00 5d c3", True, (table,)),
        "name_any": (INTO_ANY[L.NAME].format(size=le(name & 0xffff)), True, (0, names[L.NAME])),
        "name_new": (L.NAME_NEW[name], False, ()),
        "name_render": (f"55 8a 98 {le(font)} 8a 88 {le(animate)} 8a 88 {le(effect)} 66 83 b8 {le(weight)} 01 "
                        f"{L.NAME_READS[name][1]} 44 8b 70 70 f3 0f 10 70 74 5d c3", True, ()),
        "pictures_body": ("55 " + L._hex(L.PICTURES_OUT) + " 5d c3", True, ()),
    }
    at = {"fonts": font_table}
    for part, (code, listed, targets) in parts.items():
        given = other.get(part, code)
        for c in given if isinstance(given, list) else [given] if given else []:
            at[part] = img.func(c, listed, targets)
    for _ in range(other.get("pictures", 1)):
        at["pictures"] = img.func(L.PICTURES, True, (at.get("callback", TEXT), at["pictures_body"]))
    return img.done(), at


SYMBOLS = {n: f for n, f, _ in P.SYMBOLS if n.startswith("look_")}


def found(img):
    """{name: its address, or None when it was refused}, with the two sizes."""
    out = {}
    for n, f in [*SYMBOLS.items(), *((n, f) for n, f in P.DERIVED_FIELDS.items() if n.startswith("look_"))]:
        try:
            out[n] = f(img)
        except P.Refused:   # nothing weaker: another PatchError would let the anchor rules look
            out[n] = None
    return out


AVATAR = {"look_avatar_new", "look_avatar_into_any", "look_avatar_size"}
NAME = {"look_name_new", "look_name_into_any", "look_name_size"}


@pytest.mark.parametrize("sizes", [OLD, NEW, NEWER])
def test_every_layout_is_found(sizes):
    img, at = make(sizes)
    assert found(img) == {
        "look_avatar_new": at["avatar_new"], "look_avatar_into_any": at["avatar_any"], "look_pictures": at["pictures"],
        "look_name_new": at["name_new"], "look_name_into_any": at["name_any"], "look_avatar_size": sizes[0], "look_name_size": sizes[1]}


# The Avatar's other into_any on 2.0.102335: it moves the struct and names it in `out`, and boxes nothing
IN_PLACE = ("56 48 83 ec 20 48 89 ce 48 81 c1 40 03 00 00 41 b8 {size} e8 ?? ?? ?? ?? 48 8d 05 ?? ?? ?? ?? 48 89 86 08 05 "
            "00 00 48 c7 86 10 05 00 00 25 00 00 00 48 89 f0 48 83 c4 20 5e c3").format(size="c8 01 00 00")


def test_the_element_that_is_not_boxed():
    boxed = INTO_ANY[L.AVATAR].format(size="c8 01 00 00")
    img, at = make(NEWER, avatar_any=[IN_PLACE, boxed])
    assert found(img)["look_avatar_into_any"] == at["avatar_any"]
    img, _ = make(NEWER, avatar_any=IN_PLACE)
    assert found(img)["look_avatar_into_any"] is None


def test_the_two_names_of_one_size():
    img, _ = make(NEWER, name_new=[L.NAME_NEW[0x118], L.NAME_NEW[0x10118]])
    assert found(img)["look_name_new"] is None
    img, _ = make(NEW, name_new=L.NAME_NEW[0x10118])              # the render of the one, the constructor of the other
    assert found(img)["look_name_size"] is None


def twice(code):
    return [code, code]


def le(n):
    return L._hex(L._le(n))


OTHER_SETTER = L.AVATAR_SETTERS[1].format(size=le(0x180)).replace("88 42 60", "88 42 68")
RENDER = "55 80 ba {} 0d 48 8d 05 ?? ?? ?? ?? 83 79 40 ff 0f b6 41 70 75 00 5d c3"
NAME_RENDER = ("55 8a 98 09 01 00 00 8a 88 07 01 00 00 8a 88 {effect} 66 83 b8 {weight} 01 "
               "44 8b 70 78 f3 0f 10 78 7c 44 8b 70 {line} f3 0f 10 70 74 5d c3")
GOOD = {"effect": le(0x108), "weight": le(0xf4), "line": "70"}

WRONG = [
    ("no constructor", {"avatar_new": None}, AVATAR),
    ("the constructor of the other layout", {"avatar_new": L.AVATAR_NEW[0x1c0]}, AVATAR),
    ("one field of the constructor elsewhere", {"avatar_new": L.AVATAR_NEW[0x180].replace("66 c7 80 7a 01", "66 c7 80 7c 01")}, AVATAR),
    ("two constructors", {"avatar_new": twice(L.AVATAR_NEW[0x180])}, AVATAR),
    ("an Avatar of an unknown size", {"avatar_any": INTO_ANY[L.AVATAR].format(size=le(0x188))}, AVATAR),
    ("two into_any", {"avatar_any": twice(INTO_ANY[L.AVATAR].format(size=le(0x180)))}, AVATAR),
    ("no into_any", {"avatar_any": None}, AVATAR),
    ("the name with another length", {"avatar_any": INTO_ANY[L.AVATAR].format(size=le(0x180)).replace("25 00 00 00", "2c 00 00 00")}, AVATAR),
    ("nothing sets the still decoration", {"still": None}, AVATAR),
    ("the moving decoration's flag elsewhere", {"moving": OTHER_SETTER}, AVATAR),
    ("the render reads the size elsewhere", {"avatar_render": RENDER.format(le(0x17c))}, AVATAR),
    ("nothing sets the id", {"id": None}, AVATAR),
    ("the id's setter of the other layout", {"id": L.AVATAR_ID_SETTER[0x1c0]}, AVATAR),
    ("the id set elsewhere", {"id": L.AVATAR_ID_SETTER[0x180].replace("48 8d 42 70", "48 8d 42 78")}, AVATAR),
    ("the render reads the id elsewhere", {"avatar_render": RENDER.format(le(0x17b)).replace("0f b6 41 70", "0f b6 41 78")}, AVATAR),
    ("two renders", {"avatar_render": twice(RENDER.format(le(0x17b)))}, AVATAR),
    ("other avatar sizes", {"table": L.SIZES[4:] + L.SIZES[:4]}, AVATAR),
    ("no picture helper", {"pictures": 0}, {"look_pictures"}),
    ("two picture helpers", {"pictures": 2}, {"look_pictures"}),
    ("the picture helper writes the moving one elsewhere", {"pictures_body": "55 " + L._hex(L.PICTURES_OUT).replace("48 89 46 20", "48 89 46 28") + " 5d c3"}, {"look_pictures"}),
    ("the name's constructor of the other layout", {"name_new": L.NAME_NEW[0x118]}, NAME),
    ("two name constructors", {"name_new": twice(L.NAME_NEW[0x110])}, NAME),
    ("a DisplayName of an unknown size", {"name_any": INTO_ANY[L.NAME].format(size=le(0x120))}, NAME),
    ("no name render", {"name_render": None}, NAME),
    ("two name renders", {"name_render": twice(NAME_RENDER.format(**GOOD))}, NAME),
    ("the effect elsewhere", {"name_render": NAME_RENDER.format(**GOOD | {"effect": le(0x10a)})}, NAME),
    ("the weight elsewhere", {"name_render": NAME_RENDER.format(**GOOD | {"weight": le(0xf8)})}, NAME),
    ("the line height elsewhere", {"name_render": NAME_RENDER.format(**GOOD | {"line": "68"})}, NAME),
    ("fonts numbered another way", {"fonts": L.FONTS[::-1]}, NAME),
]


def test_the_parts_that_are_replaced_are_right_before():
    img, at = make(avatar_render=RENDER.format(le(0x17b)), name_render=NAME_RENDER.format(**GOOD))
    assert None not in found(img).values()


@pytest.mark.parametrize("what, other, lost", WRONG, ids=[w[0] for w in WRONG])
def test_nearly_right_is_refused_and_takes_nothing_else_along(what, other, lost):
    img, _ = make(**other)
    assert {n for n, at in found(img).items() if at is None} == lost


def test_an_image_without_any_of_it():
    assert set(found(Img().done()).values()) == {None}


def test_the_runtime_knows_the_same_layouts():
    header = open(os.path.join(os.path.dirname(L.__file__), "..", "runtime", "ui", "user_look_layout.h"), encoding="utf-8").read()

    def inside(pattern):
        m = re.search(pattern, header, re.S)
        assert m, pattern
        return m[1]

    def rows(name):
        body = inside(name + r"\[\] = \{(.*?)\};")
        return {r[0]: r[1:] for r in (tuple(int(n, 16) for n in re.findall(r"0x[0-9a-f]+", row)) for row in re.findall(r"\{(.*?)\}", body))}
    assert rows("kAvatars") == {size: (at, L.AVATAR_ID[size]) for size, at in L.AVATAR_SCALE.items()}
    # kNames: weight, loops, animate, effect, font; NAME_FIELDS: font, animate, effect, weight
    assert {s: (r[4], r[2], r[3], r[0]) for s, r in rows("kNames").items()} == L.NAME_FIELDS
    assert set(L.AVATAR_NEW) == set(L.AVATAR_SCALE) == set(L.AVATAR_ID) == set(L.AVATAR_ID_SETTER) == set(L.AVATAR_ID_READ) and set(L.NAME_NEW) == set(L.NAME_FIELDS) == set(L.NAME_READS)
    sizes = [int(n) for n in inside(r"kSizes\[\] = \{(.*?)\}").split(",")]
    assert L.SIZES == L.struct.pack("<13f", *sizes)
    assert L.FONTS == bytes(int(n) for n in inside(r"kFonts\[\] = \{(.*?)\}").split(","))
