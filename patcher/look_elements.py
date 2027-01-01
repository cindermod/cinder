"""Discord's own elements for a person's look (runtime/ui/user_look.cpp): the Avatar with its decoration, the
picture that moves with a still one under it, and the DisplayName with its font, colours and effect.

The runtime writes fields into these structs, so a function alone is not enough: a layout counts as proven only
where the constructor is byte for byte the one it was read from, into_any moves that many bytes, and the code
that reads or sets the fields does it at the same offsets. The two sizes are the runtime's key to the offsets
(fields look_avatar_size and look_name_size). Anything else is refused, and Cinder draws its own still look.

Read on Windows 2.0.101989 and 2.0.102170 (Avatar 0x180, DisplayName 0x110), canary 2.0.102219 (0x1c0, 0x118) and
canary 2.0.102335 (0x1c8, 0x10118). Its DisplayName has 0x118 bytes as well but other places for its last fields, so
its key is the size with a 1 above it: a Cinder that knows only the first layout finds none for it.
phxpatch.py registers what is here; it hands itself in, so that neither module imports the other first.
"""
import struct

AVATAR = "mana_gpui::components::avatar::Avatar"
NAME = "discord_desktop_base::features_ui::display_name::DisplayName"
# The first 13 of mana's AvatarSize, in pixels: the runtime picks one by its place here
SIZES = struct.pack("<13f", 16, 20, 24, 32, 40, 44, 48, 56, 72, 80, 96, 120, 152)
# Discord's font for font_id 3 to 17 of display_name_styles, as its own code maps them
FONTS = bytes([1, 2, 0, 3, 4, 5, 0, 6, 0, 7, 8, 9, 10, 11, 12])

