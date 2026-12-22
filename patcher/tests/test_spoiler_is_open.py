"""RevealAllSpoilers' finder (phxpatch._spoiler_is_open): what a build could change. The patterns
themselves are checked on the real build by test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_spoiler_is_open.py`.
"""
import os, sys
import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

LOOKUP, ASK, TEXT, OTHER = 0x1000, 0x2000, 0x3000, 0x4000


def find(monkeypatch, lookups=(LOOKUP,), asks=(ASK,), callers={LOOKUP: {ASK, OTHER}, ASK: {TEXT, OTHER}}, text=(TEXT,)):
    monkeypatch.setattr(phxpatch, "find_pattern", lambda img, pat: list(lookups if pat.startswith("56 57") else asks))
    monkeypatch.setattr(phxpatch, "_callers", lambda img, f: callers.get(f, set()))
    monkeypatch.setattr(phxpatch, "func_refs", lambda img, f: {"L:x/discord-desktop-chat-timeline-view/src\\text.rs"} if f in text else {"S:other"})
    return phxpatch._spoiler_is_open(None)


def test_the_lookup_is_found(monkeypatch):
    assert find(monkeypatch) == LOOKUP


@pytest.mark.parametrize("change", [
    dict(lookups=()), dict(lookups=(LOOKUP, OTHER)),          # not there, or two of them
    dict(asks=()), dict(asks=(ASK, OTHER)),
    dict(callers={LOOKUP: {OTHER}, ASK: {TEXT}}),             # the text asks something else
    dict(callers={LOOKUP: {ASK}, ASK: {OTHER}}),              # something else than the text asks
    dict(text=()),
])
def test_another_build_is_refused(monkeypatch, change):
    with pytest.raises(phxpatch.PatchError):
        find(monkeypatch, **change)


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))
