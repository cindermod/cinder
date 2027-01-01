"""Why a symbol isn't in a map (patcher/map_notes.py, a map's not_in_this_build), and who reads it. Made-up maps
in memory: no Discord files, no network, no key.  python -m pytest tools/test_mapwords.py"""
import base64
import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapshape  # noqa: E402  (also puts patcher/ on sys.path)
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import map_notes  # noqa: E402
import mapapply  # noqa: E402
import mapimpact  # noqa: E402

AT = {"rva": "0x1f00", "head": "90" * 16}
SYSTEMS = {"win": "x64", "linux": "x64", "osx": "arm64", "ios": "arm64"}


def a_map(symbols=(), fields=(), missing=(), platform="win", **over):
    return {"format": 1, "discord": {"build": "2.0.1", "platform": platform, "arch": SYSTEMS[platform], "channel": "stable"}, "cinder_min": "0.39.0",
            "files": {}, "edits": [], "symbols": dict.fromkeys(symbols, AT), "fields": dict.fromkeys(fields, 8), "missing": list(missing),
            "made": 5, "signature": None, **over}


def split(m):
    m = map_notes.explain(m)
    return m["missing"], m.get("not_in_this_build", {})


def test_every_name_in_the_table_is_one_cinder_knows():
    """A replacement that no finder looks for, or that the runtime doesn't name, would never count or be a lie."""
    said = mapshape.runtime_names()
    for (platform, _), table in map_notes.INSTEAD.items():
        declared = set(cinder_symbols.declared(mapapply.FINDERS[platform]))
        for name, choices in table.items():
            assert name in declared and choices, name
            for n in (n for names in choices for n in names):
                if n.startswith("#"):
                    assert n[1:] in said and not cinder_symbols.is_declared(n[1:]), n
                else:                                       # native_page.cpp puts "ui_" before its names itself
                    assert n in declared and n != name and {n, n.removeprefix("ui_")} & said, n
    assert not [n for n in cinder_symbols._NAMES if cinder_symbols.is_pattern_helper(n)]
    assert not [n for n in said if cinder_symbols.is_pattern_helper(n)]           # so the runtime uses no helper


@pytest.mark.parametrize("system, name", [(p, n) for (p, _), table in map_notes.INSTEAD.items() for n in table])
def test_a_replacement_counts_only_when_all_of_it_is_in_the_map(system, name):
    assert split(a_map(missing=[name], platform=system)) == ([name], {})
    for names in map_notes.INSTEAD[system, "x64"][name]:
        symbols, fields = [n for n in names if n[0] != "#"], [n[1:] for n in names if n[0] == "#"]
        missing, why = split(a_map(symbols, fields, [name], system))
        assert missing == [] and list(why) == [name] and all(n.lstrip("#") in why[name] for n in names)
        assert re.fullmatch(r"[ -~]{1,%d}" % map_notes.MAX_REASON, why[name])
        for less in names:
            assert split(a_map([n for n in symbols if n != less], [n for n in fields if "#" + n != less], [name], system)) == ([name], {})
        for zero in fields:                             # "not found", as a number
            assert split(a_map(symbols, fields, [name], system) | {"fields": dict.fromkeys(fields, 8) | {zero: -1}}) == ([name], {})
        assert split(a_map(symbols, fields, [name], system, removed=[name])) == ([name], {})
        for other in {"win", "linux", "osx", "ios"} - {system}:        # another runtime, unless its own table says the same
            if names not in map_notes.INSTEAD.get((other, "x64"), {}).get(name, []):
                assert split(a_map(symbols, fields, [name], other)) == ([name], {})


def test_helpers_places_and_the_rest():
    gates = [f"crash_reports_gate_branch{n}" for n in ("", "_2", "_3", "_4")]
    assert split(a_map(missing=["ui_aux_1f", "toast_show"])) == (["toast_show"], {"ui_aux_1f": map_notes.HELPER})
    assert split(a_map(gates[:2], missing=gates[2:], platform="linux")) == ([], dict.fromkeys(gates[2:], map_notes.FEWER))
    assert split(a_map(missing=gates, platform="linux")) == (gates, {})
    assert split(a_map([gates[0], gates[2]], missing=[gates[1], gates[3]], platform="linux"))[0] == [gates[1]]
    m = a_map(["rust_alloc"], missing=["rc_alloc"])
    once = map_notes.explain(m)
    assert map_notes.explain(once) == once and {k: once[k] for k in m if k != "missing"} == {k: m[k] for k in m if k != "missing"}
    del once["symbols"]["rust_alloc"]
    assert split(once) == (["rc_alloc"], {})              # not true any more: missing again


def test_the_words_make_no_map_stale_and_no_difference():
    names = cinder_symbols.declared("w")
    absent = [n for n in map_notes.INSTEAD["win", "x64"] if n not in ("ui_switch_row", "message_menu_collect", "rail_render", "header_time_build", "typing_dots_anim", "emoji_search",
                                            "gif_tab_new", "dm_row_render", "user_panels_child_call", "member_list_child_call", "member_list_child",
                                            "voice_name_leaf", "role_text_color", "tile_paint")]     # each stands in for another that stands in for it
    old = a_map([n for n in names if n not in absent], ["ui_style_box", "settings_page_off", "settings_prev_off", "window_modifiers"], absent)
    new = {**map_notes.explain(old), "made": 6}
    assert new["missing"] == [] and mapapply.not_looked_for(old) == mapapply.not_looked_for(new) == []
    assert mapapply.supersedes(new, mapapply.made(old), []) and not mapapply.supersedes(old, 6, [])
    assert mapimpact.same(old, new) and mapimpact.missing(new) == [] and mapimpact.missing(old)
    assert mapapply.symbol_map(old, "x") == mapapply.symbol_map(new, "x")
    assert mapapply.build_record(new, "x")["warnings"] == [] and len(mapapply.build_record(old, "x")["warnings"]) == len(old["missing"])


@pytest.mark.parametrize("odd", [None, [], {}, 5, "toast_show", [[]], ["rc_alloc"], {"rc_alloc": None}, {"rc_alloc": [{}]}, {"gateway_peek": "x"},
                                 {"rc_alloc": "x" * 100000}, {"not a name": {}}], ids=lambda v: str(v)[:20])
def test_cinder_takes_a_good_map_whatever_the_words_are(odd):
    seed = bytes(range(32))
    names = [n for n in cinder_symbols.declared("w") if n != "rc_alloc"]
    m = a_map(names, status="verified-static", checks={}, not_in_this_build=odd)
    m["files"] = {"Discord.exe": {"stock_sha256": "ab" * 32, "patched_sha256": "cd" * 32}}
    plain = {k: v for k, v in m.items() if k != "not_in_this_build"}

    def signed(m):
        return {**m, "signature": "ed25519:" + base64.b64encode(ed25519.sign(seed, mapapply.signing_bytes(m))).decode()}
    key = base64.b64encode(ed25519.public_key(seed)).decode()
    assert mapapply.check_signature(signed(m), key)
    assert not mapapply.check_signature({**signed(m), "not_in_this_build": {"rc_alloc": "other words"}}, key)      # signed, too
    for x in (m, plain):
        mapapply.check_map(signed(x), x["discord"], key)
    assert mapapply.symbol_map(m, "x") == mapapply.symbol_map(plain, "x")
    assert mapapply.build_record(m, "x")["symbols"] == mapapply.build_record(plain, "x")["symbols"]
    assert mapapply.not_looked_for(m) in ([], ["rc_alloc"])
