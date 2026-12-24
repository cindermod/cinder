"""Tests for runtime/test/live/bench.py, without a client: python -m pytest tools/test_live_bench.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "runtime", "test", "live"))
import bench as b  # noqa: E402


def test_what_the_screen_showed():
    seen = [(10.0, b"old"), (10.02, b"half"), (10.05, b"new"), (10.09, b"caret"), (10.2, b"new")]
    first, whole = b.milliseconds(seen, 10.0)
    assert round(first) == 20 and round(whole) == 50      # what blinks later doesn't count
    assert b.milliseconds(seen[:1], 10.0) == (None, None)


def log(tmp_path, *lines):
    path = tmp_path / "log"
    path.write_text("".join(json.dumps(d) + "\n" for d in lines) + '{"message": "not fin')
    return str(path)


def test_the_last_session_counts(tmp_path):
    start = lambda pid: {"message": "session start", "fields": {"pid": pid}}
    mark = lambda name, utc: {"message": "startup milestone", "fields": {"milestone": name, "utc": utc}}
    path = log(tmp_path, start(1), mark("ready", "2026-01-01T00:00:00.000Z"), start(2), mark("first_frame", "1970-01-01T00:00:01.250Z"), mark("first_frame", "1970-01-01T00:00:09.000Z"))
    assert b.milestones(b.log_lines(path)) == (2, {"first_frame": 1250})


def test_frames(tmp_path):
    path = log(tmp_path, {"target": "startup", "fields": {}}, {"target": "discord_desktop::perf::frame_detail", "fields": {"draw_ms": 2.5, "present_ms": 1.0}})
    assert b.frames(b.log_lines(path)) == [(2.5, 1.0)]


def test_every_plugin_is_found():
    names = b.plugins()
    assert len(names) > 100 and "NoTrack" in names


def test_table():
    data = {"samples": {"start: ms": {"alone": [100.0] * 5, "cinder": [100.0] * 5, "all": [150.0] * 5}, "cut short": {"alone": [1.0]}}, "failed": ["use, all: no channel"]}
    text = b.table(data)
    assert "| start: ms | 100 (100 to 100) | 100 (100 to 100) | 150 (150 to 150) | +0% (noise) | +50% |" in text
    assert "cut short" not in text and "Failed: use, all: no channel" in text
