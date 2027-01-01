"""mapneeds.py (what a map must have), its exceptions, and startcheck.py. The list is held against the runtime's sources."""
import json
import os
import re
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
RUNTIME = os.path.join(REPO, "runtime")
sys.path.insert(0, HERE)
import allmaps as am  # noqa: E402  (also puts patcher/ on sys.path)
import cinder_symbols  # noqa: E402
import mapneeds as mn  # noqa: E402
import mapsign  # noqa: E402
import startcheck  # noqa: E402
from mapapply import FINDERS  # noqa: E402

SHARED = ("core/settings_entry.cpp", "ui/native_page.cpp", "ui/ui_inject.cpp", "core/inline_icons.cpp")
MAC = "platform/mac/"
SOURCES = {                         # the files that bring up the features of mapneeds.NEEDS
    "win": SHARED + ("core/toast.cpp", "core/notice.cpp", "core/context_menu.cpp", "core/rest.cpp", "core/http.cpp",
                     "core/smolstr.cpp", "ui/modal.cpp", "ui/user_look.cpp", "ui/theme_pages.cpp", "ui/theme_home.cpp"),
    "linux": SHARED + ("core/toast.cpp", "core/context_menu.cpp", "core/rest.cpp", "core/http.cpp", "core/smolstr.cpp", "ui/modal.cpp",
                       "ui/rail_heights.cpp", "platform/linux/ui_task.cpp", "ui/theme_pages.cpp", "ui/theme_home.cpp"),
    "osx": tuple(MAC + f for f in ("settings_entry_mac.cpp", "native_page_mac.cpp", "ui_inject_mac.cpp", "decor_mac.cpp", "toast_mac.cpp", "notice_mac.cpp",
                                       "rest_mac.cpp", "http_mac.cpp"))
    + ("ui/native_page.cpp", "core/context_menu.cpp"),
}


# --- which names the runtime asks for

MACROS = {"win": {"_WIN32"}, "linux": {"__linux__"}, "osx": {"__APPLE__"}}
SYMBOL = re.compile(r"\b(?:cinder_symbol\w*|cinder_hook|pre_hook|decor_pre_hook|hook_sret)\s*\(\s*([^,;()]+)")
FIELD = re.compile(r"\bcinder_field\w*\s*\(\s*([^,;()]+)")
# what the loops over a table call the name they are at, and what the helpers' own declarations look like
LOOPS = {"sym", "s", "name", "f.sym", "f.name", "d.name", "names[i]", "const char* name"}
PREFIXES = ("ui_", "ui_site_", "ui_site_chatbar_")               # snprintf(sym, sizeof sym, "ui_site_%s", s.name)


def about(cond, platform):
    """True or False for a condition about the platform, None for any other."""
    if not re.fullmatch(r"\s*!?\s*defined\s*\(?\s*\w+\s*\)?(\s*(&&|\|\|)\s*!?\s*defined\s*\(?\s*\w+\s*\)?)*\s*", cond):
        return None
    either = []
    for part in cond.split("||"):
        every = [(name in MACROS[platform]) != bool(no) if name in set().union(*MACROS.values()) else None
                 for no, name in re.findall(r"(!?)\s*defined\s*\(?\s*(\w+)", part)]
        either.append(False if False in every else None if None in every else True)
    return True if True in either else None if None in either else False


def for_platform(text, platform):
    """text without comments, and without what only other platforms compile."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    out, stack = [], []                                         # stack: [is this branch in, was an earlier one surely in]
    for line in text.split("\n"):
        d = re.match(r"\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b(.*)", line)
        if not d:
            if all(here for here, _ in stack):
                out.append(re.sub(r'^((?:[^"/]|"(?:[^"\\]|\\.)*"|/(?!/))*)//.*', r"\1", line))
            continue
        word, cond = d[1], d[2].split("//")[0]
        if word in ("ifdef", "ifndef"):
            word, cond = "if", ("!" if word == "ifndef" else "") + f"defined({cond.strip()})"
        if word == "endif":
            stack.pop()
        elif word == "else":
            stack[-1] = (not stack[-1][1], True)
        else:
            yes, before = about(cond, platform), False if word == "if" else stack.pop()[1]
            stack.append((not before and yes is not False, before or yes is True))
    assert not stack
    return "\n".join(out)


def asked(text, platform, where=""):
    """The names the source asks for on the platform: symbols as they are, fields with a #."""
    text = for_platform(text, platform)
    declared, out = set(cinder_symbols.declared(FINDERS[platform])), set()
    for mark, rx in (("", SYMBOL), ("#", FIELD)):
        for arg in (a.strip() for a in rx.findall(text)):
            if re.fullmatch(r'"[a-z0-9_]+"', arg):
                if mark or arg[1:-1] in declared:
                    out.add(mark + arg[1:-1])
            else:
                assert arg in LOOPS, f"{where} looks up {arg!r}: this test can't tell which names that is, so teach it"
    prefixes = [""] + [p for p in PREFIXES if f'"{p}%s"' in text]
    for word in re.findall(r'"([a-z][a-z0-9_]*)"', text):       # the tables: every declared name in quotes counts
        out.update(p + word for p in prefixes if p + word in declared)
    if re.search(r"\bcinder_field\w*\(\s*(?:[df]\.name|names\[)", text):
        out.update("#" + n for n in re.findall(r'\{\s*"([a-z][a-z0-9]*_[a-z0-9_]+)",\s*(?:&k|0x|\d)', text))
        for table in re.findall(r"\bnames\[\w*\]\s*=\s*\{([^}]*)\}", text):
            out.update("#" + n for n in re.findall(r'"([a-z0-9_]+)"', table))
    return out


def runtime_asks(platform):
    out = set()
    for f in SOURCES[platform]:
        with open(os.path.join(RUNTIME, f), encoding="utf-8") as src:
            text = src.read()
        out |= asked(text, platform, f)
        if '#include "core/menu_layout.h"' in text:             # its functions get the names' reader as an argument
            with open(os.path.join(RUNTIME, "core/menu_layout.h"), encoding="utf-8") as src:
                out |= {"#" + n for n in re.findall(r'"(menu_[a-z0-9_]+)"', for_platform(src.read(), platform))}
    # The files with the gateway have much more: only what puts events into it, and vpcore.cpp's table of paint hooks.
    with open(os.path.join(RUNTIME, MAC + "gateway_mac.cpp" if platform == "osx" else "core/vpcore.cpp"), encoding="utf-8") as src:
        text = src.read()
    out |= {"#" * (n == "ws_message_tag") + n for n in re.findall(r'"(gateway_ws_next|ws_message_tag)"', text)}
    if platform == "win":
        out |= set(re.findall(r'"([a-z_]+)"', re.search(r'const char\* names\[\d+\] = \{("text_paint"[^}]*)\}', text)[1]))
    return out


