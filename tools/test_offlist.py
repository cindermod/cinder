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


def run(*args, now=1000, ask=lambda: SEED):
    said = []
    code = offlist.main(list(args), ask=ask, pubkey=PUB, now=lambda: now, log=said.append)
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
    assert offlist.main(["sign", path], ask=ask, pubkey=PUB, now=lambda: 1000, log=said.append) == 0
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
        [names] = [[n for n, *_ in group] for title, group in cinder_symbols.GROUPS if title.startswith(heading)]
        assert names and all(bool(offlist.NEEDED_SYMBOLS.fullmatch(n)) == on for n in names), heading
    cpp = os.path.join(offlist.REPO, "runtime", "core", "broken.cpp")
    if os.path.exists(cpp):
        with open(cpp, encoding="utf-8") as f:
            text = f.read()
        body = text[text.index("bool cinder_broken_needed_symbol("):text.index("BrokenList cinder_broken_parse(")]
        prefixes, names = (re.findall(r'"([^"]+)"', re.search(k + r"\[\] = \{([^}]*)\}", body).group(1)) for k in ("kPrefixes", "kNames"))
        for n, *_ in cinder_symbols.DECLS:
            there = not n.startswith(("ui_site_", "ui_node_")) and (n in names or n.startswith(tuple(prefixes)))
            assert there == bool(offlist.NEEDED_SYMBOLS.fullmatch(n)), n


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
