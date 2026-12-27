"""Bounded in-process sampling with no downloads or child processes."""
import os
from unittest.mock import patch

import phase_memory


def test_disabled_by_default():
    results = {}
    with patch.dict(os.environ, CINDER_PHASE_MEMORY="0"), patch.object(phase_memory.threading, "Thread") as thread:
        with phase_memory.sample(results, "unpack"):
            pass
        thread.assert_not_called()
    assert not results


def test_samples_survive_exceptions():
    results = {}
    value = 5
    try:
        with phase_memory.sample(results, "scan", lambda: value):
            value = 12
            raise ValueError("fixture")
    except ValueError as exc:
        assert str(exc) == "fixture"
    else:
        raise AssertionError("lost phase failure")
    assert results == {"scan": 12}
    with phase_memory.sample(results, "scan", lambda: 2):
        pass
    assert results == {"scan": 12}


def test_missing_counter_and_failed_thread_do_not_change_work():
    def unavailable():
        raise OSError("no samples")

    results = {}
    with patch.object(phase_memory.threading.Thread, "start", side_effect=RuntimeError("busy")):
        with phase_memory.sample(results, "download", unavailable):
            results["ran"] = True
    assert results == {"ran": True}


def test_unavailable_windows_api():
    results = {}
    with patch.object(phase_memory, "_reader", side_effect=OSError("unavailable")) as reader:
        with patch.dict(os.environ, CINDER_PHASE_MEMORY="0"):
            with phase_memory.sample(results, "disabled"):
                pass
            reader.assert_not_called()
        with patch.dict(os.environ, CINDER_PHASE_MEMORY="1"):
            with phase_memory.sample(results, "enabled"):
                results["ran"] = True
            if os.name == "nt":
                reader.assert_called_once()
    assert results == {"ran": True}