def names(needs):
    return set(re.split(r"[\s|+?]+", needs.strip()))


NICE = set().union(*map(names, mn.NICE))


@pytest.mark.parametrize("system", mn.NEEDS)
def test_everything_the_runtime_asks_for_is_in_the_list(system):
    must, asks = set().union(*(names(v) for f, v in mn.NEEDS[system].items() if f != "base")), runtime_asks(system[0])
    new = asks - must - NICE
    assert not new, f"the runtime asks for {sorted(new)}: put them into NEEDS (people lose a feature without them) or NICE in tools/mapneeds.py"
    # AHEAD may stay when the runtime asks for them at last: that must stop no release of another system
    assert must - asks <= names(mn.AHEAD.get(system, "")), "the list needs what the runtime doesn't ask for"


def test_what_the_patcher_requires_is_asked_again_at_signing():
    assert names(mn.NEEDS["win", "x64"]["base"]) == set(cinder_symbols.required("w"))


def test_the_values_are_the_runtimes_own():
    """win_dims() and lx_dims() in ui/native_page.cpp and inline_icons_init(): a buffer that changes there has to change here."""
    with open(os.path.join(RUNTIME, "ui", "native_page.cpp"), encoding="utf-8") as src:
        text = src.read()
    takes = mn.TAKES["win", "x64"]
    buffers = {n: int(size, 16) for n, size in re.findall(r"struct alignas\(16\) (\w+Buf) \{ uint8_t b\[(0x\w+)\]", text)}
    for system, dims_of in (("win", "bool win_dims()"), ("linux", "bool lx_dims()")):
        dims = re.findall(r'\{"(ui_\w+)", &\w+, (?:sizeof\((\w+)\)|(0x\w+))\}', text.split(dims_of)[1].split("for (const Dim& d : dims)")[0])
        sizes = {n: range(1, (buffers[b] if b else int(most, 16)) + 1) for n, b, most in dims if n != "ui_style_box"}
        assert len(sizes) == 8 and sizes == {n: r for n, r in mn.TAKES[system, "x64"].items()
                                             if n.startswith("ui_") and n not in ("ui_style_box", "ui_text_input_size")}
    assert "if (box < 0x100 || box >= 0x1000 || box % 8)" in text and takes["ui_style_box"] == range(0x100, 0x1000, 8)
    assert "if (kSwitchInner > kSwitch || kSwitchSlot + 16 > kSwitch || kButtonSlot + 16 > kButton)" in text
    assert "if (kSelectSlot + 16 > kSelect) no_dropdowns(" in text      # (without it the pages stay, but a map should have all of it)
    with open(os.path.join(RUNTIME, "core", "inline_icons.cpp"), encoding="utf-8") as src:
        assert "if (rs < 0x20 || rs > 0x80 || rs % 8)" in src.read() and takes["text_run_size"] == range(0x20, 0x81, 8)


def test_the_text_inputs_linux_takes(allow):
    m = a_map(("linux", "x64"))
    for size in (0x310, 0x328):                                                  # 0x328 since 2.0.102218
        m["fields"]["ui_text_input_size"] = size
        assert mn.missing(m) == {}
    m["fields"]["ui_text_input_size"] = 0x320
    assert set(mn.missing(m)) == {"plugins"}


def test_the_list_is_in_order():
    for system, features in mn.NEEDS.items():
        features = {f: v for f, v in features.items() if f != "base"}
        declared = set(cinder_symbols.declared(FINDERS[system[0]]))
        for feature, needs in features.items():
            strange = {n for n in names(needs) if not n.startswith("#")} - declared
            assert not strange, f"{system} {feature}: no finder looks for {strange}"
        later = mn.NOT_YET.get(system, {})
        assert set(features) | set(later) == set(mn.LOSES) - {"base"} and not set(features) & set(later)
        assert not set(later.values()) & declared, "there is a finder now: move the feature into NEEDS"
    assert NICE <= set().union(*(runtime_asks(p) for p, _ in mn.NEEDS)), "NICE has names nothing asks for"


def test_a_new_lookup_cant_hide():
    src = 'a = cinder_symbol_opt("ui_div"); b = cinder_field("brand_new", 1);\n#ifdef _WIN32\nc = cinder_field_opt("only_win", 0);\n#else\n' \
          'd = cinder_field("not_win", 0);\n#endif\n// cinder_field("a_comment", 0)\n'
    assert asked(src, "win") == {"ui_div", "#brand_new", "#only_win"} and asked(src, "osx") == {"ui_div", "#brand_new", "#not_win"}
    assert asked('for (;;) { v = cinder_field(d.name, 0); } T t[] = {{"in_a_table", &kThis, 3}};', "win") == {"#in_a_table"}
    with pytest.raises(AssertionError, match="teach it"):
        asked("cinder_symbol_opt(some_other_way)", "win")


# --- maps

# as on 2.0.101989
SIZES = {"ui_style_box": 0x448, "ui_switch_size": 0x260, "ui_switch_inner": 0x1f0, "ui_switch_slot": 0x248, "ui_button_size": 0x360, "ui_button_slot": 0x2e8,
         "ui_select_size": 0x478, "ui_select_slot": 0x3a0, "ui_select_option_size": 0x138, "text_run_size": 0x40, "rest_opts_size": 0x2b8,
         "ui_text_input_size": 0x310}


def a_map(system=("win", "x64"), without=(), channel="stable", build="2.0.200000", status="verified-static"):
    """A map with every must-have: of alternatives the last one that every Cinder knows."""
    m = {"format": 1, "status": status, "discord": {"build": build, "platform": system[0], "arch": system[1], "channel": channel},
         "cinder_min": "0.39.0", "files": {}, "edits": [], "symbols": {}, "fields": {}, "missing": [], "checks": {"static": "static gate passed: x"},
         "signature": None}
    for needs in mn.NEEDS[system].values():
        for need in needs.split():
            if need.partition("?")[0] in mn.SINCE_SYMBOL.get(system, {}):
                continue        # only for maps that have it
            for n in [x for x in need.replace("?", "+").split("|") if not set(x.split("+")) & set(mn.SINCE_SYMBOL.get(system, {}))][-1].split("+"):
                if n not in without:
                    m["fields" if n[0] == "#" else "symbols"][n.lstrip("#")] = \
                        SIZES.get(n[1:], 8) if n[0] == "#" else {"rva": "0x1000", "head": "00" * 16}
    return m


@pytest.fixture
def allow(tmp_path, monkeypatch):
    def write(what):
        path = tmp_path / "map_exceptions.json"
        path.write_text(what if isinstance(what, str) else json.dumps(what))
        monkeypatch.setattr(mn, "EXCEPTIONS", str(path))
        mn._all_exceptions.cache_clear()
    write({})
    yield write
    mn._all_exceptions.cache_clear()


