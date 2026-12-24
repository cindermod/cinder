#!/usr/bin/env python3
"""Builds Cinder's ARM64 test programs for ARM64 and runs them, on Windows on ARM (the nightly run's ARM64 runner).
run_all.py's x64 builds run there too, emulated; these are the only tests that run the ARM64 code itself: the hook
layer's gate and its far patch (minhook_detours_test, minhook_far_test), what a missing function switches off
(page_parts_test) and the gateway events (gateway_events_test).

    python runtime\\test\\arm64_programs.py

One line per program, with nothing but its name and its result: "NAME: green", "NAME: RED", "NAME: NOT BUILT" or
"NAME: not in this tree" (only minhook_far_test), and the program's own last line when it is a count ("12/12 passed",
"ok", "1 failed"). Green needs exit code 0, no FAIL line and a count line that says that everything passed.
After a RED one, its failed checks (lines that start with FAIL), at most 10, each cut at 200 characters. What the
compiler and the programs said in full stays in a temporary folder of the machine. Exit code 0: every program there
is is green. 1: one is not. 2: this is no ARM64 Windows, or it has no ARM64 C++ tools.
"""
import ctypes, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "runtime"
TEST = RUNTIME / "test"
MINUTES = 3   # for one program
D = r"..\third_party\detours\src"
DETOURS = [D + "\\" + n for n in "detours.cpp modules.cpp disasm.cpp image.cpp creatwth.cpp disolx86.cpp disolx64.cpp "
           "disolia64.cpp disolarm.cpp disolarm64.cpp".split()]
HOOKS = ["/O2", "/W3", r"/I..\platform\win_arm64\include", "/I" + D]
# name: (folder it is built in, cl options, sources), as their NAME.cmd scripts build them
PROGRAMS = {
    "minhook_detours_test": (TEST, HOOKS, ["minhook_detours_test.cpp", r"..\platform\win_arm64\minhook_detours.cpp", *DETOURS]),
    "minhook_far_test": (TEST, HOOKS, ["minhook_far_test.cpp", r"..\platform\win_arm64\minhook_detours.cpp", *DETOURS]),
    "page_parts_test": (RUNTIME, ["/O1", "/W4", "/I."], [r"test\page_parts_test.cpp"]),
    "gateway_events_test": (RUNTIME, ["/O1", "/W4", "/I.", r"/Ithird_party\json"], [r"test\gateway_events_test.cpp", r"core\gateway_events.cpp"]),
}
# Only this one may be missing: it comes with the ARM64 branch's far patch, and this goes when that has landed.
MAY_BE_MISSING = {"minhook_far_test"}
COUNT = re.compile(r"^(?:\w+: ok|\d+/\d+ passed|\d+ failed|\w+: \d+ failed|(?:PASS|FAIL): \d+ of \d+ checks failed)$")
ARM64 = 0xAA64


def native_machine():
    """The machine Windows runs on (IMAGE_FILE_MACHINE_*), also when this Python is an emulated x64 one."""
    if sys.platform != "win32":
        return None
    k32 = ctypes.WinDLL("kernel32")
    process, native = ctypes.c_ushort(), ctypes.c_ushort()
    if not hasattr(k32, "IsWow64Process2") or not k32.IsWow64Process2(ctypes.c_void_p(-1), ctypes.byref(process), ctypes.byref(native)):
        return None
    return native.value


def pe_machine(path):
    with open(path, "rb") as f:
        head = f.read(4096)
    at = int.from_bytes(head[0x3C:0x40], "little")
    return int.from_bytes(head[at + 4:at + 6], "little") if head[:2] == b"MZ" and head[at:at + 4] == b"PE\0\0" else None