# {sizeof(Avatar): Avatar::new(out, name: SharedString)}: a leaf, so no .pdata entry names its start
AVATAR_NEW = {
    0x180: (
         "48 89 c8 48 c7 01 ff ff ff ff 48 c7 81 08 01 00 00 00 00 00 00 0f 10 02 0f 11 81 c0 00 00 00 48 8b 4a 10 48 "
         "89 88 d0 00 00 00 66 c7 80 7a 01 00 00 ff 03 48 c7 80 18 01 00 00 00 00 00 00 c6 40 70 ff c6 80 d8 00 00 00 "
         "ff c6 80 98 00 00 00 ff c6 80 f0 00 00 00 ff 66 c7 80 68 01 00 00 00 00 48 c7 40 20 ff ff ff ff 48 c7 40 40 "
         "ff ff ff ff 48 c7 80 28 01 00 00 00 00 00 00 48 c7 80 38 01 00 00 00 00 00 00 c7 80 58 01 00 00 00 00 00 00 "
         "c7 40 68 00 00 00 00 48 c7 80 6a 01 00 00 00 00 00 00 c7 80 64 01 00 00 00 00 80 3f 48 b9 00 00 00 00 02 02 "
         "02 02 48 89 88 72 01 00 00 c3"),
    0x1c0: (
         "48 89 c8 48 c7 01 ff ff ff ff 48 c7 81 48 01 00 00 00 00 00 00 0f 10 02 0f 11 81 e8 00 00 00 48 8b 4a 10 48 "
         "89 88 f8 00 00 00 66 c7 80 ba 01 00 00 ff 03 48 c7 80 58 01 00 00 00 00 00 00 48 c7 40 68 00 00 00 00 48 c7 "
         "40 70 08 00 00 00 48 c7 40 78 00 00 00 00 c6 80 98 00 00 00 ff c6 80 00 01 00 00 ff c6 80 c0 00 00 00 ff c6 "
         "80 18 01 00 00 ff c6 80 30 01 00 00 ff 66 c7 80 a8 01 00 00 00 00 48 c7 40 20 ff ff ff ff 48 c7 40 40 ff ff "
         "ff ff 48 c7 80 68 01 00 00 00 00 00 00 48 c7 80 78 01 00 00 00 00 00 00 48 c7 80 88 00 00 00 00 00 00 00 c7 "
         "80 90 00 00 00 00 00 00 00 c7 80 98 01 00 00 00 00 00 00 c7 80 80 00 00 00 00 00 00 00 48 c7 80 aa 01 00 00 "
         "00 00 00 00 c7 80 a4 01 00 00 00 00 80 3f 48 b9 00 00 00 00 02 02 02 02 48 89 88 b2 01 00 00 c3"),
    0x1c8: (
         "48 89 c8 48 c7 01 ff ff ff ff 48 c7 81 50 01 00 00 00 00 00 00 0f 10 02 0f 11 81 f0 00 00 00 48 8b 4a 10 48 "
         "89 88 00 01 00 00 66 c7 80 c2 01 00 00 ff 03 48 c7 80 60 01 00 00 00 00 00 00 48 c7 40 68 00 00 00 00 48 c7 "
         "40 70 08 00 00 00 48 c7 40 78 00 00 00 00 c6 80 a0 00 00 00 ff c6 80 08 01 00 00 ff c6 80 c8 00 00 00 ff c6 "
         "80 20 01 00 00 ff c6 80 38 01 00 00 ff 66 c7 80 b0 01 00 00 00 00 48 c7 40 20 ff ff ff ff 48 c7 40 40 ff ff "
         "ff ff 48 c7 80 70 01 00 00 00 00 00 00 48 c7 80 80 01 00 00 00 00 00 00 48 c7 80 90 00 00 00 00 00 00 00 c7 "
         "80 98 00 00 00 00 00 00 00 c7 80 a0 01 00 00 00 00 00 00 c7 80 80 00 00 00 00 00 00 00 48 c7 80 b2 01 00 00 "
         "00 00 00 00 c7 80 88 00 00 00 00 00 00 00 c7 80 ac 01 00 00 00 00 80 3f 48 b9 00 00 00 00 02 02 02 02 48 89 "
         "88 ba 01 00 00 c3"),
}
AVATAR_SCALE = {0x180: 0x17b, 0x1c0: 0x1bb, 0x1c8: 0x1c3}   # the size's place in SIZES; the runtime has the same offsets
# Avatar::decoration (+0x20) and Avatar::moving decoration (+0x40, its flag at +0x60), both out of line
AVATAR_SETTERS = (
    (
         "55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe ff ff ff 4c 89 45 f0 48 89 ce 48 8d 42 20 48 89 45 f8 48 89 "
         "55 e8 83 7a 20 ff 74 0a 48 8b 4d f8 e8 ?? ?? ?? ?? 90 48 8b 45 f0 0f 10 00 0f 10 48 10 48 8b 45 f8 0f 11 48 "
         "10 0f 11 00 41 b8 {size} 48 89 f1 48 8b 55 e8 e8 ?? ?? ?? ?? 48 89 f0 48 83 c4 48 5e 5d c3"),
    (
         "55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe ff ff ff 44 88 4d ff 4c 89 45 e8 48 89 ce 48 8d 42 40 48 89 "
         "45 f0 48 89 55 e0 83 7a 40 ff 74 0a 48 8b 4d f0 e8 ?? ?? ?? ?? 90 48 8b 45 e8 0f 10 00 0f 10 48 10 48 8b 45 "
         "f0 0f 11 48 10 0f 11 00 48 8b 55 e0 0f b6 45 ff 88 42 60 41 b8 {size} 48 89 f1 e8 ?? ?? ?? ?? 48 89 f0 48 83 "
         "c4 48 5e 5d c3"),
)
# Avatar::id, which Discord's profile sets as well: where it lies, its setter, and the render that asks for it. Only
# with an id do the pictures get one each, and only then does gpui count their frames.
AVATAR_ID = {0x180: 0x70, 0x1c0: 0x98, 0x1c8: 0xa0}
AVATAR_ID_SETTER = {
    0x180: (
         "55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe ff ff ff 4c 89 45 f0 48 89 ce 48 8d 42 70 48 89 45 f8 48 89 "
         "55 e8 80 7a 70 ff 74 0a 48 8b 4d f8 e8 ?? ?? ?? ?? 90 48 8b 55 f0 48 8b 42 20 48 8b 4d f8 48 89 41 20 0f 10 "
         "02 0f 10 4a 10 0f 11 49 10 0f 11 01 41 b8 80 01 00 00 48 89 f1 48 8b 55 e8 e8 ?? ?? ?? ?? 48 89 f0 48 83 c4 "
         "48 5e 5d c3"),
    0x1c0: (
         "55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe ff ff ff 4c 89 45 f0 48 89 ce 48 8d 82 98 00 00 00 48 89 45 "
         "f8 48 89 55 e8 80 ba 98 00 00 00 ff 74 0a 48 8b 4d f8 e8 ?? ?? ?? ?? 90 48 8b 55 f0 48 8b 42 20 48 8b 4d f8 "
         "48 89 41 20 0f 10 02 0f 10 4a 10 0f 11 49 10 0f 11 01 41 b8 c0 01 00 00 48 89 f1 48 8b 55 e8 e8 ?? ?? ?? ?? "
         "48 89 f0 48 83 c4 48 5e 5d c3"),

    0x1c8: (
         "55 56 48 83 ec 48 48 8d 6c 24 40 48 c7 45 00 fe ff ff ff 4c 89 45 f0 48 89 ce 48 8d 82 a0 00 00 00 48 89 45 "
         "f8 48 89 55 e8 80 ba a0 00 00 00 ff 74 0a 48 8b 4d f8 e8 ?? ?? ?? ?? 90 48 8b 55 f0 48 8b 42 20 48 8b 4d f8 "
         "48 89 41 20 0f 10 02 0f 10 4a 10 0f 11 49 10 0f 11 01 41 b8 c8 01 00 00 48 89 f1 48 8b 55 e8 e8 ?? ?? ?? ?? "
         "48 89 f0 48 83 c4 48 5e 5d c3"),
}
# "is there a moving decoration, and which kind of id": cmp [avatar+0x40], -1; movzx eax, [avatar+id]; jne
AVATAR_ID_READ = {0x180: "83 79 40 ff 0f b6 41 70 75", 0x1c0: "83 79 40 ff 0f b6 81 98 00 00 00 75",
                  0x1c8: "83 79 40 ff 0f b6 81 a0 00 00 00 75"}