def test_the_exceptions_in_the_repository_are_right():
    mn._all_exceptions.cache_clear()
    said, wrong = mn._all_exceptions()
    assert wrong is None and [w for name in said for w in mn.exceptions(name)[1]] == []
    assert all(any(f"-{p}-{a}-" in name for p, a in mn.NEEDS) for name in said)


@pytest.mark.parametrize("system", mn.NEEDS)
def test_each_feature_is_missed(system, allow):
    assert mn.missing(a_map(system)) == {} and mn.why_not(a_map(system)) is None
    for feature, needs in mn.NEEDS[system].items():
        for need in needs.split():
            if need.partition("?")[0] in mn.SINCE_SYMBOL.get(system, {}):
                continue
            gone = mn.missing(a_map(system, without=names(need.rpartition("?")[2])))
            assert feature in gone and gone[feature].loses == mn.LOSES[feature] and gone[feature].reason is None, need


def test_the_mac_map_that_started_all_this(allow):
    m = a_map(("osx", "arm64"), without={"ui_flex", "ui_flex_col", "ui_gap", "text_paint", "#ui_style_box"})
    why = mn.why_not(m)
    assert why.startswith("on Mac, Cinder's settings pages would be empty (missing: ui_gap, ui_flex, ui_flex_col, ui_style_box (a field))")
    assert set(mn.missing(m)) == {"pages", "version", "text"} and "text_paint" in why


def test_one_of_two_ways_is_enough(allow):
    m = a_map()
    del m["symbols"]["settings_set_page"]
    assert set(mn.missing(m)) == {"settings"}
    m["fields"] |= {"settings_page_off": 1}
    assert set(mn.missing(m)) == {"settings"}                                    # both, or neither
    m["fields"] |= {"settings_prev_off": 1}
    assert mn.missing(m) == {}


def test_a_linux_build_without_the_switchs_row(allow):
    # 2.0.102218: the runtime makes the row itself, with ui_child_switch
    m = a_map(("linux", "x64"))
    m["symbols"].pop("ui_switch_row", None)
    m["symbols"]["ui_child_switch"] = {"rva": "0x1000", "head": "00" * 16}
    assert mn.missing(m) == {}
    m["symbols"]["ui_switch_row"] = m["symbols"].pop("ui_child_switch")
    assert mn.missing(m) == {}
    del m["symbols"]["ui_switch_row"]
    assert set(mn.missing(m)) == {"pages", "plugins"}


def test_the_values_of_a_request(allow):
    for system, sizes in ((("win", "x64"), "0x2a0 and 0x2b8 and 0x2e0"), (("linux", "x64"), "0x2a0 and 0x2b8 and 0x2e0"), (("osx", "arm64"), "0x2a0 and 0x2b8")):
        m = a_map(system)
        for size in (0x2a0, 0x2b8):
            m["fields"]["rest_opts_size"] = size
            assert mn.missing(m) == {}
        for size, said in ((0x2c8, f"doesn't take 0x2c8, it knows {sizes}"), ("0x2b8", "doesn't take '0x2b8'"), ([], "doesn't take []")):
            m["fields"]["rest_opts_size"] = size
            assert set(mn.missing(m)) == {"requests"} and said in mn.why_not(m)
    m["fields"]["rest_opts_size"] = 0x2e0                                        # still the Mac: its runtime doesn't know it
    assert set(mn.missing(m)) == {"requests"} and "doesn't take 0x2e0" in mn.why_not(m)
    with open(os.path.join(RUNTIME, "core", "request_opts.h"), encoding="utf-8") as f:
        known = [int(x, 16) for x in re.findall(r"^constexpr size_t k\w+ = (0x\w+);", f.read(), re.M)]
    assert mn.TAKES["win", "x64"]["rest_opts_size"] == mn.TAKES["linux", "x64"]["rest_opts_size"] == tuple(known), "the runtime knows other sizes now"


def test_a_new_value_needs_the_cinder_that_knows_it(allow, monkeypatch):
    m = a_map()
    m["fields"]["rest_opts_size"] = 0x2e0
    monkeypatch.setitem(mn.SINCE, ("win", "x64"), {("rest_opts_size", 0x2e0): None})
    m["cinder_min"] = "9999.0.0"
    assert set(mn.missing(m)) == {"requests"} and "no released Cinder takes 0x2e0 yet" in mn.why_not(m)
    monkeypatch.setitem(mn.SINCE, ("win", "x64"), {("rest_opts_size", 0x2e0): "0.98.0"})
    for least in ("0.39.0", "0.97.9", "0.9.99", "0.98", "", None, 98, "0.98.0+x"):
        m["cinder_min"] = least
        assert set(mn.missing(m)) == {"requests"} and "only Cinder 0.98.0 and later take 0x2e0" in mn.why_not(m), least
    for least in ("0.98.0", "0.98.1", "0.100.0", "1.0.0"):
        m["cinder_min"] = least
        assert mn.missing(m) == {}, least
    m["cinder_min"], m["fields"]["rest_opts_size"] = "0.39.0", 0x2b8
    assert mn.missing(m) == {}


def test_the_first_cinder_with_canarys_request_options(allow):
    m = a_map(channel="canary")
    m["fields"]["rest_opts_size"], m["cinder_min"] = 0x2e0, "0.95.9"
    assert set(mn.missing(m)) == {"requests"} and "only Cinder 0.96.0 and later take 0x2e0, and the map's cinder_min is 0.95.9" in mn.why_not(m)
    m["cinder_min"] = "0.96.0"
    assert mn.missing(m) == {} and mn.why_not(m) is None


def test_the_first_cinder_with_canarys_text_input(allow):
    # an older Cinder ignores the field and takes 0x310 bytes for a TextInput of 0x328
    m = a_map(channel="canary")
    m["fields"]["ui_text_input_size"], m["cinder_min"] = 0x328, "0.95.9"
    assert set(mn.missing(m)) == {"plugins"} and "only Cinder 0.96.0 and later take 0x328, and the map's cinder_min is 0.95.9" in mn.why_not(m)
    m["cinder_min"] = "0.96.0"
    assert mn.missing(m) == {} and mn.why_not(m) is None


