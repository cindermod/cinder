"""What this machine has (memory, disk) and what a child process used, on Windows, Linux and macOS.
Standard library only; every number is in MB (1024 * 1024 bytes), None when the system doesn't say.

    python tools/hostinfo.py            free memory and disk here
"""
import contextlib
import os
import re
import shutil
import signal
import subprocess
import sys
import time

MB = 1 << 20
WINDOWS = os.name == "nt"

if WINDOWS:
    import ctypes
    from ctypes import wintypes

    class _MemoryStatus(ctypes.Structure):
        _fields_ = [("dwLength", wintypes.DWORD), ("dwMemoryLoad", wintypes.DWORD)] + [
            (n, ctypes.c_ulonglong) for n in ("total", "free", "total_page", "free_page", "total_virtual",
                                              "free_virtual", "free_extended")]

    class _JobLimits(ctypes.Structure):               # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        _fields_ = [("process_time", ctypes.c_longlong), ("job_time", ctypes.c_longlong),
                    ("flags", wintypes.DWORD), ("min_ws", ctypes.c_size_t), ("max_ws", ctypes.c_size_t),
                    ("active", wintypes.DWORD), ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                    ("scheduling", wintypes.DWORD), ("io", ctypes.c_ulonglong * 6),
                    ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                    ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]
    _k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _k32.CreateJobObjectW.restype = wintypes.HANDLE
    _k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    _k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    _k32.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
                                               ctypes.c_void_p]
    _k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _k32.CloseHandle.argtypes = [wintypes.HANDLE]
    _resume = ctypes.WinDLL("ntdll").NtResumeProcess
    _resume.argtypes = [wintypes.HANDLE]
    _EXTENDED_LIMITS, _KILL_ON_CLOSE, _CREATE_SUSPENDED = 9, 0x2000, 0x4


def memory():
    """(total, free now) physical memory. Free is what programs can get without swapping."""
    with contextlib.suppress(OSError, ValueError, KeyError, AttributeError, subprocess.SubprocessError):
        if WINDOWS:
            st = _MemoryStatus()
            st.dwLength = ctypes.sizeof(st)
            if _k32.GlobalMemoryStatusEx(ctypes.byref(st)):
                return st.total // MB, st.free // MB
        elif sys.platform == "darwin":
            total = int(subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True,
                                       timeout=10, check=True).stdout)
            return total // MB, _vm_stat_free(subprocess.run(["vm_stat"], capture_output=True, text=True,
                                                             timeout=10, check=True).stdout)
        else:
            with open("/proc/meminfo", encoding="ascii") as f:
                kb = {line.split(":")[0]: int(line.split()[1]) for line in f if len(line.split()) > 1}
            return kb["MemTotal"] // 1024, kb["MemAvailable"] // 1024
    return None, None


def _vm_stat_free(text):
    """macOS' vm_stat: the pages that can be handed out at once (free, inactive, speculative, purgeable)."""
    page = int(re.search(r"page size of (\d+)", text).group(1))
    pages = {k.strip(): int(v) for k, v in re.findall(r"^Pages ([^:]+):\s+(\d+)", text, re.M)}
    return sum(pages.get(k, 0) for k in ("free", "inactive", "speculative", "purgeable")) * page // MB


def build_jobs(each=700):
    """How many compilers at once, when each takes so many MB: by what is free now, at least one."""
    free = memory()[1]
    return max(1, min(os.cpu_count() or 1, (4000 if free is None else free) // each))


def disk_free(path):
    """Free disk space at path (or at its nearest folder that exists)."""
    path = os.path.abspath(path)
    while not os.path.isdir(path) and os.path.dirname(path) != path:
        path = os.path.dirname(path)
    try:
        return shutil.disk_usage(path).free // MB
    except OSError:
        return None


def run(cmd, log, timeout, env=None):
    """Run cmd with its output going to the open file `log`. Returns (exit code, or None when it was
    stopped after `timeout` seconds; peak memory). What cmd started ends with it.

    Peak memory: on Windows what cmd and everything it started had reserved together (committed
    memory, which is what runs out), elsewhere the resident memory of the largest of them."""
    return (_run_windows if WINDOWS else _run_posix)(cmd, log, timeout, env)


def _run_windows(cmd, log, timeout, env):
    job = _k32.CreateJobObjectW(None, None)
    limits = _JobLimits(flags=_KILL_ON_CLOSE)
    _k32.SetInformationJobObject(job, _EXTENDED_LIMITS, ctypes.byref(limits), ctypes.sizeof(limits))
    p = None
    try:
        # suspended until it is in the job, so nothing it starts can be outside
        p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, env=env,
                             creationflags=_CREATE_SUSPENDED | subprocess.CREATE_NO_WINDOW)
        in_job = _k32.AssignProcessToJobObject(job, int(p._handle))
        _resume(int(p._handle))
        code, end = None, time.monotonic() + timeout
        while code is None and (left := end - time.monotonic()) > 0:
            with contextlib.suppress(subprocess.TimeoutExpired):
                code = p.wait(min(0.5, left))         # in short steps: Windows sees Ctrl+C only between two waits
        ok = in_job and _k32.QueryInformationJobObject(job, _EXTENDED_LIMITS, ctypes.byref(limits),
                                                       ctypes.sizeof(limits), None)
        return code, (limits.peak_job // MB if ok else None)
    finally:
        if p is not None and p.poll() is None:
            p.kill()
        _k32.CloseHandle(job)                         # ends whatever is left in the job
        if p is not None:
            p.wait()


# Linux counts the memory of whoever starts a program into that program's peak. So a small Python of its
# own starts cmd, waits for it, and writes its exit code and peak to the pipe argv[1]. The peak of a
# very small program then reads as that Python's, about 10 MB.
_STARTER = """
import os, sys
pipe = int(sys.argv[1])
os.set_inheritable(pipe, False)
pid = os.fork()
if pid == 0:
    try:
        os.execvp(sys.argv[2], sys.argv[2:])
    finally:
        os._exit(127)
_, status, usage = os.wait4(pid, 0)
os.write(pipe, f"{os.waitstatus_to_exitcode(status)} {usage.ru_maxrss}".encode())
"""


def _run_posix(cmd, log, timeout, env):
    out, into = os.pipe()
    try:
        p = subprocess.Popen([sys.executable, "-I", "-S", "-c", _STARTER, str(into), *cmd], stdin=subprocess.DEVNULL,
                             stdout=log, stderr=subprocess.STDOUT, env=env, start_new_session=True, pass_fds=(into,))
    except BaseException:
        os.close(out)
        raise
    finally:
        os.close(into)
    with open(out, "rb") as answer:
        try:
            p.wait(timeout)
        except subprocess.TimeoutExpired:
            return None, None
        finally:
            _kill_group(p.pid)                        # all it started (its session is its own)
            p.wait()
        got = answer.read().split()
    if len(got) != 2:                                 # the small Python itself was stopped
        return p.returncode or 1, None
    return int(got[0]), int(got[1]) // (MB if sys.platform == "darwin" else 1024)         # macOS: bytes


def _kill_group(pid):
    with contextlib.suppress(OSError):
        os.killpg(pid, signal.SIGKILL)


if __name__ == "__main__":
    total, free = memory()
    print(f"memory: {free} MB free of {total} MB; disk: {disk_free('.')} MB free here")
