"""Offline publication rehearsal. Synthetic signed records only, no user key store or client."""
import json
import os
from pathlib import Path
import sys
import types

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mapkey
import patchmap
import mapapply


def test_two_generations(tmp_path):
    pytest.importorskip("nacl.signing")
    old, new = os.urandom(32), os.urandom(32)
    old_pin, new_pin = mapkey.public_key(old), mapkey.public_key(new)
    current = tmp_path / "current"

    def stage(name, seed, pin):
        root = tmp_path / name
        root.mkdir()
        entries = ["one.json", "two.json"]
        for entry in entries:
            record = patchmap.sign_map({"fixture": entry, "generation": name}, seed)
            assert mapapply.check_signature(record, pin)
            (root / entry).write_text(json.dumps(record))
        (root / "index.json").write_text(json.dumps(entries))
        return root

    def switch(root):
        pending = tmp_path / "pending"
        pending.symlink_to(root, target_is_directory=True)
        os.replace(pending, current)

    def verify(root, pin):
        return [mapapply.check_signature(json.loads((root / f).read_bytes()), pin)
                for f in json.loads((root / "index.json").read_bytes())]

    if os.name == "nt":
        pytest.skip("directory switch rehearsal needs POSIX symlinks")
    a = stage("a", old, old_pin)
    switch(a)
    yes, no = [True, True], [False, False]
    assert verify(current, old_pin) == yes
    assert verify(current, new_pin) == no
    cached = (current / "one.json").read_bytes()
    b = stage("b", new, new_pin)
    assert verify(b, new_pin) == yes
    with (current / "one.json").open("rb") as started:
        switch(b)
        assert started.read() == cached
    assert verify(current, new_pin) == yes
    assert verify(current, old_pin) == no
    assert verify(a, old_pin) == yes
    assert mapapply.check_signature(json.loads(cached), old_pin)
    assert not mapapply.check_signature(json.loads(cached), new_pin)
    with pytest.raises(json.JSONDecodeError):
        json.loads(cached[:len(cached) // 2])
    switch(a)
    assert verify(current, old_pin) == yes
    assert verify(current, new_pin) == no
    assert verify(b, new_pin) == yes


def test_wrong_entry_leaves_store_untouched(tmp_path, monkeypatch, capsys):
    import mappipeline
    pin = mapkey.public_key(os.urandom(32))
    monkeypatch.setitem(sys.modules, "map_pubkey", types.SimpleNamespace(PUBLIC_KEY=pin))
    prompts = []
    monkeypatch.setattr(mappipeline.getpass, "getpass", lambda prompt: prompts.append(prompt) or "fixture typo")
    store = tmp_path / "fixture"
    store.write_bytes(b"untouched")
    assert mappipeline.main(["key-setup", "--key-store", str(store)]) == 1
    assert prompts == [f"Password of the Bitwarden item '{mappipeline.KEY_ITEM}': "]
    out = capsys.readouterr()
    assert out.err.strip() == "that password doesn't give the key in patcher/map_pubkey.py: nothing was stored"
    assert not out.out
    assert store.read_bytes() == b"untouched"