def test_the_bigger_button_of_canary(allow, monkeypatch):
    # Windows 2.0.102219, Linux 2.0.102218. Cinder 1.0.0 for Windows has room for 0x360 bytes; Linux has no release yet
    m = a_map(("linux", "x64"), channel="canary")
    m["fields"]["ui_button_size"] = 0x378
    assert mn.missing(m) == {}
    m = a_map(channel="canary")
    for size in (0x361, 0x378, 0x400):
        m["fields"]["ui_button_size"], m["cinder_min"] = size, "1.0.0"
        assert mn.missing(m)["pages"].names == [
            f"ui_button_size (a field: only Cinder 1.0.1 and later take {size:#x}, and the map's cinder_min is 1.0.0)"]
        m["cinder_min"] = "1.0.1"
        assert mn.missing(m) == {}
    monkeypatch.setitem(mn.SINCE, ("win", "x64"), {("ui_button_size", 0x378): "1.2.0"})
    m["fields"]["ui_button_size"], m["cinder_min"] = 0x378, "1.1.9"
    assert set(mn.missing(m)) == {"pages", "plugins"} and "only Cinder 1.2.0 and later take 0x378" in (mn.why_not(m) or "")
    m["cinder_min"] = "1.2.0"
    assert mn.missing(m) == {} and mn.why_not(m) is None


def test_each_new_value_is_one_the_runtime_takes():
    for system, values in mn.SINCE.items():
        for (field, value), since in values.items():
            assert value in mn.TAKES[system][field] and (since is None or mn._version(since)), (field, value)
    for system, symbols in mn.SINCE_SYMBOL.items():
        asks = names(" ".join(mn.NEEDS[system].values()))
        assert all(n in asks and (since is None or mn._version(since)) for n, since in symbols.items())


def test_staff_pages_with_views_of_their_own_need_a_newer_cinder(allow, monkeypatch):
    new = "settings_page_has_view"
    m = a_map(channel="canary")
    m["symbols"][new], m["cinder_min"] = {"rva": "0x1000", "head": "00" * 16}, "9999.0.0"
    assert mn.missing(m) == {}
    monkeypatch.setitem(mn.SINCE_SYMBOL, ("win", "x64"), {new: None})
    assert mn.missing(m)["settings"].names == [f"{new} (no released Cinder takes it yet)"]
    monkeypatch.undo()
    allow({})
    m["cinder_min"] = "1.1.0"
    assert set(mn.missing(m)) == {"settings"}


def test_a_message_menu_that_hands_over_its_context_needs_a_newer_cinder(allow, monkeypatch):
    old, new = "message_menu_collect", "message_menu_collect_direct"
    m = a_map(channel="canary")
    m["symbols"][new], m["cinder_min"] = m["symbols"].pop(old), "9999.0.0"
    m["fields"].update({f"menu_item_{part}": 0x100 for part in ("label", "id", "icon", "disabled")})
    assert set(mn.missing(m)) == {"menu"}                       # it doesn't say where an item's red is
    m["fields"]["menu_item_danger"] = 0x100
    assert mn.missing(m) == {}
    monkeypatch.setitem(mn.SINCE_SYMBOL, ("win", "x64"), {new: None})
    assert mn.missing(m)["menu"].names == [f"{new} (no released Cinder takes it yet)"]
    monkeypatch.undo()
    allow({})
    m["cinder_min"] = "1.1.0"
    assert set(mn.missing(m)) == {"menu"}


def test_what_the_first_linux_release_may_not_know(allow, monkeypatch):
    # since 2.0.102221, 2.0.102305 and 2.0.102220
    linux = ("linux", "x64")
    menu, rail = "message_menu_collect_direct", "rail_render_direct"
    m = a_map(linux, channel="canary")
    m["cinder_min"] = "9999.0.0"
    assert mn.missing(m) == {}
    m["symbols"][menu] = m["symbols"].pop("message_menu_collect")
    assert set(mn.missing(m)) == {"menu"}                       # it doesn't say where an item's parts are
    m["fields"].update({f"menu_item_{part}": 0x100 for part in ("label", "id", "icon", "disabled", "danger")})
    m["symbols"][rail], m["fields"]["rest_opts_size"] = m["symbols"][menu], 0x2e0
    monkeypatch.setitem(mn.SINCE_SYMBOL, linux, {menu: None, rail: None})
    monkeypatch.setitem(mn.SINCE, linux, {("rest_opts_size", 0x2e0): None})
    gone = mn.missing(m)
    assert set(gone) == {"menu", "modals", "requests"}
    assert gone["menu"].names == [f"{menu} (no released Cinder takes it yet)"] and gone["modals"].names == [f"{rail} (no released Cinder takes it yet)"]
    assert gone["requests"].names == ["rest_opts_size (a field: no released Cinder takes 0x2e0 yet)"]
    monkeypatch.undo()
    allow({})
    assert mn.SINCE_SYMBOL[linux] == {menu: "1.2.0", rail: "1.2.0"} and mn.SINCE[linux] == {("rest_opts_size", 0x2e0): "1.2.0"}
    assert mn.missing(m) == {}
    m["cinder_min"] = "1.1.0"
    assert set(mn.missing(m)) == {"menu", "modals", "requests"}


def test_a_linux_map_without_the_settings_views(allow):
    # 2.0.102347 was scanned without them, and Cinder would have had no place in Discord's settings
    allow({})
    m = a_map(("linux", "x64"), channel="canary")
    m["cinder_min"] = "9999.0.0"
    view, switch = "settings_page_has_view", "ui_child_switch"
    head = m["symbols"]["modal_open"]
    m["symbols"].pop(view, None)
    m["symbols"].pop(switch, None)
    m["symbols"]["ui_switch_row"] = head
    assert mn.missing(m) == {}                                  # 2.0.102204 draws these pages another way
    m["symbols"][switch] = m["symbols"].pop("ui_switch_row")
    assert mn.missing(m)["settings"].names == [view]
    m["symbols"][view] = head
    assert mn.missing(m) == {}


def test_a_settings_loader_that_only_newer_cinders_hook(allow, monkeypatch):
    old, new = "settings_page_dispatch", "settings_page_dispatch_closure"
    m = a_map(channel="canary")
    assert old in m["symbols"] and new not in m["symbols"] and mn.missing(m) == {}
    head = m["symbols"].pop(old)
    assert mn.missing(m)["settings"].names == [old]                              # neither
    m["symbols"][new], m["cinder_min"] = head, "9999.0.0"
    monkeypatch.setitem(mn.SINCE_SYMBOL, ("win", "x64"), {new: None})
    assert mn.missing(m)["settings"].names == [f"{new} (no released Cinder takes it yet)"]
    monkeypatch.setitem(mn.SINCE_SYMBOL, ("win", "x64"), {new: "0.98.0"})
    assert mn.missing(m) == {}
    m["cinder_min"] = "0.97.9"
    assert "only Cinder 0.98.0 and later take it, and the map's cinder_min is 0.97.9" in (mn.why_not(m) or "")
    m["symbols"][old] = head
    assert mn.missing(m) == {}