# (out, still: &str, moving: Option<&str>, size: f32) -> (ImageSource, Option<ImageSource>)
PICTURES = (
         "56 48 83 ec 40 48 89 ce 48 8b 44 24 70 f3 0f 10 44 24 78 48 8d 0d ?? ?? ?? ?? 48 89 4c 24 30 f3 0f 11 44 24 "
         "28 48 89 44 24 20 48 89 f1 e8 ?? ?? ?? ?? 48 89 f0 48 83 c4 40 5e c3")
# what its body writes: the still source at +0 and the moving one, whose placeholder is the still one, at +0x20
PICTURES_OUT = bytes.fromhex("0f 11 4e 10 0f 11 06 48 89 46 20 0f 28 45 f0 0f 11 46 28 48 8b 45 00 48 89 46 38")

# {the layout's key, its low half sizeof(DisplayName): DisplayName::new(out, id: ElementId, name: SharedString)}, a leaf as well
NAME_NEW = {
    0x110: (
         "48 89 c8 49 8b 48 10 48 89 88 b8 00 00 00 41 0f 10 00 0f 11 80 a8 00 00 00 0f 10 02 0f 10 4a 10 0f 11 80 80 "
         "00 00 00 0f 11 88 90 00 00 00 48 8b 4a 20 48 89 88 a0 00 00 00 66 c7 80 fc 00 00 00 13 00 31 c9 88 88 fe 00 "
         "00 00 88 88 09 01 00 00 48 89 48 10 48 c7 40 18 04 00 00 00 48 89 48 20 66 c7 80 07 01 00 00 01 00 66 89 88 "
         "ff 00 00 00 89 48 60 c7 80 f8 00 00 00 00 00 80 3f 89 48 68 89 48 70 89 48 78 88 88 01 01 00 00 48 c7 c2 ff "
         "ff ff ff 48 89 50 28 48 89 50 48 c7 80 02 01 00 00 00 01 00 00 88 88 06 01 00 00 48 89 08 48 89 88 c0 00 00 "
         "00 89 88 e0 00 00 00 66 89 88 f4 00 00 00 c3"),
    0x118: (
         "48 89 c8 49 8b 48 10 48 89 88 c0 00 00 00 41 0f 10 00 0f 11 80 b0 00 00 00 0f 10 02 0f 10 4a 10 0f 11 80 88 "
         "00 00 00 0f 11 88 98 00 00 00 48 8b 4a 20 48 89 88 a8 00 00 00 66 c7 80 04 01 00 00 13 00 31 c9 88 88 06 01 "
         "00 00 88 88 11 01 00 00 48 89 48 10 48 c7 40 18 04 00 00 00 48 89 48 20 66 c7 80 0f 01 00 00 01 00 66 89 88 "
         "07 01 00 00 89 48 60 c7 80 00 01 00 00 00 00 80 3f 89 48 68 89 48 70 89 48 78 88 88 09 01 00 00 48 c7 c2 ff "
         "ff ff ff 48 89 50 28 48 89 50 48 c7 80 0a 01 00 00 00 01 00 00 88 88 0e 01 00 00 48 89 08 48 89 88 c8 00 00 "
         "00 89 88 80 00 00 00 89 88 e8 00 00 00 66 89 88 fc 00 00 00 c3"),
    0x10118: (
         "48 89 c8 49 8b 48 10 48 89 88 c0 00 00 00 41 0f 10 00 0f 11 80 b0 00 00 00 0f 10 02 0f 10 4a 10 0f 11 80 88 "
         "00 00 00 0f 11 88 98 00 00 00 48 8b 4a 20 48 89 88 a8 00 00 00 66 c7 80 04 01 00 00 13 00 31 c9 88 88 06 01 "
         "00 00 66 89 88 12 01 00 00 48 89 48 10 48 c7 40 18 04 00 00 00 48 89 48 20 c6 80 10 01 00 00 01 66 89 88 07 "
         "01 00 00 89 48 60 c7 80 00 01 00 00 00 00 80 3f 89 48 68 89 48 70 89 48 78 88 88 09 01 00 00 48 c7 c2 ff ff "
         "ff ff 48 89 50 28 48 89 50 48 66 c7 80 0a 01 00 00 00 01 48 89 08 48 89 88 c8 00 00 00 89 88 80 00 00 00 89 "
         "88 e8 00 00 00 66 89 88 fc 00 00 00 88 88 11 01 00 00 89 88 0c 01 00 00 c3"),
}
# DisplayName's render: {size: (font, animate, effect, weight)}, and size and line height (+0x78, +0x70) on every one
NAME_FIELDS = {0x110: (0x109, 0x107, 0x108, 0xf4), 0x118: (0x111, 0x10f, 0x110, 0xfc), 0x10118: (0x113, 0x110, 0x112, 0xfc)}
# how far its reads go, and the one of the size there: mov r14d, [name + 0x78]; movss xmm7, [name + 0x7c]
NAME_READS = {0x110: (0x1a0, "44 8b 70 78 f3 0f 10 78 7c"), 0x118: (0x1a0, "44 8b 70 78 f3 0f 10 78 7c"),
              0x10118: (0x300, "44 8b 72 78 f3 0f 10 7a 7c")}


