#!/bin/sh
# The log's last lines when Discord quits or crashes while the disk is stuck: what the log's thread couldn't write is written
# by whoever ends the process (core/log_queue.h, open_log in core/vpcore.cpp). With the built library in a stand-in for Discord.
# Run the runtime build first (out/libcinder.so), then from runtime/: sh test/log_exit_test.sh   (Linux only)
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo "Linux only"; exit 0; }
lib=$PWD/out/libcinder.so
[ -f "$lib" ] || { echo "run the runtime build first ($lib is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-log-exit.XXXXXX")
dir=$(cd "$dir" && pwd -P)   # CINDER_TARGET is compared with the program's real path
trap 'rm -rf "$dir"' EXIT
trap 'exit 130' INT TERM

cat >"$dir/discord.cpp" <<'CPP'
#include <atomic>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>
// The library's writes come through here. Those to its log never end, but for the main thread's.
static struct stat g_log;
static std::atomic<int> g_stuck{0};
extern "C" __attribute__((visibility("default"))) ssize_t write(int fd, const void* p, size_t n) {
    struct stat st;
    if (syscall(SYS_gettid) != getpid() && g_log.st_ino && fstat(fd, &st) == 0 && st.st_ino == g_log.st_ino) {
        g_stuck++;
        for (;;) pause();
    }
    return syscall(SYS_write, fd, p, n);
}
// The log is there before the first thread is made.
extern "C" __attribute__((visibility("default"))) int pthread_create(pthread_t* t, const pthread_attr_t* a, void* (*f)(void*), void* arg) noexcept {
    static auto real = (int (*)(pthread_t*, const pthread_attr_t*, void* (*)(void*), void*))dlsym(RTLD_NEXT, "pthread_create");
    if (!g_log.st_ino) stat(getenv("THE_LOG"), &g_log);
    return real(t, a, f, arg);
}
int main(int, char** argv) {
    for (int i = 0; !g_stuck && i < 2000; i++) usleep(10000);
    usleep(500000);   // Cinder's start goes on meanwhile, and logs
    printf("%s\n", g_stuck ? "stuck" : "nothing was logged");
    if (!strcmp(argv[1], "crash")) { fflush(stdout); *(volatile int*)8 = 1; }
    exit(0);
}
CPP
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-c++} -O1 -std=c++20 -w -rdynamic $SAN_FLAGS "$dir/discord.cpp" -o "$dir/discord" -ldl -pthread
ulimit -c 0
fail=0
ok() { if [ "$1" = 0 ]; then echo "ok   $2"; else echo "FAIL $2"; fail=1; fi; }
for how in quit crash; do
  mkdir -m 700 "$dir/$how" "$dir/$how/data" "$dir/$how/home"   # (Cinder takes no folder that others can look into)
  log=$dir/$how/data/cindercore.log
  r=0
  said=$(cd "$dir" && timeout 60 env -i PATH=/nonexistent HOME="$dir/$how/home" ASAN_OPTIONS=detect_leaks=0:handle_segv=0 LD_PRELOAD="$SAN_PRELOAD$lib" \
    CINDER_TARGET="$dir/discord" CINDER_DATA_DIR="$dir/$how/data" THE_LOG="$log" "$dir/discord" "$how" 2>/dev/null) || r=$?
  if [ $how = quit ]; then want=0; else want=139; fi
  [ "$r" = $want ] && [ "$said" = stuck ] && r=0 || r=1
  ok $r "$how: it ended as it would without Cinder, with the log's thread stuck in a write ($said)"
  grep -q "crash log on" "$log" && r=0 || r=1
  ok $r "$how: what was logged meanwhile is in the log"
  if [ $how = crash ]; then
    a=$(grep -n -m1 "crash log on" "$log" | cut -d: -f1) b=$(grep -n -m1 "crash? SIGSEGV" "$log" | cut -d: -f1)
    [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && r=0 || r=1
    ok $r "crash: and what crashed it comes after that"
  fi
done
[ $fail = 0 ] || cat "$dir"/*/data/cindercore.log
exit $fail
