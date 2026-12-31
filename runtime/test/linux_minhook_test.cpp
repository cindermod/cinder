// platform/linux/minhook.cpp: a hook enabled directly stays on through a later MH_ApplyQueued
// (a queue of hooks, such as core/probe.cpp's, may be applied after another one was enabled at
// once), and a hook for the calls from one place (core/return_stub.cpp). Hooks functions of this program; no threads.
//   sh test/linux_minhook_test.sh   (Linux x64)
#include <windows.h>
#include "MinHook.h"
#include "core/prehook.h"
#include <cstdio>

void vp_log(const char*, ...) {}

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// Big enough for the 5-byte jump, and not inlined into main.
static volatile int g_sink = 0;
__attribute__((noinline)) int fa(int x) { g_sink = g_sink + x; g_sink = g_sink * 3; return x * 7 + g_sink - g_sink; }
__attribute__((noinline)) int fb(int x) { g_sink = g_sink + 2 * x; g_sink = g_sink * 5; return x * 11 + g_sink - g_sink; }
static int (*g_oa)(int) = nullptr, (*g_ob)(int) = nullptr;
static int da(int x) { return g_oa(x) + 1000; }
static int db(int x) { return g_ob(x) + 2000; }
static int (*volatile call_a)(int) = fa, (*volatile call_b)(int) = fb;   // (calls through memory: not folded)

// A function that answers in rax:rdx, two places that call it, and one more to learn where such a call returns to.
struct Pair { long long a, b; };
__attribute__((noinline)) Pair pair_of(int x) { g_sink = g_sink + x; return {x * 2, x * 3}; }
static void* g_from = nullptr;
__attribute__((noinline)) Pair note_from(int) { g_from = __builtin_return_address(0); return {0, 0}; }
template <int kPlace> __attribute__((noinline)) static Pair ask(Pair (*f)(int), int x) { Pair p = f(x); asm volatile("" : : "i"(kPlace) : "memory"); return p; }
static Pair (*g_opair)(int) = nullptr;
static Pair only_here(int x) { Pair p = g_opair(x); p.a = -p.a; return p; }

int main() {
    CHECK(MH_Initialize() == MH_OK);
    CHECK(MH_CreateHook((void*)&fa, (void*)&da, (void**)&g_oa) == MH_OK);
    CHECK(MH_CreateHook((void*)&fb, (void*)&db, (void**)&g_ob) == MH_OK);
    CHECK(call_a(1) == 7 && call_b(1) == 11);
    // one directly, the other queued, then the batch is applied
    CHECK(MH_EnableHook((void*)&fa) == MH_OK);
    CHECK(call_a(1) == 1007);
    CHECK(MH_QueueEnableHook((void*)&fb) == MH_OK);
    CHECK(MH_ApplyQueued() == MH_OK);
    CHECK(call_a(1) == 1007);   // still on
    CHECK(call_b(1) == 2011);
    // and off directly: a later batch doesn't turn it on again
    CHECK(MH_DisableHook((void*)&fa) == MH_OK);
    CHECK(MH_ApplyQueued() == MH_OK);
    CHECK(call_a(1) == 7 && call_b(1) == 2011);
    // the stub goes to the callback for calls from the one place, and leaves the others both registers
    ask<1>(note_from, 0);
    void* stub = make_return_stub((void*)&only_here, g_from, (void**)&g_opair);
    CHECK(stub != nullptr);
    CHECK(MH_CreateHook((void*)&pair_of, stub, (void**)&g_opair) == MH_OK && MH_EnableHook((void*)&pair_of) == MH_OK);
    Pair (*volatile of)(int) = pair_of;
    Pair here = ask<1>(of, 5), there = ask<2>(of, 5);
    CHECK(here.a == -10 && here.b == 15 && there.a == 10 && there.b == 15);
    CHECK(MH_Uninitialize() == MH_OK);
    std::printf(g_fail ? "linux_minhook_test: %d of %d checks failed\n" : "linux_minhook_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
