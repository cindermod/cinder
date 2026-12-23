"""Fails when a Linux build of libcinder.so needs a newer glibc or libstdc++ than Phoenix itself, shows
other functions to the process than it must, or is bigger than a release should be.

  python3 runtime/tools/check_linux_abi.py [runtime/out/libcinder.so]

libcinder.so is preloaded into Phoenix, so it must load on every system Phoenix runs on. Phoenix
2.0.101989 needs at most GLIBC_2.35 and GLIBCXX_3.4.30 (Ubuntu 22.04, gcc 12); a lib built on a
newer system binds some symbols to newer versions (glibc 2.44's cosh/sinh, 2.38's
__isoc23_strtol...) and then the dynamic loader refuses it, so Discord does not start at all.
tools/build_linux_release.sh builds it against that floor. Reads the version needs with objdump.

What a preloaded library exports comes first for every library in the process, so it may only be what
Cinder stands in front of on purpose (platform/linux/exports.map).
"""
import os, re, subprocess, sys

# Phoenix's own floor (objdump -T bin/discord-phoenix: GLIBC_2.35, GLIBCXX_3.4.30), which is
# Ubuntu 22.04's glibc and libstdc++ (CXXABI_1.3.13 there). Raise these only when Phoenix does.
FLOOR = {"GLIBC": (2, 35), "GLIBCXX": (3, 4, 30), "CXXABI": (1, 3, 13)}

# platform/linux/exports.map
EXPORTS = {"sigaction", "signal", "posix_spawnp", "execvp"}

# About 5 MB without debug information (tools/strip_lib.sh), over 50 with it. Every user downloads it.
MAX_BYTES = 8_000_000


def needs(path):
    """{"GLIBC": [(2, 34), ...], ...}: the symbol versions the library binds to."""
    out = subprocess.run(["objdump", "-T", path], capture_output=True, text=True, check=True).stdout
    found = {}
    # binutils prints the version in parentheses, or bare in some releases: accept both.
    for name, ver in re.findall(r"(?<![\w.])\(?(GLIBC|GLIBCXX|CXXABI)_([0-9]+(?:\.[0-9]+)+)\)?(?![\w.])", out):
        found.setdefault(name, set()).add(tuple(int(x) for x in ver.split(".")))
    if "GLIBC" not in found:
        # A preloaded lib always needs some glibc symbols: none read means the format was not understood.
        raise SystemExit(f"{path}: no GLIBC version needs read from objdump -T; cannot check the floor")
    return found


def too_new(path):
    """The needs above FLOOR, as strings like "GLIBC_2.38"."""
    return sorted(f"{name}_{'.'.join(map(str, v))}" for name, vs in needs(path).items()
                  for v in vs if v > FLOOR[name])


def exports(path):
    """The names the library defines for others."""
    out = subprocess.run(["readelf", "--dyn-syms", "-W", path], capture_output=True, text=True, check=True).stdout
    return {f[7].split("@")[0] for f in map(str.split, out.splitlines())
            if len(f) > 7 and f[0].rstrip(":").isdigit() and f[4] in ("GLOBAL", "WEAK", "UNIQUE") and f[6] != "UND"}


def wrong_exports(path):
    """Exported although it isn't in EXPORTS, or the other way round, as strings."""
    found = exports(path)
    return [f"exports {n}" for n in sorted(found - EXPORTS)] + [f"does not export {n}" for n in sorted(EXPORTS - found)]


def problem(path):
    """Why this can't be a release's libcinder.so, or None."""
    bad = too_new(path)
    if bad:
        return (f"{path} needs {', '.join(bad)}, newer than Phoenix's floor "
                f"(GLIBC_2.35, GLIBCXX_3.4.30, CXXABI_1.3.13): it would not load on older systems. "
                f"Build releases with runtime/tools/build_linux_release.sh.")
    if wrong := wrong_exports(path):
        more = f" and {len(wrong) - 8} more" if len(wrong) > 8 else ""
        return (f"{path} {', '.join(wrong[:8])}{more}: what it shows to the process is listed in "
                f"runtime/platform/linux/exports.map and in EXPORTS of runtime/tools/check_linux_abi.py.")
    if (size := os.path.getsize(path)) > MAX_BYTES:
        return (f"{path} has {size:,} bytes, more than {MAX_BYTES:,}: with its debug information still in it? "
                f"runtime/tools/build_linux_release.sh takes it out (strip_lib.sh).")
    return None


def main(argv):
    path = argv[1] if len(argv) > 1 else "runtime/out/libcinder.so"
    if why := problem(path):
        print(why, file=sys.stderr)
        return 1
    print(f"{path}: {os.path.getsize(path):,} bytes, exports only {', '.join(sorted(EXPORTS))}, within Phoenix's floor (GLIBC_2.35, GLIBCXX_3.4.30, CXXABI_1.3.13)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
