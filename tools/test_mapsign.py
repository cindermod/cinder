"""tools/mapsign.py: what the map signer signs, what it refuses, and that it is off. Made-up maps and a
made-up key; no Discord files, no network.  python -m pytest tools/test_mapsign.py"""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mapsign as s  # noqa: E402
import test_mapshape as shapes  # noqa: E402

SEED = s.mapkey.seed_from_password("signer test password")
PUB = s.mapkey.public_key(SEED)
LINUX, MAC, WIN, a_map = shapes.LINUX, shapes.MAC, shapes.WIN, shapes.a_map


@pytest.fixture(autouse=True)
def a_place_for_the_key(tmp_path, monkeypatch):
    monkeypatch.setattr(s.mapkey, "default_path", lambda: str(tmp_path / "private" / "key"))
    for name in ("CREDENTIALS_DIRECTORY", "CINDER_MAP_SIGNING_KEY"):
        monkeypatch.delenv(name, raising=False)


class World:
    def __init__(self, tmp_path, *maps):
        self.source, self.own, self.log = str(tmp_path / "maps"), str(tmp_path / "signed"), []
        os.makedirs(self.source)
        self.now = {(m["discord"]["channel"], m["discord"]["platform"]): m["discord"]["build"] for m in maps}
        for m in maps:
            self.put(m)

    def put(self, m, name=None):
        name = name or s.mapapply.map_name(m["discord"])
        with open(os.path.join(self.source, name), "w", encoding="ascii") as f:
            f.write(m if isinstance(m, str) else json.dumps(m))
        return name

    def poll(self, channels, platforms, arches):
        build = self.now.get((channels[0], platforms[0]))
        return ([{"build": build}] if build else []), []

    def run(self, sign=True, load_key=lambda path: SEED):
        self.log = []
        return s.run(self.source, self.own, sign, poll=self.poll, load_key=load_key, log=self.log.append, pubkey=PUB)

    def on(self):
        assert s.switch(self.own, True, ask=lambda text: s.PHRASE, terminal=True) == 0

    def signed(self):
        return sorted(f for f in os.listdir(self.own) if f != s.SWITCH) if os.path.isdir(self.own) else []


def test_good_maps_of_each_system():
    for system in (LINUX, MAC, WIN):
        for channel in shapes.s.CHANNELS:
            m = a_map(system, channel)
            assert s.check(s.mapapply.map_name(m["discord"]), m) is None, (system, channel)


def test_it_is_off_until_a_person_switches_it_on(tmp_path, capsys):
    w = World(tmp_path, a_map())
    no_key = lambda path: 1 / 0                                  # noqa: E731  (it isn't even opened)
    assert w.run(load_key=no_key) == 5 and w.signed() == [] and "switched off" in w.log[-1] and "maintainer only" in w.log[-1]
    assert w.run(sign=False, load_key=no_key) == 0 and "would be signed" in w.log[0]
    assert s.switch(w.own, True, ask=lambda text: s.PHRASE, terminal=False) == 1                 # a script
    assert s.switch(w.own, True, ask=lambda text: "yes", terminal=True) == 1                     # not the sentence
    assert not s.is_on(w.own) and w.run(load_key=no_key) == 5
    os.makedirs(w.own, exist_ok=True)
    os.makedirs(os.path.dirname(s.switch_path()), mode=0o700)
    for odd in ("", "[]", '{"on": true}', '{"on": "yes"}', json.dumps({"on": s.PHRASE})):
        with open(s.switch_path(), "w") as f:
            f.write(odd)
        assert not s.is_on(w.own)
    w.on()
    assert w.run(sign=False, load_key=no_key) == 0 and w.signed() == []                          # check never signs
    assert w.run() == 0 and w.signed() == ["stable-linux-x64-2.0.100.json"]
    assert s.switch(w.own, False) == 0 and not s.is_on(w.own)
    assert s.main(["sign", "--from", w.source, "--to", w.own]) in (1, 5)


def test_it_signs_what_it_checked_into_its_own_folder(tmp_path):
    w = World(tmp_path, a_map(), a_map(WIN), a_map(MAC, "ptb"))
    w.on()
    before = {f: open(os.path.join(w.source, f), "rb").read() for f in os.listdir(w.source)}
    assert w.run() == 0 and len(w.signed()) == 3
    for name in w.signed():
        with open(os.path.join(w.own, name)) as f:
            m = json.load(f)
        assert s.mapapply.check_signature(m, PUB) and {**m, "signature": None} == json.loads(before[name])
    assert before == {f: open(os.path.join(w.source, f), "rb").read() for f in os.listdir(w.source)}
    assert w.run(load_key=lambda p: 1 / 0) == 0 and "Nothing to sign." in w.log                 # all done already
    changed = a_map()
    changed["fields"]["menu_ctx_message"] = 72
    w.put(changed)
    assert w.run(load_key=lambda p: 1 / 0) == 1 and "another map of this build is signed already" in w.log[0]


def test_a_key_that_does_not_work(tmp_path):
    w = World(tmp_path, a_map())
    w.on()

    def none(path):
        raise s.mapkey.KeyStoreError("no stored signing key")
    assert w.run(load_key=none) == 2 and w.signed() == []
    assert w.run(load_key=lambda p: s.mapkey.seed_from_password("another")) == 2 and w.signed() == []


