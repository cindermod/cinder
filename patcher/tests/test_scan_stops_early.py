"""Setup and the launcher end a local scan at the first function Cinder can't do without that isn't there; whoever wants the
whole list (the map tools) gets it. On a made-up Discord with made-up finders.
"""
import json
import os
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import fields  # noqa: E402
import phxpatch as P  # noqa: E402
import update  # noqa: E402

NAMES = ["need_a", "extra_a", "need_b", "extra_b", "need_c"]


class Image:
    def __init__(self, path):
        self.path, self.is_elf = path, False
        with open(path, "rb") as f:
            self.data = f.read()

    def rva_to_off(self, rva):
        return rva


@pytest.fixture
def scan(tmp_path, monkeypatch, capsys):
    """scan(missing, **build's arguments) -> (exit code, names looked for, build.json, log, the kept results)"""
    source, out, detail = tmp_path / "Discord", tmp_path / "builds", tmp_path / "detail.txt"
    app = source / "phoenix-2.0.7"
    app.mkdir(parents=True)
    for n in ("Discord.exe", "discord_media_core.dll"):
        (app / n).write_bytes(n.encode() * 20)
    looked, missing = [], []

    def finder(name):
        def find(img):
            looked.append(name)
            if name in missing:
                raise P.PatchError(f"{name}: expected 1, found 0")
            return 1 + NAMES.index(name)
        return find
    monkeypatch.setattr(P, "Image", Image)
    monkeypatch.setattr(P, "plan", lambda img, optional=(): ([], []))
    monkeypatch.setattr(P, "SYMBOLS", [(n, finder(n), "discord.exe") for n in NAMES])
    monkeypatch.setattr(P, "OPTIONAL_SYMBOLS", {"extra_a", "extra_b"})
    monkeypatch.setattr(P, "LAYOUT_CHECKS", {})
    monkeypatch.setattr(P, "_anchor", lambda img, name: (None, ""))
    monkeypatch.setattr(fields, "fields", lambda img, syms: (looked.append("fields"), ({}, []))[1])

    def run(*names, **kw):
        missing[:], looked[:] = names, []
        rc = update.build(source=str(source), out=str(out), version="2.0.7", force=True, no_runtime=True, use_maps=False,
                          detail=str(detail), **kw)
        info = next(iter(sorted(out.glob("phoenix-2.0.7*/build*.json"), key=os.path.getmtime, reverse=True)))
        cache = out / "symbols-cache.json"
        return rc, list(looked), json.loads(info.read_text()), capsys.readouterr().out, json.loads(cache.read_text()) if cache.exists() else {}
    run.detail = detail
    return run


def test_it_stops_at_a_function_that_is_needed(scan):
    rc, looked, info, log, kept = scan("extra_a", "need_b", stop_early=True)
    assert rc == 1 and looked == ["need_a", "extra_a", "need_b"]                            # no fields either
    assert [e["patch"] for e in info["errors"]] == ["symbol:need_b"] and info["scan"]["stopped_after"] == 3
    assert [m["id"] for m in info["scan"]["missing"]] == ["extra_a", "need_b"]              # the others weren't looked for
    assert "[symbol:need_b] FAILED: need_b: expected 1, found 0" in log                     # what the launcher gives as the reason
    assert "stopped after 3 of 5 functions: Cinder can't do without need_b" in log
    assert scan.detail.read_text().splitlines()[-1].split("\t") == ["done", "1", "5", "extra_a", "need_b"]
    assert kept == {}                                                                       # half a scan isn't kept for later


def test_it_goes_on_when_only_extras_are_missing(scan):
    rc, looked, info, log, kept = scan("extra_a", "extra_b", stop_early=True)
    assert rc == 0 and looked == NAMES + ["fields"] and info["status"] == "ok"
    assert "stopped" not in log and "stopped_after" not in info["scan"] and len(kept) == 1


def test_the_map_tools_get_the_whole_list(scan):
    rc, looked, info, log, kept = scan("need_a", "extra_b", "need_c")
    assert rc == 1 and looked == NAMES + ["fields"] and len(kept) == 1
    assert [e["patch"] for e in info["errors"]] == ["symbol:need_a", "symbol:need_c"] and "stopped" not in log


def test_a_whole_scan_that_was_kept_is_used(scan):
    scan("need_a", "need_c")
    rc, looked, info, _, _ = scan("need_a", "need_c", stop_early=True)
    assert rc == 1 and looked == ["fields"] and [e["patch"] for e in info["errors"]] == ["symbol:need_a", "symbol:need_c"]


def test_the_last_one_is_no_early_stop(scan):
    rc, looked, info, log, kept = scan("need_c", stop_early=True)
    assert rc == 1 and looked == NAMES + ["fields"] and "stopped" not in log and len(kept) == 1


def test_a_function_that_may_turn_up_late_is_waited_for(scan, monkeypatch):
    import anchor_rules
    monkeypatch.setattr(P, "VIA", {"need_b": []})
    monkeypatch.setattr(anchor_rules, "resolve_via", lambda img, rules, known: (3, ""))
    rc, looked, info, _, _ = scan("need_b", stop_early=True)
    assert rc == 0 and looked == NAMES + ["fields"] and "need_b" in info["symbols"]


def test_nothing_needed_is_found_late_today():
    """Else the scan couldn't end at it."""
    assert not {n for n, _, file in P.SYMBOLS if file == "discord.exe" and n not in P.OPTIONAL_SYMBOLS} & set(P.VIA)
