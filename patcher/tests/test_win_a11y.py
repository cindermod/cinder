"""phxpatch._win_a11y on code made up here: where gpui's elements keep their name and role for screen readers (fields
a11y_label and a11y_role; runtime/ui/native_page.cpp writes there), in the shape of 2.0.102170 and canary 2.0.102244.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_win_a11y.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import struct

from test_win_text_input import FakeImage, P, refused, replaced

SET, OTHER_SET, WRITE = 0x1000, 0x1100, 0x2000
EID = 0x3c8
NAMES = ((0x13, 0xd0), (0xf, 0xe8), (0x10, 0x100), (0x19, 0x118))


def writer(img, at, names=NAMES, setter=SET):
    """Per name: cmp byte [rdi + off], 0xff; je over; mov dl, property; call set."""
    parts = []
    for prop, off in names:
        parts += [b"\x80\xbf" + struct.pack("<I", off) + b"\xff", b"\x74\x07", bytes([0xb2, prop]), ("call", setter)]
    img.code(at, parts + [b"\xc3"])


def prepaint(img, at, role=0x4f1, eid=EID, write=WRITE, none=0xff):
    """cmp byte [rdx + eid], 0xff; movzx eax, byte [rax + role]; cmp eax, 0xe; cmp eax, none; call write_a11y."""
    img.code(at, [b"\x80\xba" + struct.pack("<I", eid) + b"\xff", b"\x0f\xb6\x80" + struct.pack("<I", role), b"\x83\xf8\x0e",
                  b"\x3d" + struct.pack("<I", none), ("call", write), b"\xc3"])


def image(names=NAMES, prepaints=({}, {}), others=()):
    img = FakeImage()
    img.put(SET, b"\xc3")
    img.put(OTHER_SET, b"\xc3")
    writer(img, WRITE, names)
    for i, how in enumerate(prepaints):
        prepaint(img, 0x4000 + 0x100 * i, **how)
    for i, more in enumerate(others):
        writer(img, 0x5000 + 0x100 * i, more)
    return img, replaced(_win_element_id=lambda img: EID)


def test_the_name_and_the_role():
    # a caller that doesn't look at the element (a window's own node) has no role to read
    img, patch = image()
    img.code(0x4800, [("call", WRITE), b"\xc3"])
    with patch:
        assert P._win_a11y(img) == {"a11y_label": 0xe8, "a11y_role": 0x4f1}
        assert P.DERIVED_FIELDS["a11y_label"](img) == 0xe8 and P.DERIVED_FIELDS["a11y_role"](img) == 0x4f1


def test_other_layouts_are_refused():
    moved = NAMES[:3] + ((0x19, 0x120),)                        # not four SharedStrings in a row
    three = NAMES[:3]
    for how, said in (({"names": moved}, "write_a11y: expected 1, found 0"), ({"names": three}, "write_a11y: expected 1, found 0"),
                      ({"others": (tuple((p, o + 0x18) for p, o in NAMES),)}, "write_a11y: expected 1, found 2"),
                      ({"prepaints": ({}, {"role": 0x4f8})}, "a11y_role: expected 1, found 2"),
                      ({"prepaints": ({"eid": 0x3d0},) * 2}, "a11y_role: expected 1, found 0"),
                      ({"prepaints": ({"none": 0xfe},) * 2}, "a11y_role: expected 1, found 0"),
                      ({"prepaints": ({},)}, "read by 1 callers"),
                      ({"prepaints": ({"role": 0x3f0},) * 2}, "role 0x3f0")):
        img, patch = image(**how)
        with patch:
            assert said in (refused(P._win_a11y, img) or ""), how


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")