def _le(n):
    return n.to_bytes(4, "little")


def _hex(raw):
    return " ".join(f"{b:02x}" for b in raw)


def _bytes(img, rva, n):
    at = img.rva_to_off(rva)
    return bytes(img.data[at:at + n])


def _one(P, hits, what):
    hits = sorted(set(hits))
    if len(hits) != 1:
        raise P.Refused(f"{what}: {len(hits)} functions instead of 1")
    return hits[0]


def _into_any(P, img, name, sizes, what):
    """(the T::into_any(out, self, &Location) of the element type called `name`, sizeof(T)): the small function
    that puts the type's name and its length into the element, after it moved the whole T there, and then hands that
    on to be boxed: two calls. Canary 2.0.102335 has one of the Avatar that leaves the whole element in `out` instead,
    which has no room for it in Cinder."""
    hits = {}
    for at in img.strings(name):
        for ref in img.refs(at):
            try:
                f, e = img.func_of(ref)
            except P.PatchError:
                continue
            if e - f > 0x100:
                continue
            code = img.disasm(f, e)
            if not any(x.mnemonic == "mov" and x.op_str.startswith("qword ptr [") and x.op_str.endswith(f"], {len(name):#x}") for x in code):
                continue
            if sum(x.mnemonic == "call" for x in code) != 2:
                continue
            moved = [int(x.op_str[5:], 0) for x in code if x.mnemonic == "mov" and x.op_str.startswith("r8d, 0x")]
            hits[f] = moved[0] if len(moved) == 1 else None
    f = _one(P, hits, what)
    if hits[f] not in {s & 0xffff for s in sizes}:
        raise P.Refused(f"{what}: this build's layout is not known ({hits[f] or 0:#x} bytes)")
    return f, hits[f]


