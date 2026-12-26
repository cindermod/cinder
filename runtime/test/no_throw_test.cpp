// core/no_throw.h, and the two ways Cinder starts a thread on Linux: an exception that nothing caught ends the piece of
// work it is from, not the program. Built and run by test/no_throw_test.sh.
#include <windows.h>
#include <unistd.h>
#include <unwind.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "core/no_throw.h"
#include "core/platform.h"

static std::mutex g_mu;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(g_mu);
    g_log.push_back(buf);
}
static bool logged(const std::string& part) {
    std::lock_guard<std::mutex> lk(g_mu);
    for (const auto& l : g_log) if (l.find(part) != std::string::npos) return true;
    return false;
}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    int ran = 0;
    CHECK(cinder_no_throw("fine", [&] { ran++; }) && ran == 1 && !logged("fine"));
    CHECK(!cinder_no_throw("a file", [] { throw std::length_error("what somebody wrote"); }));
    CHECK(logged("a file: stopped by an error (") && !logged("what somebody wrote"));
    CHECK(!cinder_no_throw("a number", [] { throw 5; }) && logged("a number: stopped by an error, "));

    // a panic of Phoenix's: Rust ends the process when somebody else's catch frees one, so that is changed first
    CHECK(!cinder_no_throw("a panic", [] {
        static _Unwind_Exception e;
        memcpy(&e.exception_class, "MOZ\0RUST", 8);
        e.exception_cleanup = [](_Unwind_Reason_Code, _Unwind_Exception*) { printf("FAIL Rust panics must be rethrown, aborting\n"); _exit(3); };
        _Unwind_RaiseException(&e);
    }));
    CHECK(logged("a panic: stopped by an error, ") && logged("a panic of Discord's stopped"));

    // a thread that can be waited for ends like any other one
    HANDLE t = CreateThread(nullptr, 0, [](LPVOID) -> DWORD { throw std::runtime_error("no"); }, nullptr, 0, nullptr);
    CHECK(t && WaitForSingleObject(t, 10000) == WAIT_OBJECT_0);
    if (t) CloseHandle(t);
    CHECK(logged("thread: stopped by an error"));
    { std::lock_guard<std::mutex> lk(g_mu); g_log.clear(); }
    plat::start_thread(1 << 20, [] { throw std::runtime_error("no"); });
    for (int i = 0; i < 1000 && !logged("thread: stopped by an error"); i++) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    CHECK(logged("thread: stopped by an error"));
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
