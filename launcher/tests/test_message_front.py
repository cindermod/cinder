"""Cinder's messages after the user's own start of Discord come in front of the other windows once; those of its background part and of
the sign-in to Windows don't. Windows' own functions are stand-ins here: no window opens."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import ctypes, os, sys, types

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import cinder  # noqa: E402

START = (["--source", "x"], ["--stock"], ["--retry"], ["--", "--url", "--", "discord://-/channels/1/2"], ["--gate-only"], ["--channel", "canary"])
NOT = (["--watch"], ["--build-only"], ["--apply-update", "1.2.3", "--restart"], ["--", "--start-minimized"], ["--", "--start-inactive"])
TOPMOST, NOTOPMOST, NOT_MOVED_OR_ACTIVE = -1, -2, 0x1 | 0x2 | 0x10


@pytest.fixture
def windows(monkeypatch):
    """Windows' functions: box() is open until something was done to its window, or for a moment when nothing is."""
    w = types.SimpleNamespace(flags=[], placed=[], asked=[], open=False)

    def box(owner, text, title, flags, *more):
        w.flags.append(flags)
        w.open = True
        for _ in range(40):
            if len(w.placed) >= 2:
                break
            cinder.time.sleep(0.01)
        w.open = False
        return 7

    def look(thread, each, more):
        w.asked.append(thread.value)
        for hwnd in (5, 77) if w.open else (5,):       # (5: another window of that thread)
            each(hwnd, 0)

    def name(hwnd, into, size):
        into.value = "#32770" if hwnd.value == 77 else "Tk"

    number = lambda v: ctypes.c_ssize_t(v.value or 0).value
    user32 = types.SimpleNamespace(MessageBoxW=box, MessageBoxTimeoutW=box, EnumThreadWindows=look, GetClassNameW=name, IsWindowVisible=lambda hwnd: 1,
                                   SetWindowPos=lambda hwnd, after, x, y, wide, high, how: w.placed.append((hwnd.value, number(after), how)))
    monkeypatch.setattr(ctypes, "windll", types.SimpleNamespace(user32=user32, kernel32=types.SimpleNamespace(GetCurrentThreadId=lambda: 4242)), raising=False)
    monkeypatch.setattr(ctypes, "WINFUNCTYPE", lambda *kinds: lambda f: f, raising=False)
    return w


@pytest.mark.parametrize("seconds", (None, 5))
def test_a_message_after_a_start_comes_in_front_once(windows, monkeypatch, seconds):
    monkeypatch.setattr(cinder, "answers_a_start", True)
    assert cinder.message_box("text", cinder.MB_YESNO | cinder.MB_ICONWARNING, timeout=seconds) == 7
    assert windows.placed == [(77, TOPMOST, NOT_MOVED_OR_ACTIVE), (77, NOTOPMOST, NOT_MOVED_OR_ACTIVE)]       # not kept there, not made active
    assert windows.flags == [cinder.MB_YESNO | cinder.MB_ICONWARNING] and set(windows.asked) == {4242}


@pytest.mark.parametrize("seconds", (None, 5))
def test_any_other_message_stays_as_it_was(windows, monkeypatch, seconds):
    monkeypatch.setattr(cinder, "answers_a_start", False)
    assert cinder.message_box("text", cinder.MB_OK, timeout=seconds) == 7
    assert windows.placed == [] and windows.asked == [] and windows.flags == [cinder.MB_OK | cinder.MB_SETFOREGROUND]


def test_a_message_that_cannot_be_lifted_is_shown_all_the_same(windows, monkeypatch):
    def refused(*a):
        raise OSError("refused")
    monkeypatch.setattr(ctypes.windll.user32, "EnumThreadWindows", refused)  # pyright: ignore[reportAttributeAccessIssue]
    monkeypatch.setattr(cinder, "answers_a_start", True)
    assert cinder.message_box("text", cinder.MB_OK) == 7 and windows.placed == [] and len(windows.flags) == 1


@pytest.mark.parametrize("args, front", [*((a, True) for a in START), *((a, False) for a in NOT)], ids=lambda v: " ".join(v) if isinstance(v, list) else None)
def test_only_the_users_own_start_asks_for_it(monkeypatch, args, front):
    seen, end = [], lambda a: seen.append(cinder.answers_a_start) or True
    monkeypatch.setattr(cinder, "answers_a_start", not front)       # (left by another start)
    monkeypatch.setattr(cinder, "setup_logging", lambda: None)
    monkeypatch.setattr(cinder, "use_channel", lambda name: None)
    monkeypatch.setattr(cinder.inherited, "drop_settings", lambda *a: False)
    monkeypatch.setattr(cinder, "leave_prev", lambda a, argv: False)
    monkeypatch.setattr(cinder.buildinfo, "rename_old_runtime", lambda path, app: path)
    monkeypatch.setattr(cinder, "icons_again", lambda a: None)
    for which in ("watch", "apply_update", "regular_open"):     # (each start ends at one of these)
        monkeypatch.setattr(cinder, which, end)
    cinder.main(args)
    assert seen == [front]
