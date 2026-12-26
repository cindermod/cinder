#!/bin/sh
# Cinder's own thread starts only after every global of libcinder.so has been constructed (platform/linux/init_last.cpp).
# Run the runtime build first (out/libcinder.so), then from runtime/: sh test/init_last_test.sh   (Linux only)
# 1. Its constructor is the last one the loader runs. 2. A program that holds the main thread for a while right after that
# thread was made still gets to main(): when the thread started from vpcore.cpp's constructor this crashed every time.
set -eu
cd "$(dirname "$0")/.."
lib=$PWD/out/libcinder.so
[ -f "$lib" ] || { echo "run the runtime build first ($lib is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-init-last.XXXXXX")
dir=$(cd "$dir" && pwd -P)   # CINDER_TARGET is compared with the program's real path
trap 'rm -rf "$dir"' EXIT
trap 'exit 130' INT TERM
fail=0
ok() { if [ "$1" = 0 ]; then echo "ok   $2"; else echo "FAIL $2"; fail=1; fi; }

last=$(python3 - "$lib" <<'PY'
import re, subprocess, sys
run = lambda *a: subprocess.run(a, check=True, capture_output=True, text=True, env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"}).stdout
lib = sys.argv[1]
at, size = [(int(m[1], 16), int(m[2], 16)) for m in re.finditer(r"\s\.init_array\s+INIT_ARRAY\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)", run("readelf", "-SW", lib))][0]
relocs = {}
for line in run("readelf", "-rW", lib).splitlines():
    m = re.match(r"([0-9a-f]+)\s+\S+\s+R_X86_64_RELATIVE\s+([0-9a-f]+)$", line.strip())
    if m and at <= int(m[1], 16) < at + size: relocs[int(m[1], 16)] = int(m[2], 16)
names = {int(l.split()[0], 16): l.split()[2] for l in run("nm", lib).splitlines() if len(l.split()) == 3}
print(names.get(relocs[max(relocs)], "?"), len(relocs)) if relocs else print("no R_X86_64_RELATIVE entries in .init_array")
PY
)
case $last in *cinder_init_last*) r=0 ;; *) r=1 ;; esac
ok $r "the last of the initialisers is Cinder's own ($last)"

cat >"$dir/slow.cpp" <<'CPP'
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static bool in_main = false, early = false;
// The library's threads come through here. One made before main() gets a head start of half a second.
extern "C" __attribute__((visibility("default"))) int pthread_create(pthread_t* t, const pthread_attr_t* a, void* (*f)(void*), void* arg) noexcept {
    static auto real = (int (*)(pthread_t*, const pthread_attr_t*, void* (*)(void*), void*))dlsym(RTLD_NEXT, "pthread_create");
    const int r = real(t, a, f, arg);
    if (!in_main && !early) { early = true; usleep(500000); }
    return r;
}
int main(int, char** argv) {
    in_main = true;
    puts(early ? "main, thread made before" : "main, no thread");
    fflush(stdout);
    for (int i = 0; early && i < 200; i++) {   // until the thread has written its line to the log; at most 20 seconds
        char line[4096];
        if (FILE* f = fopen(argv[1], "r")) {
            while (fgets(line, sizeof line, f)) if (strstr(line, "js: runtime ")) _exit(0);
            fclose(f);
        }
        usleep(100000);
    }
    _exit(0);
}
CPP
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w -rdynamic $SAN_FLAGS "$dir/slow.cpp" -o "$dir/slow" -ldl -pthread
mkdir -m 700 "$dir/data" "$dir/home"   # (Cinder takes no folder that others can look into)
ulimit -c 0
r=0   # (nothing between env and the program: the first program that has Cinder loaded takes it out of the environment)
said=$(cd "$dir" && timeout 60 env -i PATH=/usr/bin:/bin HOME="$dir/home" ASAN_OPTIONS=detect_leaks=0 LD_PRELOAD="$SAN_PRELOAD$lib" CINDER_TARGET="$dir/slow" \
  CINDER_DATA_DIR="$dir/data" "$dir/slow" "$dir/data/cindercore.log" 2>"$dir/err") || r=$?
ok $r "a slow main thread at start doesn't crash (exit $r) $(tail -c 300 "$dir/err")"
[ "$said" = "main, thread made before" ] && r=0 || r=1
ok $r "Cinder's thread ran before main() ($said)"
grep -q "js: runtime " "$dir/data/cindercore.log" 2>/dev/null && r=0 || r=1
ok $r "and got past loading the plugins"
exit $fail