def test_the_new_design_of_the_notice_bar(allow):
    old, new = "message_notice_new", "global_banner_new"
    m = a_map(channel="canary")
    m["cinder_min"] = "1.0.0"
    head = m["symbols"][old]
    assert mn.missing(m) == {}                                                   # only the old one, as every Cinder knows it
    m["symbols"][new] = head
    assert mn.missing(m) == {}                                                   # both: 0.96.0 takes it too
    del m["symbols"][old]
    assert mn.missing(m)["notices"].names == [f"{new} (only Cinder 1.0.1 and later take it, and the map's cinder_min is 1.0.0)"]
    m["cinder_min"] = "1.0.1"
    assert mn.missing(m) == {}
    del m["symbols"][new]
    assert "notices" in mn.missing(m)


def test_a_switch_without_discords_row(allow):
    old, new = "ui_switch_row", "ui_child_switch"
    m = a_map(channel="canary")
    head = m["symbols"].pop(old)
    assert {"pages", "plugins"} <= set(mn.missing(m))                            # neither
    m["symbols"][new], m["cinder_min"] = head, "1.0.0"
    assert mn.missing(m)["pages"].names == [f"{new} (only Cinder 1.0.1 and later take it, and the map's cinder_min is 1.0.0)"]
    m["cinder_min"] = "1.0.1"
    assert mn.missing(m) == {}
    m["symbols"][old], m["cinder_min"] = head, "1.0.0"
    assert mn.missing(m) == {}


@pytest.mark.parametrize("field, value, said", [
    ("ui_button_size", 0x408, "0x408 is more than the 0x400 the runtime has room for, so the runtime has to change"), ("ui_switch_size", 0x281, "more than the 0x280"),
    ("ui_select_size", 0x4a8, "more than the 0x4a0"), ("ui_switch_inner", 0x201, "more than the 0x200"), ("ui_select_option_size", 0x1008, "more than the 0x1000"),
    ("ui_style_box", 0x1000, "more than the 0xff8"), ("ui_style_box", 0x44c, "doesn't take 0x44c"), ("ui_style_box", 0xf8, "doesn't take 0xf8"),
    ("text_run_size", 0x18, "doesn't take 0x18"), ("text_run_size", 0x44, "doesn't take 0x44"), ("text_run_size", 0x88, "more than the 0x80"),
    ("ui_switch_slot", 0x251, "0x251 doesn't fit into ui_switch_size, 0x260"), ("ui_button_slot", 0x351, "doesn't fit into ui_button_size"),
    ("ui_select_slot", 0x470, "doesn't fit into ui_select_size"), ("ui_switch_size", 0x1e0, "doesn't fit into ui_switch_size, 0x1e0"),
    ("ui_button_size", 0, "doesn't take 0x0"), ("ui_button_size", -8, "doesn't take -0x8"), ("ui_button_size", True, "doesn't take True"), ("ui_button_size", "0x360", "doesn't take '0x360'")])
def test_a_value_the_runtime_refuses_is_missing(allow, field, value, said):
    m = a_map()
    m["fields"][field] = value
    assert set(mn.missing(m)) == ({"text"} if field == "text_run_size" else {"pages", "version"} if field == "ui_style_box" else {"pages", "plugins"})
    assert said in mn.why_not(m)
    if field in mn.WIDGET_SIZES:                                                 # Linux checks them the same way
        m = a_map(("linux", "x64"))
        m["fields"][field] = value
        assert "pages" in mn.missing(m) and said in mn.why_not(m)


@pytest.mark.parametrize("value", [0, 0x320, 0x340])
def test_a_text_input_the_finder_couldnt_prove(allow, value):
    # 0 is what the patcher writes when it can't prove TextInput's size: only the text fields are lost
    m = a_map()
    m["fields"]["ui_text_input_size"] = value
    assert set(mn.missing(m)) == {"plugins"}
    assert "it knows 0x310 and 0x328" in mn.why_not(m)


def test_the_tag_is_only_needed_with_its_hook(allow):
    m = a_map(without={"#ws_message_tag"})
    assert set(mn.missing(m)) == {"events"}
    del m["symbols"]["gateway_ws_next"]
    assert set(mn.missing(m)) == {"base"}      # required by the patcher, but the tag isn't asked for


def test_the_list_can_move():
    """It goes along with Cinder one day, without the rest of tools/."""
    with open(mn.__file__, encoding="utf-8") as f:
        found = set(re.findall(r"^\s*(?:import|from) (\w+)", f.read(), re.M))
    assert found and found <= set(sys.stdlib_module_names)


def test_a_strange_map_or_system_raises_nothing(allow):
    for m in ({}, [], None, {"discord": "x"}, {"discord": {"platform": ["win"]}}, {"discord": {"platform": "ios", "arch": "arm64"}}):
        assert mn.missing(m) == {} and mn.why_not(m) is None and mn.excepted(m) == []
    assert len(mn.missing({"discord": a_map()["discord"], "symbols": [], "fields": "x"})) == len(mn.NEEDS["win", "x64"]) - 1        # "events" needs its hook


def test_an_exception_is_for_one_map_and_one_feature(allow):
    name, m = "stable-win-x64-2.0.200000.json", a_map(without={"toast_show"})
    allow({name: {"toasts": "a made-up reason for this test"}})
    assert mn.why_not(m) is None and mn.missing(m)["toasts"].reason == "a made-up reason for this test"
    assert "EXCEPTION" in mn.excepted(m)[0] and "a made-up reason" in mn.excepted(m)[0]
    assert mn.why_not(a_map(without={"toast_show"}, build="2.0.200001")) and mn.why_not(a_map(without={"toast_show", "string_clone"}))
    assert "isn't needed any more" in mn.excepted(a_map())[0]
    for bad in ({name: {"toasts": ""}}, {name: {"toast": "a made-up reason"}}, {name: "all of it"}, {"*.json": {"toasts": "a made-up reason"}}, [], {name: {}}, "{"):
        allow(bad)
        assert "a must-have" not in str(mn.why_not(m)) and mn.why_not(m) and mn.why_not(a_map()) is None
        assert ("*.json" in bad) or "allows nothing" in mn.excepted(m)[0]


def test_a_wrong_exception_stops_no_other_map(allow):
    allow({"stable-osx-arm64-2.0.200000.json": {"no such thing": 1}, "stable-win-x64-2.0.200000.json": {"toasts": "a made-up reason for this test"}})
    assert mn.why_not(a_map(without={"toast_show"})) is None and mn.excepted(a_map(("osx", "arm64")))


