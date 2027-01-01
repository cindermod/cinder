"""Only the update wait decision, with made-up processes and no updater or Discord running."""
import keep_in_folder  # noqa: F401
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "patcher")]
import updater  # noqa: E402


def test_wait_reason_changes(tmp_path, monkeypatch):
    paths = updater.Paths(str(tmp_path))
    seen = {12: str(tmp_path / "app" / "Cinder.exe"), 13: str(tmp_path / "app" / "Cinder.exe")}
    messages = []
    monkeypatch.setattr(updater, "_last_wait", None)
    monkeypatch.setattr(updater, "_log", lambda fmt, *args: messages.append(fmt % args))
    monkeypatch.setattr(updater, "process_born", lambda pid: 116444736000000000)
    st = {"retry_after": 200}

    def blocked(now):
        return updater._blocked(paths, st, "1.2.3", now, seen, 12, lambda: ())

    assert blocked(100) and blocked(150)
    assert len(messages) == 1 and updater._local_time(200) in messages[0]
    assert blocked(201) and blocked(202)
    assert len(messages) == 2 and "Cinder.exe (pid 13" in messages[1] and updater._local_time(0) in messages[1]
    assert "pid 12" not in messages[1] and str(tmp_path) not in messages[1]
    seen.pop(13)
    assert not blocked(203)
    seen[13] = seen[12]
    assert blocked(204) and len(messages) == 3
    st.update(restart=True, retry_after=300)
    assert blocked(205) and len(messages) == 3
