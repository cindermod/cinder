// platform/linux/minhook.cpp: a hook enabled directly stays on through a later MH_ApplyQueued
// (a queue of hooks, such as core/probe.cpp's, may be applied after another one was enabled at
// once). Hooks two functions of this program; no threads.
//   sh test/linux_minhook_test.sh   (Linux x64)
#include <windows.h>
#include "MinHook.h"
#include <cstdio>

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

// One call among others sent elsewhere (cinder_redirect_call). `twice` calls through memory, as Phoenix's
// code calls through its GOT: ff 15 rel32.
bool cinder_redirect_call(uint8_t* at, void* callee, void* to);
extern "C" int (*g_slot)(int);
int (*g_slot)(int) = fb;
extern "C" int twice(int x);
asm(R"(.text
.globl twice
twice:
    push %rbx
    mov %edi, %ebx
.globl twice_first
twice_first:
    call *g_slot(%rip)
    add %eax, %ebx
    mov $1, %edi
    call *g_slot(%rip)
    add %ebx, %eax
    pop %rbx
    ret
)");
extern "C" uint8_t twice_first[];
static int elsewhere(int x) { return fb(x) + 500; }

static void redirects_one_call() {
    CHECK(twice(3) == 3 + 33 + 11);
    CHECK(!cinder_redirect_call(twice_first, (void*)&fa, (void*)&elsewhere));       // calls something else
    CHECK(!cinder_redirect_call(twice_first + 6, (void*)&fb, (void*)&elsewhere));   // no call
    CHECK(twice(3) == 3 + 33 + 11);
    CHECK(cinder_redirect_call(twice_first, (void*)&fb, (void*)&elsewhere));
    CHECK(twice(3) == 3 + 533 + 11);                                               // that one only
    CHECK(!cinder_redirect_call(twice_first, (void*)&fb, (void*)&elsewhere));       // it calls the slot now
}

int main() {
    redirects_one_call();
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
