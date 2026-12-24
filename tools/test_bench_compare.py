"""Tests for runtime/test/bench_compare.py: python -m pytest tools/test_bench_compare.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import json
import os
import random
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "runtime", "test", "bench_compare.py")
sys.path.insert(0, os.path.dirname(SCRIPT))
import bench_compare as b  # noqa: E402


def samples(middle, spread, n=15, seed=1):
    r = random.Random(seed)
    return [middle + r.uniform(-spread, spread) for _ in range(n)]


def test_a_difference_counts_only_outside_the_noise():
    change, real = b.compare(samples(100, 5), samples(50, 5, seed=2))
    assert real and -55 < change < -45
    assert not b.compare(samples(100, 20), samples(102, 20, seed=2))[1]
    assert not b.compare([1.0] * 15, [1.0] * 15)[1]
    assert b.compare([0.0] * 15, [1.0] * 15) == (None, True)


def test_percentile():
    assert [b.percentile(list(range(11)), p) for p in (0, .1, .5, 1)] == [0, 1, 5, 10]


def test_the_builds_take_turns():
    turns = [s for s, _ in b.Bench.turns(None, 4)]
    assert turns == ["before", "after", "after", "before"] * 2


def test_show_prints_what_a_file_has(tmp_path):
    counts = {"starts": 300, "before main()": 19, "after main()": 0, "how": {"-11": 19}}
    data = {"samples": {"slower ms": {"before": samples(10, 1), "after": samples(20, 1)}, "same ms": {"before": samples(10, 3), "after": samples(10, 3, seed=3)}},
            "crashes": {"busy": {"before": counts, "after": dict(counts, **{"before main()": 0})}},
            "size": {"before": {"library_bytes": 200}, "after": {"library_bytes": 100}}}
    f = tmp_path / "bench.json"
    f.write_text(json.dumps(data))
    out = subprocess.run([sys.executable, SCRIPT, "--show", str(f)], check=True, capture_output=True, text=True).stdout
    row = {line.split("|")[1].strip(): line for line in out.splitlines()}
    assert "noise" not in row["slower ms"] and "+1" in row["slower ms"] and "15 + 15" in row["slower ms"]
    assert "noise" in row["same ms"]
    assert "19 of 300 | 0 of 300" in row["crashed before main(), busy"]
    assert "-50%" in row["library_bytes"]


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="starts programs with sh, and needs Linux's date")
def test_a_start_says_whether_main_was_reached(tmp_path):
    env = {"HOME": str(tmp_path), "BENCH_OUT": str(tmp_path), "PATH": os.environ["PATH"]}
    (tmp_path / "main").write_text("1.0")   # of an earlier start
    assert b.Bench.start(["sh", "-c", "kill -s SEGV $$"], env) == (None, None, -11)
    main, ended, rc = b.Bench.start(["sh", "-c", 'date +%s.%N >"$BENCH_OUT/main"; exit 3'], env)
    assert main is not None and 0 <= main < 60000 and ended is None and rc == 3


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
