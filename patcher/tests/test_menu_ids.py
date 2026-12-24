"""phxpatch._menu_by_ids and _menu_fn: the server, group DM and channel menu builders by their source file
and item ids. Exactly one function of the file referencing every id is taken; two are refused; none
leaves it to the reference rules, and those naming another function than the ids is refused.
Made-up addresses and code, no Discord files."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import phxpatch as P  # noqa: E402

GUILD = "menu_guild_build"
GDM = "menu_gdm_build"
CHANNEL = "menu_channel_build"


def make_img(monkeypatch, refs, located, pattern=None, anchor=None, uncovered=()):
    """refs: {function: ids it references}; located: functions with a Location of the menu's file;
    uncovered: ids also referenced from a site no function covers."""
    ids = sorted({t for v in refs.values() for t in v} | set(uncovered))
    strs = {t: 0x1000 + 0x40 * i for i, t in enumerate(ids)}
    sites = {}
    for f, names in sorted(refs.items()):
        for n, t in enumerate(names):
            sites.setdefault(strs[t], []).append(f + 0x10 + n)
    for t in uncovered:
        sites.setdefault(strs[t], []).append(0xdead0000)

    class Img:
        def strings(self, t):
            return [strs[t]] if t in strs else []

        def refs(self, at):
            return sites.get(at, [])

        def func_of(self, site):
            for f in refs:
                if f <= site < f + 0x100:
                    return f, f + 0x100
            raise P.PatchError("no function")

    def pat(img, name):
        if pattern is None:
            raise P.PatchError("no pattern")
        return [pattern]
    monkeypatch.setattr(P, "pattern_copies", pat)
    monkeypatch.setattr(P, "_location_funcs_any", lambda img, path: set(located))
    calls = []

    def anch(img, name):
        calls.append(name)
        return (anchor, None) if anchor is not None else (None, "best scores 1, needs 2")
    monkeypatch.setattr(P, "_anchor", anch)
    img = Img()
    img.anchor_calls = calls
    return img


def ids(name):
    return P._MENU_IDS[name][1]


@pytest.mark.parametrize("name", [GUILD, GDM, CHANNEL])
def test_one_function_with_all_ids(monkeypatch, name):
    # the builder, a click handler of the same file with some of the ids, and another file's menu with all
    some = ids(name)[:2]
    img = make_img(monkeypatch, {0x5000: ids(name), 0x6000: some, 0x7000: ids(name)}, {0x5000, 0x6000})
    assert P._menu_by_ids(img, name) == 0x5000
    assert P._menu_fn(img, name) == 0x5000


def test_two_functions_with_all_ids_refused(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD), 0x6000: ids(GUILD)}, {0x5000, 0x6000})
    with pytest.raises(P.Refused, match="2 functions of its file"):
        P._menu_by_ids(img, GUILD)
    with pytest.raises(P.Refused):
        P._menu_fn(img, GUILD)
    assert img.anchor_calls == []   # no reference rule stands in


def test_one_id_missing_is_not_found(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GDM)[:-1]}, {0x5000})
    with pytest.raises(P.PatchError, match=repr(ids(GDM)[-1])) as e:
        P._menu_by_ids(img, GDM)
    assert not isinstance(e.value, P.Refused)


def test_all_ids_outside_the_file_are_not_found(monkeypatch):
    img = make_img(monkeypatch, {0x7000: ids(GUILD)}, {0x5000})
    with pytest.raises(P.PatchError, match="references all its ids") as e:
        P._menu_by_ids(img, GUILD)
    assert not isinstance(e.value, P.Refused)


def test_no_function_of_the_file(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD)}, set())
    with pytest.raises(P.PatchError, match="no function has a Location of guild_menu.rs"):
        P._menu_by_ids(img, GUILD)


def test_sites_no_function_covers_are_skipped(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GDM)}, {0x5000}, uncovered=ids(GDM)[:1])
    assert P._menu_by_ids(img, GDM) == 0x5000


def test_pattern_first(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD)}, {0x5000}, pattern=0x9000)
    assert P._menu_fn(img, GUILD) == 0x9000
    assert img.anchor_calls == []


def test_ids_and_anchors_agree(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD)}, {0x5000}, anchor=0x5000)
    assert P._menu_fn(img, GUILD) == 0x5000


def test_ids_and_anchors_disagree_refused(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD)}, {0x5000}, anchor=0x8000)
    with pytest.raises(P.Refused, match="ids name 0x5000, its anchor rules 0x8000"):
        P._menu_fn(img, GUILD)


def test_no_ids_leaves_it_to_the_anchors(monkeypatch):
    # as before the ids: the reference rules alone
    img = make_img(monkeypatch, {0x5000: ids(GDM)[:1]}, {0x5000}, anchor=0x8000)
    assert P._menu_fn(img, GDM) == 0x8000


def test_nothing_found(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GDM)[:1]}, {0x5000})
    with pytest.raises(P.PatchError, match="ids: .*anchors: best scores 1, needs 2") as e:
        P._menu_fn(img, GDM)
    assert not isinstance(e.value, P.Refused)


def test_other_menus_take_no_ids(monkeypatch):
    img = make_img(monkeypatch, {0x5000: ids(GUILD)}, {0x5000}, anchor=0x8000)
    assert P._menu_fn(img, "menu_user_build") == 0x8000


@pytest.mark.parametrize("name", [GUILD, GDM, CHANNEL])
def test_symbol_falls_back_to_the_ids(monkeypatch, name):
    img = make_img(monkeypatch, {0x5000: ids(name)}, {0x5000})
    assert P.NATIVE_FALLBACKS[name](img) == 0x5000