def test_no_flag_signs_a_map_without_a_must_have(allow, tmp_path, monkeypatch):
    seed = b"\5" * 32
    pub = __import__("base64").b64encode(am.mp.ed25519.public_key(seed)).decode()
    name, m = "stable-win-x64-2.0.200000.json", a_map(without={"toast_show"})
    path = tmp_path / name
    path.write_text(json.dumps(m))
    for more in ({}, {"unchecked": True}, {"unchecked": True, "statuses": am.mp.SIGNABLE}):
        with pytest.raises(PermissionError, match="a must-have is missing: on Windows, Cinder's short messages"):
            am.mp.sign_with_seed(str(path), seed, pub, **more)
    monkeypatch.setattr(am.mp.pm, "load_signing_key", lambda *_: pytest.fail("the key isn't even read"))
    assert am.mp.pm.main(["sign", str(path), "--unchecked"]) == 1
    monkeypatch.setattr(mapsign.mapshape, "why_not", lambda *a, **k: None)
    with pytest.raises(mapsign.No, match="must-have"):
        mapsign.check(name, m)
    assert json.loads(path.read_text()) == m
    allow({name: {"toasts": "a made-up reason for this test"}})
    assert am.mp.sign_with_seed(str(path), seed, pub, unchecked=True)["signature"]


def test_make_map_calls_it_experimental(allow, tmp_path, monkeypatch):
    stock = tmp_path / "phoenix-2.0.200000"
    stock.mkdir()
    lacks = {"toast_show"}

    class Plat:
        channel_of = staticmethod(lambda stock: None)

        def scan(self, stock, work):
            (tmp_path / "work" / "build.json").write_text("{}")
            return work
    monkeypatch.setattr(am.mp.mapplatforms, "adapter", lambda *a, **k: Plat())
    monkeypatch.setattr(am.mp.pm, "build_map", lambda *a, **k: a_map(without=lacks))
    monkeypatch.setattr(am.mp.pm, "write_debug", lambda *a: None)
    monkeypatch.setattr(am.mp, "static_gate", lambda *a: (True, "static gate passed: x"))
    _, m = am.mp.make_map(str(stock), "stable", "0.39.0", str(tmp_path / "out"), work=str(tmp_path / "work"))
    assert m["status"] == "experimental" and m["checks"]["static"].startswith(mn.PREFIX + "on Windows, Cinder's short messages")
    assert am.mapfix.accept(m, a_map(without=lacks | {"string_clone"})) == []     # a fix that finds one of two is a step
    lacks.clear()
    _, m = am.mp.make_map(str(stock), "stable", "0.39.0", str(tmp_path / "out"), work=str(tmp_path / "work"))
    assert m["status"] == "verified-static"


def test_a_fix_is_tried_with_the_same_list(tmp_path):
    am.mapfix.copy_tree(str(tmp_path / "copy"), [])
    for fn in ("mapneeds.py", "map_exceptions.json"):
        assert (tmp_path / "copy" / "tools" / fn).read_bytes() == open(os.path.join(HERE, fn), "rb").read()


# --- allmaps.py

def a_target(**more):
    return {"build": "2.0.200000", "platform": "win", "arch": "x64", "channel": "stable", "name": "stable-win-x64-2.0.200000.json"} | more


def test_the_report_says_it_first(allow):
    old, new = a_map(build="2.0.1"), a_map(without={"toast_show", "theme_current"}, status="experimental")
    new["checks"]["static"] = mn.PREFIX + mn.why_not(new)
    t = am.judge(a_target(), {"found": new}, old, "old.json", {})
    assert t["result"] == "experimental" and t["why"].startswith(mn.PREFIX) and t["lacks"]["toasts"]["names"] == ["toast_show", "theme_current"]
    assert t["notes"][0].startswith("Lost since 2.0.1: ") and "toast_show" in t["notes"][0]
    json.dumps(t["lacks"])                                                       # it goes into report.json
    t = am.judge(a_target(), {"found": new}, a_map(build="2.0.1", without={"toast_show"}), "old.json", {})
    assert "Missing in old.json too: toast_show." in t["notes"][-1]              # "nothing lost" would hide it
    allow({"stable-win-x64-2.0.200000.json": {"toasts": "a made-up reason for this test"}})
    new["status"] = "verified-static"
    t = am.judge(a_target(), {"found": new}, old, "old.json", {})
    assert t["result"] == "made" and t["notes"][0].startswith("EXCEPTION, on Windows")


def test_it_compares_with_the_last_good_map(allow, tmp_path):
    root = am.Root(str(tmp_path / "r"))
    root.make()

    def put(channel, build, without=()):
        name = f"{channel}-win-x64-{build}.json"
        (tmp_path / "r" / "maps" / name).write_text(json.dumps(a_map(without=without, channel=channel, build=build)))
        return name
    assert am.previous(a_target(), root) == (None, "")
    bad = put("stable", "2.0.199", {"toast_show"})
    assert am.previous(a_target(), root)[1] == bad                               # better than nothing
    other = put("ptb", "2.0.150")
    put("ptb", "2.0.200001")                                                     # newer: not an older map
    assert am.previous(a_target(), root)[1] == other
    good = put("stable", "2.0.100")
    assert am.previous(a_target(), root)[1] == good
    put("stable", "2.0.200000", {"toast_show"})                                  # the one it replaces isn't good either
    assert am.previous(a_target(), root)[1] == good


def test_a_run_looks_again_when_the_list_changed(allow, tmp_path, monkeypatch):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    monkeypatch.setattr(am.mapplatforms, "adapter", lambda *a, **k: type("P", (), {"finders": staticmethod(lambda: "f")}))
    monkeypatch.setattr(am.mapsetup, "scanner", lambda t: "s")
    maps, name = tmp_path / "r" / "maps", a_target()["name"]

    def plan(m, **state):
        (maps / name).write_text(json.dumps(m))
        targets = [{k: v for k, v in a_target().items() if k != "name"} | {"feed": {"package_sha256": "p"}}]
        return am.plan(targets, root, {"targets": {name: {"finders": "f", "package": "p"} | state}})[0]
    assert plan(a_map(), result="made")["result"] == "current"
    bad = a_map(without={"toast_show"})
    t = plan(bad, result="made")
    assert t["result"] == "todo" and t["why"] == "it lacks something Cinder must have"
    assert plan(bad, result="experimental", needs=mn.version())["result"] == "experimental"      # tried, and nothing changed
    before = mn.version()
    allow({name: {"toasts": "a made-up reason for this test"}})
    assert mn.version() != before
    t = plan(bad, result="made")
    assert t["result"] == "current" and "EXCEPTION" in t["notes"][0]             # said in every run
    allow({})
    monkeypatch.setattr(am, "_signed", lambda m: True)
    t = plan(bad, result="made")
    assert t["result"] == "current" and "isn't good enough" in t["notes"][0]     # what is signed stays


