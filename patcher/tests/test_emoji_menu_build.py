"""phxpatch._emoji_build: the emoji menu's builder is taken only when exactly one function builds
that menu (both groups of its labels, and called from somewhere). With two, as on 2.0.101989 (the
old chain builder and a new one the picker uses), it is refused. Made-up addresses, no Discord files."""
import os
import sys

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
    # as on 2.0.101989: the old chain builder and the new one, both called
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
