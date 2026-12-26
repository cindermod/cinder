// core/seh.h's guard on Linux against panics of the real Rust std (test/seh_rust_test.rs), ended by that std's own
// function as Cinder does with Phoenix's (symbol rust_panic_cleanup). Its address comes from nm: test/seh_rust_test.sh.
//   seh_rust_test LIBRARY OFFSET
#include <windows.h>
#include <dlfcn.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include "core/seh.h"

static int g_failed = 0;
static void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    fflush(stdout);
    if (!ok) g_failed++;
}

static int (*panics)(int*, int);
static bool (*is_panicking)(), (*catches)(), (*lock_is_poisoned)();

static __attribute__((noinline)) DWORD stopped(int* dropped) {
    SEH_TRY { panics(dropped, 4); return 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return GetExceptionCode(); }
}

int main(int argc, char** argv) {
    void* lib = argc > 2 ? dlopen(argv[1], RTLD_NOW) : nullptr;
    if (!lib) { printf("FAIL no library: %s\n", argc > 2 ? dlerror() : "arguments"); return 1; }
    panics = (int (*)(int*, int))dlsym(lib, "panics");
    is_panicking = (bool (*)())dlsym(lib, "is_panicking");
    catches = (bool (*)())dlsym(lib, "catches");
    lock_is_poisoned = (bool (*)())dlsym(lib, "lock_is_poisoned");
    ((void (*)())dlsym(lib, "quiet"))();
    Dl_info in{};
    dladdr((void*)panics, &in);
    uint8_t* base = (uint8_t*)in.dli_fbase;

    int dropped = 0;
    check(stopped(&dropped) == CINDER_EXCEPTION && dropped == 5, "a panic is stopped, Rust's own destructors ran");
    check(is_panicking(), "without Rust's cleanup the thread still counts as panicking");
    std::thread([] {
        int n = 0;
        check(stopped(&n) == CINDER_EXCEPTION && stopped(&n) == CINDER_EXCEPTION && n == 10, "and a second one on that thread is stopped too");
    }).join();

    cinder_panic_cleanup(base + strtoull(argv[2], nullptr, 16), base, base + 0x10000000);
    std::thread([] {
        int n = 0;
        bool ok = true;
        for (int i = 0; i < 1000; i++) ok = ok && stopped(&n) == CINDER_EXCEPTION && !is_panicking();
        check(ok && n == 5000, "a thousand panics are ended as Rust does it: the thread doesn't count as panicking");
        check(!lock_is_poisoned() && catches() && !is_panicking(), "Rust's locks and catch_unwind work after them");
    }).join();
    printf("%s\n", g_failed ? "FAILED" : "all passed");
    return g_failed ? 1 : 0;
}