@pytest.mark.parametrize("damage", [{"checks": None}, {"checks": []}, {"discord": {}}, {"discord": {"platform": "osx"}, "checks": "x"}, {"symbols": 1, "fields": None}])
def test_a_damaged_map_stops_no_run(allow, tmp_path, monkeypatch, damage):
    root = am.Root(str(tmp_path / "r"))
    root.make()
    monkeypatch.setattr(am.mapplatforms, "adapter", lambda *a, **k: type("P", (), {"finders": staticmethod(lambda: "f")}))
    monkeypatch.setattr(am.mapsetup, "scanner", lambda t: "s")
    for name in ("stable-win-x64-2.0.200000.json", "stable-win-x64-2.0.199.json"):
        (tmp_path / "r" / "maps" / name).write_text(json.dumps(a_map() | damage))
    targets = [{k: v for k, v in a_target().items() if k != "name"} | {"feed": {"package_sha256": "p"}}]
    t = am.plan(targets, root, {"targets": {}})[0]
    assert t["result"] == "todo"
    am.previous(t, root)


# --- startcheck.py

def a_log(platform, without=(), more=()):
    lines = [f"12:00:00.001 {startcheck.START[platform]}1.0.0 (1a2b3c4d), 2026-01-01"]
    lines += [f"12:00:00.001 {once}5" for once in startcheck.ONCE.get(platform, ())]
    for needed, _ in startcheck.LINES[platform].values():
        for piece in needed:
            piece = piece.split("|")[0]
            if piece not in without:
                lines.append("12:00:00.002 " + (f"{piece} @ +0x10: MH_OK (queued)" if piece.startswith("hook ") else f"{piece}MH_OK" if piece in startcheck.STATUS else
                                                f"{piece}9 of 9 in at once in 1.0 ms (MH_ApplyQueued: MH_OK)" if piece.startswith("hooks: ") else piece))
    return "\n".join(lines + [f"12:00:01.000 {x}" for x in more]) + "\n"


