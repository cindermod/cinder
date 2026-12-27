"""Optional sampled private memory of this Windows process. Never inspects another process."""
import contextlib
import functools
import os
import sys
import threading


@functools.lru_cache(maxsize=1)
def _reader():
    if sys.platform != "win32":
        raise OSError("Windows process counters unavailable")
    import ctypes
    from ctypes import wintypes

    class _Counters(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
            (field, ctypes.c_size_t) for field in ("peak_ws", "ws", "peak_paged", "paged", "peak_nonpaged",
                                                  "nonpaged", "commit", "peak_commit", "private")]

    _info = ctypes.WinDLL("psapi").GetProcessMemoryInfo
    _info.argtypes = [wintypes.HANDLE, ctypes.POINTER(_Counters), wintypes.DWORD]
    _info.restype = wintypes.BOOL

    def private_mb():
        counters = _Counters()
        counters.size = ctypes.sizeof(counters)
        if _info(wintypes.HANDLE(-1), ctypes.byref(counters), counters.size):
            return round(counters.private / (1 << 20))
        return None

    return private_mb


@contextlib.contextmanager
def sample(results, phase, read=None):
    """Observe the start, end and samples about 50 ms apart. Very short peaks can be missed."""
    if read is None:
        if os.name != "nt" or os.environ.get("CINDER_PHASE_MEMORY") != "1":
            yield
            return
        try:
            read = _reader()
        except (ImportError, OSError, AttributeError):
            yield
            return

    stop = threading.Event()

    def observe():
        try:
            value = read()
            if value is not None:
                results[phase] = max(results.get(phase, 0), value)
        except (OSError, MemoryError):
            stop.set()

    def watch():
        for _ in range(144000):   # at most two hours
            if stop.wait(0.05):
                return
            observe()

    observe()
    thread = threading.Thread(target=watch, daemon=True)
    try:
        thread.start()
    except (RuntimeError, OSError, MemoryError):
        thread = None
    try:
        yield
    finally:
        stop.set()
        if thread:
            thread.join()
        observe()