def arm64_env():
    """The environment of vcvarsarm64.bat (Visual Studio's native ARM64 tools), or None."""
    where = os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe")
    if not os.path.isfile(where):
        return None
    found = []
    for need in (["-requires", "Microsoft.VisualStudio.Component.VC.Tools.ARM64"], []):   # (the component's id on an ARM64 host may differ)
        found = found or subprocess.run([where, "-latest", "-products", "*", *need, "-property", "installationPath"],
                                        capture_output=True, text=True).stdout.strip().splitlines()
    bat = Path(found[0]) / r"VC\Auxiliary\Build\vcvarsarm64.bat" if found else None
    if not bat or not bat.is_file():
        return None
    out = subprocess.run(f'cmd /d /s /c ""{bat}" >nul 2>&1 && set"', capture_output=True, text=True).stdout
    env = dict(line.split("=", 1) for line in out.splitlines() if "=" in line and not line.startswith("="))
    return env if any(k.upper() == "VCTOOLSINSTALLDIR" for k in env) else None


def run(name, env, out):
    """One result line, and the failed checks to print after it. Ok: True, False, or None (not in this tree)."""
    folder, options, sources = PROGRAMS[name]
    if not (folder / sources[0]).is_file():
        return (None, f"{name}: not in this tree", []) if name in MAY_BE_MISSING else (False, f"{name}: RED (its test file is missing)", [])
    exe, objs = out / f"{name}.exe", out / name
    objs.mkdir()
    cl = shutil.which("cl", path=next((v for k, v in env.items() if k.upper() == "PATH"), ""))
    if not cl:
        return False, f"{name}: NOT BUILT (no cl)", []
    with open(out / f"{name}.cl.log", "wb") as log:
        built = subprocess.run([cl, "/nologo", "/MT", "/EHsc", "/std:c++20", *options, f"/Fo:{objs}\\", f"/Fe:{exe}", *sources],
                               cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL).returncode
    if built != 0 or not exe.is_file():
        return False, f"{name}: NOT BUILT (cl exit {built})", []
    if pe_machine(exe) != ARM64:
        return False, f"{name}: NOT BUILT (not an ARM64 program)", []
    with open(out / f"{name}.log", "wb") as log:
        try:
            code = subprocess.run([str(exe)], cwd=out, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                  timeout=MINUTES * 60).returncode
        except subprocess.TimeoutExpired:
            code = f"stopped after {MINUTES} minutes"
    lines = (out / f"{name}.log").read_bytes().decode("utf-8", "replace").replace("\r\n", "\n").split("\n")
    failed = [x[:200] for x in lines if x.startswith("FAIL")]
    count = next((x for x in reversed(lines) if COUNT.match(x.strip())), "").strip()
    ok = code == 0 and not failed and all_passed(count)
    state = "green" if ok else f"RED (exit {code})" if isinstance(code, int) else f"RED ({code})"
    if code == 0 and not failed and not ok:
        state = "RED (exit 0, but no count line that says everything passed)"
    return ok, f"{name}: {state}" + (f", {count}" if count else ""), failed[:10]


def all_passed(count):
    """Whether the program's own count line says that every check passed. A program that ends early has none."""
    if mm := re.fullmatch(r"(\d+)/(\d+) passed", count):
        return mm.group(1) == mm.group(2) and int(mm.group(2)) > 0
    if mm := re.fullmatch(r"(?:\w+: )?(\d+) failed", count):
        return mm.group(1) == "0"
    if mm := re.fullmatch(r"(PASS|FAIL): (\d+) of (\d+) checks failed", count):
        return mm.group(1) == "PASS" and mm.group(2) == "0" and int(mm.group(3)) > 0
    return bool(re.fullmatch(r"\w+: ok", count))


def main():
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure:
        reconfigure(errors="replace")   # an odd byte in a FAIL line must not end the run
    if native_machine() != ARM64:
        print("not an ARM64 Windows: these programs run only there")
        return 2
    env = arm64_env()
    if env is None:
        print("no ARM64 C++ tools: Visual Studio's component Microsoft.VisualStudio.Component.VC.Tools.ARM64 is missing")
        return 2
    out = Path(tempfile.mkdtemp(prefix="cinder-arm64-tests-", dir=os.environ.get("RUNNER_TEMP") or None))
    bad = False
    for name in PROGRAMS:
        ok, line, failed = run(name, env, out)
        print(line, flush=True)
        for x in failed:
            print("  " + x, flush=True)
        bad |= ok is False
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
