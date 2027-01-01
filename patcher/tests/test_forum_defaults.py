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


class Ins:
    def __init__(self, line):
        self.mnemonic, _, self.op_str = line.partition(" ")


BODY, MENU, STEP, RESOLVER = 0x10000, 0x20000, 0x30000, 0x40000
GETTERS = {
    0x50000: ["cmp word ptr [rax + 0xbc], 0x10", "mov al, 2", "test byte ptr [rax + 0x8a], 0x40", "ret"],
    0x60000: ["test byte ptr [rax + 0x8a], 0x40", "cmp byte ptr [rcx + 0x69], 1", "and al, byte ptr [rcx + 0x68]", "ret"],
    0x70000: ["ret"],
}


def find(monkeypatch, **calls):
    """Which functions call which: body, menu and step; the resolver calls the three getters."""
    code = {BODY: calls.get("body", ()), MENU: calls.get("menu", ()), STEP: (RESOLVER,), RESOLVER: calls.get("resolver", tuple(GETTERS))}
    code = {**{f: [f"call {t:#x}" for t in to] + ["ret"] for f, to in code.items()}, **GETTERS}

    class Img:
        def func_of(self, f):
            return f, f + 0x80

        def disasm(self, b, e):
            return [Ins(x) for x in code[b]]
    monkeypatch.setattr(phxpatch, "funcs_referencing", lambda img, text: {(BODY, 0)} if text == "forum-grid" else set())
    monkeypatch.setattr(phxpatch, "_callees", lambda img, f: {int(x[5:], 16) for x in code[f] if x.startswith("call")})
    monkeypatch.setattr(phxpatch, "_location_funcs_any", lambda img, path: {MENU} if path.endswith("forums-view/src\\sort_menu.rs") else set())
    try:
        return phxpatch._forum_defaults(Img())
    except phxpatch.PatchError as e:
        return str(e)


def test_from_the_body_or_the_sort_menu(monkeypatch):
    found = {"resolver": RESOLVER, "layout": 0x50000, "sort": 0x60000}
    assert find(monkeypatch, body=(STEP,)) == found
    assert find(monkeypatch, menu=(RESOLVER,)) == found       # canary 2.0.102318
    assert "found []" in find(monkeypatch)
    assert "found []" in find(monkeypatch, menu=(RESOLVER,), resolver=(0x50000, 0x70000, 0x70000))


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            if "monkeypatch" not in v.__code__.co_varnames:
                v()
    print("ok")