def test_only_the_build_discord_offers_now(tmp_path):
    w = World(tmp_path, a_map())
    w.on()
    w.now = {("stable", "linux"): "2.0.101"}
    assert w.run() == 1 and "Discord offers 2.0.101 now" in w.log[0]
    w.now = {}
    assert w.run() == 1 and "no build for it" in w.log[0]

    def down(*a):
        raise OSError("no network")
    w.poll = down
    assert w.run() == 1 and "can't be asked" in w.log[0] and w.signed() == []


def test_files_that_are_not_maps(tmp_path):
    w = World(tmp_path, a_map(MAC))
    w.on()
    good = json.dumps(a_map())
    w.put("{" * 100000, "a.json")
    w.put("[" * 100000, "b.json")
    w.put("[]", "c.json")
    w.put(" " * (300 << 10), "d.json")
    w.put(good, "stable-linux-x64-2.0.101.json")                                                 # another build's name
    w.put(good[:-1] + ', "status": "verified-static"}', "stable-linux-x64-2.0.100.json")         # which one counts?
    w.put(good.replace("0x1f00", "0x1f00\\u00e9", 1), "e.json")
    w.put(good.replace(": 64", ": 64.5"), "f.json")
    w.put(good.replace(": 64", ": NaN"), "g.json")
    os.mkdir(os.path.join(w.source, "h.json"))
    os.mkdir(os.path.join(w.source, "sub"))
    n = 10
    try:
        os.symlink(os.path.join(w.source, "stable-osx-arm64-2.0.100.json"), os.path.join(w.source, "i.json"))
        n += 1
    except OSError:                                              # Windows without the right to make links
        pass
    if hasattr(os, "mkfifo"):
        os.mkfifo(os.path.join(w.source, "j.json"))              # reading it would wait forever
        n += 1
    assert w.run() == 1 and w.signed() == ["stable-osx-arm64-2.0.100.json"]
    assert len([x for x in w.log if ": not signed: " in x]) == n, w.log


def test_one_bad_file_never_stops_the_others(tmp_path, monkeypatch):
    """Lists and numbers where a name belongs, and an error nobody thought of."""
    w = World(tmp_path, a_map(), a_map(WIN))
    w.on()
    n = 0
    for key in ("channel", "platform", "arch", "build"):
        for v in (["stable"], {"a": 1}, 5, None):
            m = a_map()
            m["discord"][key] = v
            w.put(m, f"stable-linux-x64-2.0.{n}.json")
            n += 1
    w.put({**a_map(), "discord": ["stable"]}, "stable-linux-x64-3.0.json")
    assert w.run() == 1 and w.signed() == ["stable-linux-x64-2.0.100.json", "stable-win-x64-2.0.100.json"]
    assert len([x for x in w.log if ": not signed: " in x]) == n + 1
    real = s.mapshape.check

    def broken(name, m, *a):
        if "linux" in name:
            raise ZeroDivisionError
        return real(name, m, *a)
    monkeypatch.setattr(s.mapshape, "check", broken)
    w = World(tmp_path / "again", a_map(), a_map(WIN))
    w.on()
    assert w.run() == 1 and w.signed() == ["stable-win-x64-2.0.100.json"] and "ZeroDivisionError" in "".join(w.log)


def test_the_same_check_as_by_hand(tmp_path):
    """tools/test_mapshape.py has the many cases; here, that the signer asks it."""
    many, phone = a_map(WIN), a_map(("android", "arm64"), build="359020")
    many["edits"].append(shapes.edit(shapes.s.MEDIA, "krisp-host-check", 0x3000, *shapes.JUMP))
    w = World(tmp_path, many, phone, a_map(status="verified"))
    w.on()
    assert w.run() == 1 and w.signed() == []
    log = "\n".join(w.log)
    assert "krisp-host-check isn't what the patcher does" in log and "the maintainer does that by hand" in log and "status 'verified'" in log


def test_the_switch_is_the_signers_own(tmp_path):
    """What lies in the folders others may write to doesn't switch anything on, and it counts for one folder."""
    w = World(tmp_path, a_map())
    os.makedirs(w.own)
    for folder in (w.own, w.source):
        with open(os.path.join(folder, s.SWITCH), "w") as f:
            json.dump({"on": s.PHRASE, "to": os.path.realpath(w.own)}, f)
    assert not s.is_on(w.own)
    w.on()
    assert s.is_on(w.own) and not s.is_on(w.source)
    if os.name != "nt":
        for path, mode in ((s.switch_path(), 0o666), (os.path.dirname(s.switch_path()), 0o777)):
            before = os.stat(path).st_mode & 0o777
            os.chmod(path, mode)
            assert not s.is_on(w.own), path
            os.chmod(path, before)
            assert s.is_on(w.own)


def test_a_key_somewhere_else_leaves_a_note(tmp_path):
    import mapjob
    assert mapjob.key_here({}) is None
    s.mapkey.store(SEED, str(tmp_path / "other" / "key"), pubkey=PUB, dpapi=False)
    assert mapjob.key_here({}) == s.mapkey.note_path()
    with open(s.mapkey.note_path(), "rb") as f:
        note = f.read()
    assert b"other" in note and s.base64.b64encode(SEED) not in note
    s.mapkey.store(SEED, None, pubkey=PUB, dpapi=False)
    assert mapjob.key_here({}) == s.mapkey.default_path()
