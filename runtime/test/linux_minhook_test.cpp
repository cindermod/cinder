// platform/linux/minhook.cpp: a hook enabled directly stays on through a later MH_ApplyQueued
// (a queue of hooks, such as core/probe.cpp's, may be applied after another one was enabled at
// once). Hooks two functions of this program; no threads.
//   sh test/linux_minhook_test.sh   (Linux x64)
#include <windows.h>
#include "MinHook.h"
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
    CHECK(MH_Uninitialize() == MH_OK);
    std::printf(g_fail ? "linux_minhook_test: %d of %d checks failed\n" : "linux_minhook_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
