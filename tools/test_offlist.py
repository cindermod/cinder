"""tools/offlist.py: saying what a list turns off, refusing what can't be, and signing it; and publishing it
(tools/mappublish.py). A made-up key and temporary folders."""
import base64
import hashlib
import json
import os
import re
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mappublish  # noqa: E402
import offlist  # noqa: E402
import brokenlist  # noqa: E402
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import mapimpact  # noqa: E402
import mapkey  # noqa: E402

SEED = hashlib.sha256(b"off list test key").digest()
PUB = base64.b64encode(ed25519.public_key(SEED)).decode()
ENTRY = {"platform": "windows", "build": "2.0.101321", "plugins": ["PinDMs"], "symbols": ["dm_sort_key"],
         "why": "Discord changed its list of chats", "fixed_in": "0.56.0"}


def draft(tmp_path, *entries, **more):
    path = str(tmp_path / "list.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"entries": list(entries), **more}, f)
    return path


def run(*args, now=1000, ask=lambda: SEED, server="same"):
    said = []
    code = offlist.main(list(args), ask=ask, pubkey=PUB, now=lambda: now, log=said.append, server=lambda: now if server == "same" else server)
    return code, "\n".join(said)


def read(path):
    with open(path, "rb") as f:
        return brokenlist.parse(f.read(), PUB)


def test_it_says_what_is_turned_off_before_it_asks(tmp_path):
    said = []

    def ask():
        text = "\n".join(said)
        assert "On Windows, in Discord 2.0.101321 only:" in text and "off: the plugin PinDMs" in text
        assert "CAREFUL: it protects that you are typing" in text                   # SilentTyping
        assert "Discord changed its list of chats" in text and "Until: Cinder 0.56.0" in text
        return SEED
    path = draft(tmp_path, {**ENTRY, "plugins": ["PinDMs", "SilentTyping"]})
    assert offlist.main(["sign", path], ask=ask, pubkey=PUB, now=lambda: 1000, log=said.append, server=lambda: 1000) == 0
    m = read(tmp_path / "broken.json")
    assert m["made"] == 1000 and m["entries"][0]["plugins"] == ["PinDMs", "SilentTyping"]


def test_a_plugin_the_symbol_stops_but_the_list_forgets_is_named(tmp_path):
    code, text = run("show", draft(tmp_path, {**ENTRY, "plugins": []}))
    assert code == 0 and "may stop the plugin PinDMs too" in text
    assert os.listdir(str(tmp_path)) == ["list.json"]               # show writes nothing


def test_changes_and_order(tmp_path):
    path = draft(tmp_path, ENTRY)
    assert run("sign", path)[0] == 0
    code, text = run("sign", draft(tmp_path), now=5)                # everything back on; a clock that is behind
    assert code == 0 and "everything comes back on" in text and "Back on: PinDMs" in text
    assert read(tmp_path / "broken.json")["made"] == 1001 and read(tmp_path / "broken.json")["entries"] == []


def test_without_the_key_nothing_is_written(tmp_path):
    def no():
        raise mapkey.KeyStoreError("that key isn't the one")

    def stop():
        raise KeyboardInterrupt
    path = draft(tmp_path, ENTRY)
    for ask in (no, stop, lambda: bytes(32)):                       # the last: not the map key
        assert run("sign", path, ask=ask)[0] == 1
        assert os.listdir(str(tmp_path)) == ["list.json"]


@pytest.mark.parametrize("change, why", [
    ({"plugins": ["NoTrack"]}, "can't be turned off"), ({"plugins": ["Settings"]}, "can't be turned off"), ({"plugins": ["Updater"]}, "can't be turned off"),
    ({"plugins": ["PinDm"]}, "no plugin"), ({"features": ["settings.pages"]}, "Cinder needs it"), ({"features": ["http.block"]}, "Cinder needs it"),
    ({"features": ["slot.settingsFooter"]}, "Cinder needs it"), ({"symbols": ["ui_site_settings_footer"]}, "Cinder needs it"),
    ({"symbols": ["toast_show"]}, "Cinder needs it"), ({"symbols": ["theme_current"]}, "Cinder needs it"),
    ({"features": ["nope"]}, "no feature"), ({"symbols": ["ui_div"]}, "Cinder needs it"), ({"symbols": ["nope"]}, "no symbol"),
    ({"platform": "linux"}, "platform"), ({"build": "newest"}, "build"), ({"build": None}, "build"), ({"why": ""}, "why"), ({"why": "é"}, "why"),
    ({"why": "x" * 201}, "why"), ({"why": "a\n"}, "why"), ({"fixed_in": "soon"}, "fixed_in"), ({"note": 1}, "unknown note"), ({"type": "off"}, "unknown type"),
    ({"plugins": "PinDMs"}, "list of names"), ({"plugins": ["PinDMs", "PinDMs"]}, "twice"), ({"plugins": [], "symbols": []}, "turns nothing off"),
])
def test_refused(tmp_path, capsys, change, why):
    def never():
        raise AssertionError("asked for the key")
    assert run("sign", draft(tmp_path, {**ENTRY, **change}), ask=never)[0] == 1
    assert why in capsys.readouterr().err


def test_the_same_names_are_needed_here_and_in_the_runtime():
    for heading, on in (("Startup safety", True), ("Native pages", True), ("Notices:", True), ("Native plugins", False), ("Plugin element sites", False)):
        [names] = [[n for n, *_ in group if n != "ui_site_settings_footer"] for title, group in cinder_symbols.GROUPS if title.startswith(heading)]
        assert names and all(bool(offlist.NEEDED_SYMBOLS.fullmatch(n)) == on for n in names), heading
    cpp = os.path.join(offlist.REPO, "runtime", "core", "broken.cpp")
    if os.path.exists(cpp):
        with open(cpp, encoding="utf-8") as f:
            text = f.read()
        body = text[text.index("bool cinder_broken_needed_symbol("):text.index("BrokenList cinder_broken_parse(")]
        prefixes, names = (re.findall(r'"([^"]+)"', re.search(k + r"\[\] = \{([^}]*)\}", body).group(1)) for k in ("kPrefixes", "kNames"))
        assert 'name == "ui_site_settings_footer"' in body
        for n, *_ in cinder_symbols.DECLS:
            there = n == "ui_site_settings_footer" or not n.startswith(("ui_site_", "ui_node_")) and (n in names or n.startswith(tuple(prefixes)))
            assert there == bool(offlist.NEEDED_SYMBOLS.fullmatch(n)), n


PAINT = "text_paint, wrapped_line_paint, shaped_line_paint, shaped_line_paint_runs, rich_text_glyph_runs"


def still_in(tmp_path, plugin, symbols="", *more):
    """{what stays hooked: the rest of its line}, as show says it for one plugin with these symbols."""
    entry = {**ENTRY, "plugins": [plugin], "symbols": symbols.split(", ") if symbols else []}
    code, text = run("show", draft(tmp_path, entry, *more))
    assert code == 0
    lines = iter(text.split("\n"))
    if not any(line.startswith((f"  CAREFUL: {plugin} has no hook of its own", f"  CAREFUL: {plugin}'s own hooks go out, but these stay in")) for line in lines):
        assert "stay in" not in text
        return {}
    out = {}
    for line in lines:
        if not line.startswith("    "):
            break
        what, rest = line.strip().split(": ", 1)
        out[what] = rest
    return out


@pytest.mark.parametrize("plugin, what, symbols", [
    ("RoleColorEverywhere", "names in a voice channel", "voice_name_leaf, voice_user_row"), ("RoleColorEverywhere", "the painting of text", PAINT),
    ("ForceOwnerCrown", "names in the member list", "member_row_a, member_row_b, member_row_c"), ("MessageLogger", "the painting of text", PAINT),
    ("LoadingQuotes", "the loading screen", "loading_tip_text"), ("PictureInPicture", "the check for Discord's experiments", "experiment_eval_bool"),
])
def test_a_plugin_whose_hook_stays_in_is_named_with_the_symbols(tmp_path, plugin, what, symbols):
    said = still_in(tmp_path, plugin)
    assert said[what] == f'add to "symbols": {symbols}'
    # one hook named: only that one is no longer said
    assert still_in(tmp_path, plugin, symbols) == {k: v for k, v in said.items() if k != what}
    first, _, rest = symbols.partition(", ")
    if rest:                                                        # half of one: the other half is still in
        assert still_in(tmp_path, plugin, first)[what] == f'add to "symbols": {rest}'
    # all of them named, as told: nothing left to say
    named = ", ".join(dict.fromkeys(s for v in said.values() for s in v.split(": ", 1)[1].split(", ")))
    assert still_in(tmp_path, plugin, named) == {}
    # named in another entry for the same Discord: fine too; for another Discord: not
    for build, left in (("2.0.101321", {}), ("2.0.5", said)):
        assert still_in(tmp_path, plugin, "", {**ENTRY, "build": build, "plugins": [], "symbols": named.split(", ")}) == left


def test_typing_tweaks_alone(tmp_path):
    said = still_in(tmp_path, "TypingTweaks")                       # it colours names where text is painted, not in voice rows
    assert said == {"the painting of text": f'add to "symbols": {PAINT}', "the making of short texts": "Cinder needs that one, only an update can help"}


def test_role_colors_with_only_the_voice_rows_named(tmp_path):
    assert still_in(tmp_path, "RoleColorEverywhere", "voice_name_leaf, voice_user_row") == {"the painting of text": f'add to "symbols": {PAINT}'}


@pytest.mark.parametrize("plugin", ["PlatformIndicators", "UserVoiceShow"])
def test_names_in_private_chats_and_icons_next_to_names(tmp_path, plugin):
    said = still_in(tmp_path, plugin)
    assert said["names in the list of private chats"] == 'add to "symbols": dm_row_render'
    assert said["names with an effect"] == 'add to "symbols": display_name_paint, display_name_paint_40, display_name_glyphs'
    assert said["the painting of text"] == f'add to "symbols": {PAINT}'
    assert "names in the list of private chats" not in still_in(tmp_path, "ForceOwnerCrown")      # servers only


def test_the_menu_of_a_role(tmp_path):
    assert "menu_role_open" in still_in(tmp_path, "BetterRoleContext")["the menus of users, channels and servers"]


@pytest.mark.parametrize("plugin", ["ViewIcons", "BiggerStreamPreview", "SpotifyControls"])
def test_a_picture_opens_in_a_pop_up_window(tmp_path, plugin):
    assert still_in(tmp_path, plugin)["pop-up windows"] == 'add to "symbols": workspace_lookup'


def test_icons_in_the_channel_list(tmp_path):
    assert still_in(tmp_path, "ShowHiddenChannels")["the painting of text"] == f'add to "symbols": {PAINT}'


def test_a_plugin_with_hooks_of_its_own_can_leave_shared_ones_in(tmp_path):
    said = still_in(tmp_path, "PinDMs", "dm_sort_key")
    assert said["pop-up windows"] == 'add to "symbols": workspace_lookup' and "dm_row_render" in said["the space above private chats"]
    assert still_in(tmp_path, "CharacterCounter") == {"the making of short texts": "Cinder needs that one, only an update can help"}
    text = run("show", draft(tmp_path, {**ENTRY, "plugins": ["PinDMs"]}))[1]
    assert "PinDMs's own hooks go out, but these stay in" in text
    assert still_in(tmp_path, "ReplyTimestamp") == {}


@pytest.mark.parametrize("plugin_until, symbols_until, told", [
    ("0.57.0", "0.56.0", True), ("0.57.0", "0.57.0", False), ("0.9.0", "0.10.0", False), ("0.57.0", None, False), (None, "0.57.0", True), (None, None, False),
])
def test_symbols_that_come_back_earlier_dont_count(tmp_path, plugin_until, symbols_until, told):
    def entry(until, **names):
        e = {"platform": "windows", "build": "2.0.101321", "why": "Moved", **names}
        return {**e, "fixed_in": until} if until else e
    code, text = run("show", draft(tmp_path, entry(plugin_until, plugins=["LoadingQuotes"]), entry(symbols_until, symbols=["loading_tip_text"])))
    assert code == 0 and ("CAREFUL: LoadingQuotes" in text) == told


def test_a_plugin_without_a_known_shared_hook_is_said(tmp_path):
    for plugin in ("NoF1", "GifPaste", "ReplyTimestamp"):
        code, text = run("show", draft(tmp_path, {**ENTRY, "plugins": [plugin], "symbols": []}))
        assert code == 0 and f"no shared hook known for {plugin}, check by hand" in text and "CAREFUL" not in text
    assert "check by hand" not in run("show", draft(tmp_path, {**ENTRY, "plugins": ["LoadingQuotes"], "symbols": ["loading_tip_text"]}))[1]


def test_the_table_of_shared_hooks_is_right():
    # every symbol in the table exists, and somewhere in the runtime
    for what, _, symbols in mapimpact.HOOKS:
        assert all(cinder_symbols.is_declared(s) for s in symbols), what
    index = mapimpact.index()
    assert set(mapimpact.hooks(set(index), "win")) == set(index)


def test_a_clock_that_is_wrong_signs_nothing(tmp_path, capsys):
    day, t = offlist.DAY, 1_800_000_000
    out = str(tmp_path / "broken.json")
    path = draft(tmp_path, ENTRY)

    def never():
        raise AssertionError("asked for the key")

    def no(why, *more, **kw):
        assert run("sign", path, *more, ask=never, **kw)[0] == 1
        assert why in capsys.readouterr().err
    no("Set the clock right", now=t + 400 * day, server=t)
    no("Set the clock right", "--time-is-right", now=t + 400 * day, server=t)
    no("can't be asked for the time", now=t, server=None)
    assert not os.path.exists(out)
    assert run("sign", path, "--time-is-right", now=t, server=None)[0] == 0
    assert run("sign", path, now=t + day, server=None)[0] == 0                  # a day after the list in use
    no("more than a day after the list in use", now=t + 3 * day, server=None)
    no("the list in use was made at", now=t - day, server=t - day)              # it is from two days ahead
    assert run("sign", path, "--time-is-right", now=t - day, server=t - day)[0] == 0
    assert read(out)["made"] == t + day + 1                                     # and yet counts as newer


def test_publishing(tmp_path):
    maps, tree, out = tmp_path / "maps", str(tmp_path / "tree"), str(tmp_path / "out")
    maps.mkdir()
    path = draft(tmp_path, ENTRY)
    signed = str(maps / "broken.json")
    assert run("sign", path, "--out", signed, now=1000)[0] == 0
    assert mappublish.publish([str(maps)], tree, pubkey=PUB) == ([], [])
    assert sorted(os.listdir(tree)) == ["broken.json", "index.json"]
    with open(os.path.join(tree, "index.json")) as f:
        assert json.load(f)["maps"] == []                           # not a map
    assert mappublish.stage(tree, out, pubkey=PUB) == []
    sent = [os.path.basename(p) for cmd in mappublish.upload_commands(out, "user@host:/maps", have_rsync=True) for p in cmd if p.endswith(".json")]
    assert sent == ["broken.json", "index.json"]
    # an older one, or one that isn't signed, never replaces it
    old = str(tmp_path / "old")
    os.makedirs(old)
    assert run("sign", path, "--out", os.path.join(old, "broken.json"), now=500)[0] == 0
    assert [w for _, w in mappublish.publish([old], tree, pubkey=PUB)[1]] == ["older than the list in the tree"]
    with open(os.path.join(old, "broken.json"), "w") as f:
        f.write("{}")
    assert len(mappublish.publish([old], tree, pubkey=PUB)[1]) == 1
    assert read(os.path.join(tree, "broken.json"))["made"] == 1000
    # one that was changed in the tree is not sent
    with open(os.path.join(tree, "broken.json"), "w") as f:
        f.write("{}")
    with pytest.raises(mappublish.UploadError):
        mappublish.stage(tree, str(tmp_path / "out2"), pubkey=PUB)
