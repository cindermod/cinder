"""scanner/src/tables/win_x64.rs, the scanner's copy of the generated Windows tables, is up to date with
the patcher's. When this fails: python scanner/gen_tables.py, and commit what it writes.
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_scanner_tables.py`.
"""
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, "scanner"))
import gen_tables  # noqa: E402


def written():
    with open(gen_tables.OUT, encoding="utf-8") as f:
        return f.read()


def test_tables_are_up_to_date():
    assert written() == gen_tables.render(), "stale: run python scanner/gen_tables.py"


def test_every_pattern_and_rule_is_there():
    text = written()
    names = re.findall(r'^    Pattern \{ name: "(\w+)"', text, re.M)
    assert names == list(gen_tables.native_patterns.PATTERNS)
    assert re.findall(r'^    \("(\w+)", &\[Rule', text, re.M) == sorted(gen_tables.native_anchors.ANCHORS)


def test_unknown_kinds_of_pin_are_refused():
    """A new key in a pattern must reach the scanner before the scanner can use the pattern."""
    try:
        gen_tables.pattern("x", {"pattern": "55 48", "color": 1})
    except SystemExit as e:
        assert "color" in str(e)
    else:
        raise AssertionError("an unknown key was dropped")


if __name__ == "__main__":
    for n, f in list(globals().items()):
        if n.startswith("test_"):
            f()
            print("ok", n)
