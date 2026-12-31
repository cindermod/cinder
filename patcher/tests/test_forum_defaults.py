"""OverrideForumDefaults' finder (phxpatch._forum_defaults): which of a forum view resolver's three
calls are the layout and sort getters (phxpatch._forum_getter_pair). The real build is checked by
test_build_scans.py; these are the cases a build could bring.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_forum_defaults.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

LAYOUT, SORT, MATCH_ALL, BOTH, LAYOUT2 = 0x100, 0x200, 0x300, 0x400, 0x500
is_layout = {LAYOUT, BOTH, LAYOUT2}.__contains__
is_sort = {SORT, BOTH}.__contains__
pair = lambda calls: phxpatch._forum_getter_pair(calls, is_layout, is_sort)


def test_the_two_getters_in_any_order():
    assert pair([SORT, MATCH_ALL, LAYOUT]) == (LAYOUT, SORT)   # 2.0.101989's order
    assert pair([LAYOUT, SORT, MATCH_ALL]) == (LAYOUT, SORT)


def test_one_function_of_both_shapes_is_refused():
    # It would be both hooks' target.
    assert pair([BOTH, MATCH_ALL, MATCH_ALL]) is None
    assert pair([BOTH, SORT, MATCH_ALL]) is None
    assert pair([BOTH, LAYOUT, MATCH_ALL]) is None


def test_a_missing_or_doubled_getter_is_refused():
    assert pair([LAYOUT, MATCH_ALL, MATCH_ALL]) is None
    assert pair([SORT, MATCH_ALL, MATCH_ALL]) is None
    assert pair([LAYOUT, LAYOUT2, SORT]) is None


def test_the_resolvers_by_the_layout_getter():
    text = bytearray(0x600)
    for f in (LAYOUT, SORT, LAYOUT2):                       # cmp word ptr [rax + 0xbc], 0x10
        text[f + 9:f + 17] = bytes.fromhex("6683b8bc00000010")

    class Image:
        text_rva = 0

        def __init__(self):
            self._text_bytes = bytes(text)

        def func_of(self, rva):
            return rva & ~0xff, (rva & ~0xff) + (0x200 if rva & ~0xff == LAYOUT2 else 0x100)
    saved = phxpatch._callers
    phxpatch._callers = lambda img, f: {LAYOUT: {0x900, 0xa00}, LAYOUT2: {0xb00}, SORT: {0xc00}}[f]
    try:
        assert phxpatch._forum_resolvers(Image(), is_layout) == {0x900, 0xa00}      # not of another shape, nor a large one
    finally:
        phxpatch._callers = saved


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")
