#!/bin/sh
# platform/linux/exit.cpp: a library with it keeps its globals when the program ends, also those inside functions, and its
# atexit() still runs, also when the program ends with _exit() as Discord does. The program and other libraries aren't touched. Run from runtime/: sh test/linux_exit_test.sh (Linux only)
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-exit-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
cat >"$dir/lib.cpp" <<'CPP'
#include <cstdio>
#include <cstdlib>
struct Says { const char* what; ~Says() { printf("%s: %s is gone\n", NAME, what); } };
static Says g_one{"a global"}, g_two[2] = {{"a list's first"}, {"a list's second"}};
extern "C" __attribute__((visibility("default"))) void RUN() {
    static Says in_function{"a function's own"};
    atexit([] { printf("%s: atexit\n", NAME); });
}
CPP
echo 'extern "C" void cinder(); extern "C" void other(); int main() { cinder(); other(); }' >"$dir/main.cpp"
lib() { ${CXX:-c++} -std=c++20 -O1 -Wall -Wextra -fPIC -shared -fvisibility=hidden "-DNAME=\"$1\"" "-DRUN=$1" "$dir/lib.cpp" $2 -o "$dir/lib$1.so"; }
lib cinder platform/linux/exit.cpp
lib other ""
${CXX:-c++} "$dir/main.cpp" -L"$dir" -lcinder -lother "-Wl,-rpath,$dir" -o "$dir/main"
"$dir/main" | LC_ALL=C sort >"$dir/got"
cat >"$dir/want" <<'WANT'
cinder: atexit
other: a function's own is gone
other: a global is gone
other: a list's first is gone
other: a list's second is gone
other: atexit
WANT
LC_ALL=C sort "$dir/want" | diff - "$dir/got"

# _exit(): what atexit() was asked for runs once, the last asked first, and only at a real quit.
cat >"$dir/quit.cpp" <<'CPP'
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <mutex>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#ifdef FAULTS
std::atomic<bool> cinder_crashed{false};
#endif
static void say(const char* s) { (void)!write(1, s, strlen(s)); }
int main(int, char** v) {
    const char* how = v[1];
    atexit([] { say("first "); });
    atexit([] { say("second "); });
    if (!strcmp(how, "child")) {
        if (!fork()) _exit(0);   // ended well, but it isn't the program: the steps are not its own
        int st = 0;
        wait(&st);
        say(WIFEXITED(st) && !WEXITSTATUS(st) ? "child=0 " : "child? ");
    }
    if (!strcmp(how, "thread")) std::thread([] { _exit(0); }).join();
    if (!strcmp(how, "panic")) _exit(101);
#ifdef FAULTS
    if (!strcmp(how, "crash")) cinder_crashed = true;
#endif
    // A step that asks itself, and one that waits for a thread that does.
    if (!strcmp(how, "late")) atexit([] { say(atexit([] { say("asked "); }) ? "refused " : "taken "); });
    if (!strcmp(how, "waits")) atexit([] { std::thread([] { say(atexit([] { say("asked "); }) ? "refused " : "taken "); }).join(); });
    // A thread that makes a file while the steps already run, and only when it will be taken away again.
    if (!strcmp(how, "race")) {
        static std::mutex mu;
        static std::atomic<bool> ends{false};
        static const char* file = v[2];
        std::thread([] {
            while (!ends) usleep(100);
            std::lock_guard<std::mutex> lk(mu);
            if (atexit([] { std::lock_guard<std::mutex> lk(mu); unlink(file); }) == 0) close(open(file, O_CREAT | O_WRONLY, 0600));
        }).detach();
        atexit([] { ends = true; usleep(100000); });
    }
    // Two threads quit at once: the second one waits until the steps of the first are over. A step that quits itself doesn't wait.
    if (!strcmp(how, "twice")) atexit([] { std::thread([] { _exit(0); }).detach(); usleep(400000); say("slow "); });
    if (!strcmp(how, "again")) atexit([] { alarm(2); say("quits "); _exit(0); });
    if (!strcmp(how, "throws")) atexit([] { throw 1; });
    if (!strcmp(how, "stuck")) atexit([] { for (;;) pause(); });
    if (!strcmp(how, "exit")) exit(4);
    _exit(0);
}
CPP
for faults in "" -DFAULTS; do ${CXX:-c++} -std=c++20 -O1 -Wall -Wextra $faults -pthread "$dir/quit.cpp" platform/linux/exit.cpp -o "$dir/quit$faults"; done
ends() { code=0; got=$("$dir/$1" "$2") || code=$?; [ "$got" = "$3" ] && [ $code = "$4" ] || { echo "$1 $2: '$got' $code, not '$3' $4"; exit 1; }; }
for p in quit quit-DFAULTS; do
    ends $p quit "second first " 0
    ends $p exit "second first " 4
    ends $p child "child=0 second first " 0
    ends $p thread "second first " 0
    ends $p throws "second first " 0
    ends $p late "refused second first " 0
    ends $p waits "refused second first " 0
    ends $p twice "slow second first " 0
    ends $p again "quits " 0
    ends $p panic "" 101
done
ends quit-DFAULTS crash "" 0
"$dir/quit" race "$dir/note" >/dev/null
[ ! -e "$dir/note" ] || { echo "race: the file is left"; exit 1; }
ends quit stuck "" 142   # SIGALRM after 10 s

# As Cinder is there: a preloaded library asks, a program that knows nothing of it quits.
cat >"$dir/asks.cpp" <<'CPP'
#include <cstdlib>
#include <unistd.h>
__attribute__((constructor)) static void start() { atexit([] { (void)!write(1, "library ", 8); }); }
CPP
echo 'int main(int n, char**) { _exit(n - 1); }' >"$dir/plain.cpp"
${CXX:-c++} -std=c++20 -O1 -fPIC -shared -fvisibility=hidden "$dir/asks.cpp" platform/linux/exit.cpp -o "$dir/asks.so"
${CXX:-c++} -std=c++20 -O1 -include unistd.h "$dir/plain.cpp" -o "$dir/plain"
[ "$(LD_PRELOAD="$dir/asks.so" "$dir/plain")" = "library " ] || { echo "a preloaded library's atexit() didn't run"; exit 1; }
[ -z "$(LD_PRELOAD="$dir/asks.so" "$dir/plain" 1)" ] || { echo "a preloaded library's atexit() ran after a failure"; exit 1; }
echo "ok"
