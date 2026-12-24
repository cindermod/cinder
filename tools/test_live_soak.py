"""Tests for runtime/test/live/soak.py, without a client: python -m pytest tools/test_live_soak.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import os
import random
import sys
from types import SimpleNamespace

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "runtime", "test", "live"))
import soak as s  # noqa: E402

FINE = """13:22:29.819 hook ws_buffer_frame_a @ +0x12f9bd39: MH_OK
13:22:29.844 js: 130 plugin(s) loaded, 0 failed (QuickJS 0.18.0 (97251ae))
13:22:30.100 js info: plugin OverrideForumDefaults started
13:22:30.200 themes: light theme defaults read (752 colours)
13:22:30.250 themes: mentions have the colour mention-foreground (#cdd7ff in dark)
13:22:31.000 js error: ShikiCodeblocks: could not load the theme TypeError
"""


def test_a_healthy_log_is_quiet():
    assert s.trouble(FINE) == {}


def test_what_counts_as_trouble():
    bad = ["crash? exception c0000005 at discord-phoenix+0x12 (addr 0)", "js error: MessageLogger: TypeError", "display name: fault drawing a name's icons (ignored)",
           "js: 129 plugin(s) loaded, 1 failed (QuickJS)", "clicks: wrapping a message row faulted, message clicks off", "js: a call was cut off by its time budget (20 ms)"]
    log = FINE + "".join(f"13:23:00.00{i} {line}\n" for i, line in enumerate(bad)) + f"13:24:00.000 {bad[1]}\n"
    assert s.trouble(log) == {line: 2 if line == bad[1] else 1 for line in bad}


def test_growth_leaves_out_the_start_and_peaks():
    flat = [(t, 200 + (50 if t % 300 == 0 else 0)) for t in range(600, 3600, 30)]
    assert s.growth([(t, 100 + t / 6) for t in range(0, 600, 30)] + flat) == 0
    assert round(s.growth([(t, 100 + t / 60 * 2) for t in range(0, 3600, 30)]), 2) == 2
    assert s.growth([]) == 0


def test_every_step_exists_and_the_seed_names_them():
    walk = lambda seed: s.Walk(SimpleNamespace(screen=None, rig={"display": ":0"}), random.Random(seed), False)
    assert walk(1).steps() == walk(1).steps() != walk(2).steps()
    assert all(callable(getattr(s.Walk, kind)) for kind in walk(1).steps())