def _avatar(P, img):
    into, size = _into_any(P, img, AVATAR, AVATAR_NEW, "look_avatar_into_any")
    new = _one(P, P.find_pattern(img, AVATAR_NEW[size], leaf=True), "look_avatar_new")
    for i, setter in enumerate(AVATAR_SETTERS):
        if not P.find_pattern(img, setter.format(size=_hex(_le(size)))):
            raise P.Refused(f"look_avatar_new: no code sets decoration {i} where Cinder would")
    if not P.find_pattern(img, AVATAR_ID_SETTER[size]):
        raise P.Refused("look_avatar_new: no code sets the id where Cinder would")
    # the render: a size past the 13 named ones gets no status, and the sizes come from the table
    marks = P.find_pattern(img, "80 ba " + _hex(_le(AVATAR_SCALE[size])) + " 0d", leaf=True)
    render = _one(P, [img.func_of(m)[0] for m in marks], "look_avatar_new: the render")
    tables = {P.rip_target(x) for x in img.disasm(render, render + 0x300) if x.mnemonic == "lea" and "rip" in x.op_str}
    if not tables & set(_data(img, SIZES)):
        raise P.Refused("look_avatar_new: the render has other sizes")
    if _bytes(img, render, img.func_of(render)[1] - render).count(bytes.fromhex(AVATAR_ID_READ[size])) != 1:
        raise P.Refused("look_avatar_new: the render has the id elsewhere")
    return {"look_avatar_new": new, "look_avatar_into_any": into, "size": size}


def _data(img, raw):
    """RVAs of these bytes in .rdata."""
    img.strings("mana_gpui")   # reads the section once
    blob, start, out, i = img._rdata_blob, img.secs[".rdata"].VirtualAddress, [], -1
    while (i := blob.find(raw, i + 1)) >= 0:
        out.append(start + i)
    return out


def _pictures(P, img):
    f = _one(P, P.find_pattern(img, PICTURES), "look_pictures")
    body = _one(P, [t for x in img.disasm(f, img.func_of(f)[1]) if x.mnemonic == "call" and (t := P.call_target(img, x.address))], "look_pictures: its body")
    b, e = img.func_of(body)
    if b != body or e - b > 0x400 or _bytes(img, b, e - b).count(PICTURES_OUT) != 1:
        raise P.Refused("look_pictures: its body writes something else")
    return f


def _name(P, img):
    into, size = _into_any(P, img, NAME, NAME_NEW, "look_name_into_any")
    found = [(at, key) for key in NAME_NEW if key & 0xffff == size for at in P.find_pattern(img, NAME_NEW[key], leaf=True)]
    new, key = _one(P, found, "look_name_new")
    font, animate, effect, weight = NAME_FIELDS[key]
    far, size_read = NAME_READS[key]
    reads = [img.func_of(m) + (m,) for m in P.find_pattern(img, f"8a 98 {_hex(_le(font))} 8a 88 {_hex(_le(animate))}", leaf=True)]
    m = _one(P, [r[2] for r in reads], "look_name_new: the render")
    code = _bytes(img, m, far)
    for what, need in (("effect", b"\x8a\x88" + _le(effect)), ("weight", b"\x66\x83\xb8" + _le(weight) + b"\x01"),
                       ("size", bytes.fromhex(size_read)), ("line height", b"\x44\x8b\x70\x70\xf3\x0f\x10\x70\x74")):
        if need not in code:
            raise P.Refused(f"look_name_new: the render reads the {what} elsewhere")
    if not _data(img, FONTS):
        raise P.Refused("look_name_new: Discord numbers its fonts another way")
    return {"look_name_new": new, "look_name_into_any": into, "size": key}


def _once(P, make):
    """make(P, img), worked out once per image; a refusal is kept as well."""
    key = "_look" + make.__name__

    def get(img):
        if key not in img.__dict__:
            try:
                img.__dict__[key] = make(P, img)
            except P.PatchError as e:
                # Refused: no anchor rule stands in for a layout that is not proven
                img.__dict__[key] = e if isinstance(e, P.Refused) else P.Refused(str(e))
        if isinstance(img.__dict__[key], P.PatchError):
            raise img.__dict__[key]
        return img.__dict__[key]
    return get


def register(P):
    """Adds the five symbols and the two sizes to phxpatch's lists."""
    avatar, pictures, name = _once(P, _avatar), _once(P, _pictures), _once(P, _name)
    P.SYMBOLS += [
        ("look_avatar_new", lambda img: avatar(img)["look_avatar_new"], "discord.exe"),
        ("look_avatar_into_any", lambda img: avatar(img)["look_avatar_into_any"], "discord.exe"),
        ("look_pictures", pictures, "discord.exe"),
        ("look_name_new", lambda img: name(img)["look_name_new"], "discord.exe"),
        ("look_name_into_any", lambda img: name(img)["look_name_into_any"], "discord.exe"),
    ]
    P.DERIVED_FIELDS["look_avatar_size"] = lambda img: avatar(img)["size"]
    P.DERIVED_FIELDS["look_name_size"] = lambda img: name(img)["size"]