@pytest.mark.parametrize("said, off", [
    ("NOT in: text_paint @ +0x10: MH_ERROR_NOT_EXECUTABLE", {"hooks", "text"}), ("NOT in: +0x10: MH_ERROR_NOT_EXECUTABLE", {"hooks"}),
    ("on their own after it: text_paint @ +0x10", set()), ("NOT in: theme_current/theme_other @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "toasts"}),
    ("NOT in: shown_notice_get @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "notices"}), ("NOT in: workspace_lookup @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "modals"}),
    ("NOT in: ui_site_settings_footer @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "version"}),
    ("NOT in: message_menu_item @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "menu"}), ("NOT in: rest_future_poll @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "requests"}),
    ("NOT in: menu_emoji_click @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "emojimenu"}),
    ("NOT in: channel_list_label @ +0x10: MH_ERROR_MEMORY_PROTECT", {"hooks", "voicerows"}),
    ("NOT in: gateway_parse_b @ +0x20: MH_ERROR_MEMORY_PROTECT; off again with them: gateway_parse_a @ +0x10", {"hooks", "gateway"})])
def test_startcheck_a_hook_that_didnt_go_in(said, off):
    group = "hooks: batch Cinder: "
    log = a_log("win", {group}, (f"{group}8 of 9 in at once in 1.0 ms (MH_ApplyQueued: MH_OK); {said}",))
    assert {f for f, (state, _) in startcheck.check(log, "win").items() if state == "off"} == off
    assert all(state in ("ready", "off") for state, _ in startcheck.check(log, "win").values())


def test_startcheck_takes_only_the_last_start():
    bad = "12:00:02.000 js: runtime failed to start, JS plugins off\n"
    for first in ("1.0.0 (1a2b3c4d)", "1.0.0 (1a2b3c4d-dirty)", "1.0.0", "(unknown version)"):
        log = a_log("win") + bad + a_log("win").replace("1.0.0 (1a2b3c4d)", first)
        assert {state for state, _ in startcheck.check(log, "win").values()} == {"ready"}
    # one that ended at once isn't covered by the good one before it
    assert startcheck.check(a_log("win") + "12:00:03.000 start: Cinder 1.0.0\n", "win")["hooks"][0] == "no word"


@pytest.mark.parametrize("piece, said, feature", [
    ("menus: emoji menu: ready", "menus: no plugin items in the emoji menu on this build (not found: menu_emoji_open, menu_emoji_click)", "emojimenu"),
    ("channel list: name label hook ", "channel list: name label not found on this build, plugin names on voice rows off", "voicerows"),
    ("channel list: name label hook ", "channel list: name label hook @ +0x10: MH_ERROR_UNSUPPORTED_FUNCTION", "voicerows")])
def test_startcheck_names_what_the_newer_menus_lack(piece, said, feature):
    found = startcheck.check(a_log("win", {piece}, (said,)), "win")
    assert found.pop(feature) == ("off", said) and {state for state, _ in found.values()} == {"ready"}
    assert startcheck.check(a_log("win", {piece}), "win")[feature][0] == "no word"


@pytest.mark.parametrize("platform", ("win", "linux"))
@pytest.mark.parametrize("said", (
    "inline icons: paint_image not found or not usable on this build, images are left blank",
    "inline icons: RenderImage's layout is unknown on this build, images are left blank"))
def test_startcheck_names_missing_pictures(platform, said):
    piece = "inline icons: paint_image found"
    found = startcheck.check(a_log(platform, {piece}, (said,)), platform) or {}
    assert found.pop("pictures") == ("off", said) and {state for state, _ in found.values()} == {"ready"}
    assert (startcheck.check(a_log(platform, {piece}), platform) or {})["pictures"][0] == "no word"


def test_startcheck_pictures_need_the_line_hook_on_linux():
    said = "inline icons: images are left blank"          # after "paint_image found": the hook of lines didn't go in
    assert (startcheck.check(a_log("linux", more=(said,)), "linux") or {})["pictures"] == ("off", said)


def test_startcheck_a_build_that_is_too_old(tmp_path, capsys):
    new = a_log("win")
    old = "\n".join(x for x in new.splitlines() if "start: Cinder" not in x) + "\n"
    older = "\n".join(x for x in old.splitlines() if "crash log on" not in x) + "\n"
    path = tmp_path / "vpcore.log"
    for log, said in ((old, "too old"), (older, "too old"), (new + old, "too old"), (new + older, "too old"), ("", "There is no start"), ("12:00:00.001 x\n", "There is no start")):
        path.write_text(log, encoding="utf-8")
        assert startcheck.check(log, "win") is None
        assert startcheck.main([str(path), "--platform", "win"]) == 2 and said in capsys.readouterr().out
    path.write_text(old + new, encoding="utf-8")
    assert startcheck.main([str(path), "--platform", "win"]) == 0


def test_startcheck_either_settings_loader():
    old, new = "settings_page_dispatch", "settings_page_dispatch_closure"
    piece = f"hook {old}"                       # (a_log writes the first of the two)
    pages = lambda *said: (startcheck.check(a_log("win", {piece}, said), "win") or {})["pages"][0]
    for name in (old, new):
        assert pages(f"hook {name} @ +0x10: MH_OK (queued)") == "ready"
        assert pages(f"hook {name} @ +0x10: MH_ERROR_MEMORY_PROTECT") == "off"
    assert pages() == "no word"


def test_startcheck_the_plugins_code():
    for said in ("js: runtime failed to start, JS plugins off", "js: cinder.js failed, JS plugins off; context freed"):
        assert startcheck.check(a_log("win", more=(said,)), "win")["plugincode"] == ("off", said)
    for gone, feature in (("js: plugins started in ", "plugincode"), ("hooks: batch rest: ", "hooks"), ("modal: ready", "modals"), ("hook gateway_ws_next", "gateway")):
        assert startcheck.check(a_log("win", {gone}), "win")[feature][0] == "no word"


@pytest.mark.parametrize("platform", startcheck.LINES)
def test_startcheck_a_good_start(platform):
    found = startcheck.check(a_log(platform), platform)
    assert {k: v[0] for k, v in found.items()} == dict.fromkeys(startcheck.LINES[platform], "ready")


def test_startcheck_on_linux_sees_the_hooks_that_come_before_everything_else():
    hooked = ("hook gateway_utf8 @ +0x10: MH_OK (a GOT slot)", "hook ws_buffer_frame_a @ +0x10: MH_OK (queued)", "hook ws_buffer_frame_b @ +0x10: MH_OK (queued)",
              "hooks: Discord's session is hooked before its main() runs, in 3 ms", "vpcore loaded: pid=1", "cinder: crash reports off (gate patched)")
    start = "12:00:00.001 start: Cinder 1.0.0\n"
    log = start + "".join(f"12:00:00.002 {x}\n" for x in hooked)
    says = lambda text: (startcheck.check(text, "linux") or {})["gateway"][0]
    assert says(log) == "ready"
    assert says(log + start) == "no word"        # (the start before had them)
    assert says(log + "12:00:01.000 gateway: READY MISSED: a made-up reason\n") == "off"
    assert startcheck.check(log.replace("start: Cinder", "x"), "linux") is None


def test_startcheck_names_a_part_that_discord_lost():
    whole, lost = "features: every part that Cinder has for this platform is in", "features: not in this version of Discord: text.typing"
    gone, silent = (startcheck.check(log, "linux") for log in (a_log("linux", {whole}, (lost,)), a_log("linux", {whole})))
    assert gone and gone["parts"] == ("off", lost)
    assert silent and silent["parts"][0] == "no word"


def test_startcheck_says_what_is_off(tmp_path, capsys):
    off = "native page: flex not found on this build, native pages off"
    log = a_log("osx", {"native page: ready", "hook settings_page_dispatch", "inline icons: ready"},
                (off, "settings entry: native pages off, Cinder pages stay empty"))
    path = tmp_path / "cinder.log"
    path.write_text(a_log("osx") + log)                                         # an older, good start above it
    assert startcheck.main([str(path), "--platform", "osx"]) == 1
    said = capsys.readouterr().out
    assert re.search(rf"Cinder's settings pages: +off \({off}\)", said) and re.search(r"Icons and colours in text: +no word", said)
    assert re.search(r"Toasts: +ready", said) and "PlatformIndicators" in said
    path.write_text(log + a_log("osx"))
    assert startcheck.main([str(path), "--platform", "osx"]) == 0
    path.write_text("12:00:00.001 something else\n")
    assert startcheck.main([str(path), "--platform", "osx"]) == 2
    failed = startcheck.check(a_log("win", {"toast: hook "}, ("toast: hook MH_ERROR_NOT_EXECUTABLE",)), "win")["toasts"]
    assert failed == ("off", "toast: hook MH_ERROR_NOT_EXECUTABLE")


# written by changes to the runtime that aren't in main yet
SOON = ("own requests off", "hooks: batch ", "start: Cinder ")


def test_startcheck_knows_the_runtimes_lines():
    text = {p: "" for p in startcheck.LINES}
    for folder, folders, files in os.walk(RUNTIME):
        folders[:] = [d for d in folders if d not in ("third_party", "node_modules", "test", "out")]
        for fn in files:
            if fn.endswith((".cpp", ".mm")):
                with open(os.path.join(folder, fn), encoding="utf-8", errors="replace") as f:
                    src = f.read()
                for p in text:
                    text[p] += for_platform(src, p) if "platform" not in folder else src
    for platform, features in startcheck.LINES.items():
        logged = re.sub(r'"\s*"', "", text[platform])                            # one text may be written in two pieces
        # not "events": without it they only come later, and the log has no word for a wrong one
        listed = set(next(v for k, v in mn.NEEDS.items() if k[0] == platform)) - {"events", "base"}
        only_here = {"win": {"hooks", "plugincode", "gateway", "emojimenu", "voicerows", "pictures"}, "linux": {"gateway", "wake", "parts", "pictures"}}
        assert set(features) == listed | only_here.get(platform, set()) and set(features) <= set(startcheck.NAMES)
        assert startcheck.START[platform] in SOON or startcheck.START[platform] in logged
        for feature, grouped in startcheck.IN_GROUPS.get(platform, {}).items():
            assert feature in features and all(f'"{n.removeprefix("ui_site_")}"' in text[platform] for n in grouped)
        for needed, off in features.values():
            for piece in (w for x in needed for w in x.split("|")):
                if piece.startswith("hook "):
                    assert f'"{piece[5:]}"' in text[platform] or piece[5:].removeprefix("ui_site_") in logged, piece
                else:
                    assert piece.startswith(SOON) or piece in logged or re.sub("(found|ready)$", "%s", piece) in logged, piece
            for piece in off:
                if piece != "site settings_footer" and piece not in SOON:   # "ui: site %s not found on this build"; the Mac says it soon
                    assert piece in logged, f"{platform}: nothing logs {piece!r}"


def test_startcheck_reads_the_old_log_only_without_a_new_one(tmp_path, capsys):
    """An update leaves vpcore.log (the log's name before 1.0.0) where it is: it is read while there is no cindercore.log."""
    new, old = a_log("win"), "12:00:00.001 x\n"
    (tmp_path / "vpcore.log").write_text(new, encoding="utf-8")
    for given in (tmp_path, tmp_path / "cindercore.log"):
        assert startcheck.log_path(str(given)) == str(tmp_path / "vpcore.log")
        assert startcheck.main([str(given), "--platform", "win"]) == 0
    (tmp_path / "vpcore.log").write_text(old, encoding="utf-8")
    (tmp_path / "cindercore.log").write_text(new, encoding="utf-8")
    assert startcheck.log_path(str(tmp_path)) == str(tmp_path / "cindercore.log")
    assert startcheck.main([str(tmp_path), "--platform", "win"]) == 0
    assert startcheck.log_path(str(tmp_path / "vpcore.log")) == str(tmp_path / "vpcore.log")
    capsys.readouterr()
