// platform/win_arm64/minhook_detours.cpp (MinHook's API on Detours): its MinHook semantics, built
// and run on this host's arch (x64 here; the ARM64 gate is the only part an x64 run can't reach).
// runtime\test\minhook_detours_test.cmd
#include "MinHook.h"

#include <windows.h>
#include <tlhelp32.h>

#include <atomic>
#include <string_view>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>

extern "C" LPVOID AllocateBuffer(LPVOID pOrigin);   // platform/win_arm64/minhook_detours.cpp
extern "C" unsigned long long cinder_hook_layer_stops();   // the same: how often the threads were stopped
extern "C" unsigned long long cinder_hook_layer_time(long long total_ms);   // the same: the time for all stops

static int g_fail = 0;

// The hook layer's log (core/vpcore.cpp in Cinder): its lines are part of the test's output.
void vp_log(const char* fmt, ...) {
    va_list a;
    va_start(a, fmt);
    std::printf("log: ");
    std::vprintf(fmt, a);
    std::printf("\n");
    va_end(a);
}
#define CHECK(c)                                                         \
    do {                                                                 \
        if (!(c)) { std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); g_fail++; } \
    } while (0)

static volatile int g_sink = 0;

extern "C" __declspec(noinline) int add1(int x) {
    g_sink = g_sink + x;   // enough code for Detours to patch
    if (g_sink == 0x7FFFFFFF) g_sink = 0;
    return x + 1;
}

extern "C" __declspec(noinline) int twice(int x) {
    g_sink = g_sink ^ x;
    if (g_sink == 0x7FFFFFF0) g_sink = 1;
    return x * 2;
}

using Fn = int (*)(int);
static Fn g_add1_orig = nullptr;
static Fn g_twice_orig = nullptr;
static int volatile g_data = 5;

static int add1_detour(int x) { return g_add1_orig(x) + 100; }
static int twice_detour(int x) { return g_twice_orig(x) + 1000; }

static Fn volatile g_call_add1 = add1;   // called through a pointer: no inlining or folding
static Fn volatile g_call_twice = twice;

// n small functions `int f() { return base + i; }` in executable memory, 32 bytes apart, each long
// enough for Detours to patch: targets for many hooks at once.
static uint8_t* make_targets(int n, int base) {
    uint8_t* mem = (uint8_t*)VirtualAlloc(nullptr, (size_t)n * 32, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!mem) return nullptr;
    for (int i = 0; i < n; i++) {
        uint8_t* f = mem + i * 32;
#if defined(_M_ARM64)
        uint32_t code[8] = {0x52800000u | ((uint32_t)(base + i) << 5),   // movz w0, #(base + i)
                            0xD503201Fu, 0xD503201Fu, 0xD503201Fu, 0xD503201Fu, 0xD503201Fu,   // nop
                            0xD65F03C0u, 0xD503201Fu};                    // ret
        memcpy(f, code, sizeof code);
#else
        f[0] = 0xB8;                                // mov eax, base + i
        int32_t v = base + i;
        memcpy(f + 1, &v, 4);
        memset(f + 5, 0x90, 10);                    // nop
        f[15] = 0xC3;                               // ret
        memset(f + 16, 0xCC, 16);
#endif
    }
    DWORD old = 0;
    VirtualProtect(mem, (size_t)n * 32, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), mem, (size_t)n * 32);
    return mem;
}
static int gen_detour() { return -1; }

// The other threads of this process now (as the hook layer lists them), or -1.
static int other_threads() {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return -1;
    THREADENTRY32 te{sizeof te};
    int n = 0;
    for (BOOL ok = Thread32First(snap, &te); ok; ok = Thread32Next(snap, &te))
        if (te.th32OwnerProcessID == GetCurrentProcessId() && te.th32ThreadID != GetCurrentThreadId()) n++;
    CloseHandle(snap);
    return n;
}

// Limits: no part of this test may run away. Each part with threads has its own deadline, and a
// watchdog thread ends the program after kWatchdogMs. The watchdog can't be relied on alone: while
// a hook is made every other thread is stopped, the watchdog too, so a hang there is only ended
// from outside. Run the test with a time and memory limit around it.
constexpr DWORD kWatchdogMs = 30000;
constexpr ULONGLONG kPartMs = 10000;
static bool past(ULONGLONG start) { return GetTickCount64() - start > kPartMs; }

int main() {
    setvbuf(stdout, nullptr, _IONBF, 0);   // every line out at once: after a stop from outside, the log shows how far it came
    std::thread([] {
        Sleep(kWatchdogMs);
        TerminateProcess(GetCurrentProcess(), 3);   // no output: printf or ExitProcess could wait on a lock
    }).detach();
    CHECK(MH_CreateHook((void*)add1, (void*)add1_detour, (void**)&g_add1_orig) == MH_ERROR_NOT_INITIALIZED);
    CHECK(MH_Initialize() == MH_OK);
    CHECK(MH_Initialize() == MH_ERROR_ALREADY_INITIALIZED);
    cinder_hook_layer_time(600000);   // this test's stops together: far more than a start's 5 s (its parts have their own limits)

    // create: trampoline ready, the target unchanged in behaviour
    CHECK(MH_CreateHook((void*)add1, (void*)add1_detour, (void**)&g_add1_orig) == MH_OK);
    CHECK(g_add1_orig != nullptr && g_add1_orig != add1);
    CHECK(g_call_add1(1) == 2);
    CHECK(g_add1_orig(1) == 2);
    CHECK(MH_CreateHook((void*)add1, (void*)add1_detour, nullptr) == MH_ERROR_ALREADY_CREATED);
    CHECK(MH_CreateHook((void*)&g_data, (void*)add1_detour, nullptr) == MH_ERROR_NOT_EXECUTABLE);
#if defined(_M_ARM64)
    CHECK(MH_CreateHook((uint8_t*)add1 + 2, (void*)add1_detour, nullptr) == MH_ERROR_UNSUPPORTED_FUNCTION);   // not aligned
#endif
    CHECK(MH_EnableHook((void*)twice) == MH_ERROR_NOT_CREATED);

    // enable / disable
    CHECK(MH_EnableHook((void*)add1) == MH_OK);
    CHECK(g_call_add1(1) == 102);
    CHECK(MH_EnableHook((void*)add1) == MH_ERROR_ENABLED);
    CHECK(MH_DisableHook((void*)add1) == MH_OK);
    CHECK(g_call_add1(1) == 2);
    CHECK(MH_DisableHook((void*)add1) == MH_ERROR_DISABLED);

    // queued, and MH_ALL_HOOKS
    CHECK(MH_CreateHook((void*)twice, (void*)twice_detour, (void**)&g_twice_orig) == MH_OK);
    CHECK(MH_QueueEnableHook((void*)add1) == MH_OK);
    CHECK(g_call_add1(1) == 2);                       // nothing until applied
    CHECK(MH_ApplyQueued() == MH_OK);
    CHECK(g_call_add1(1) == 102 && g_call_twice(3) == 6);
    CHECK(MH_EnableHook(MH_ALL_HOOKS) == MH_OK);
    CHECK(g_call_twice(3) == 1006);
    CHECK(MH_QueueDisableHook(MH_ALL_HOOKS) == MH_OK && MH_ApplyQueued() == MH_OK);
    CHECK(g_call_add1(1) == 2 && g_call_twice(3) == 6);

    // a hook switched on its own loses its queued mark (as in MinHook): a later MH_ApplyQueued leaves it
    CHECK(MH_QueueEnableHook((void*)add1) == MH_OK);
    CHECK(MH_EnableHook((void*)add1) == MH_OK && MH_DisableHook((void*)add1) == MH_OK);
    CHECK(MH_ApplyQueued() == MH_OK);
    CHECK(g_call_add1(1) == 2);                       // still off
    CHECK(MH_QueueDisableHook((void*)twice) == MH_OK);
    CHECK(MH_EnableHook(MH_ALL_HOOKS) == MH_OK);      // both on, both unmarked
    CHECK(MH_ApplyQueued() == MH_OK);
    CHECK(g_call_add1(1) == 102 && g_call_twice(3) == 1006);
    CHECK(MH_DisableHook(MH_ALL_HOOKS) == MH_OK);
    CHECK(g_call_add1(1) == 2 && g_call_twice(3) == 6);

    // toggling while another thread calls the target: every call is either result
    CHECK(MH_EnableHook((void*)add1) == MH_OK);
    std::atomic<bool> stop{false};
    std::atomic<int> bad{0}, calls{0};
    std::thread t([&] {
        while (!stop) {
            int r = g_call_add1(1);
            if (r != 2 && r != 102) bad++;
            calls++;
        }
    });
    while (calls == 0) std::this_thread::yield();   // the caller runs before the toggling starts
    for (int i = 0; i < 20000; i++) {
        MH_DisableHook((void*)add1);
        MH_EnableHook((void*)add1);
    }
    stop = true;
    t.join();
    CHECK(bad == 0 && calls > 0);

    // a batch: created hooks leave their targets as they are and stop nobody; MH_ApplyQueued writes
    // all of them under one stop (kMaxBatch = 128 a stop: 40 is one)
    {
        constexpr int kB = 40;
        uint8_t* targets = make_targets(kB, 5000);
        CHECK(targets != nullptr);
        if (targets) {
            using G = int (*)();
            uint8_t before[kB * 32];
            memcpy(before, targets, sizeof before);
            const unsigned long long s0 = cinder_hook_layer_stops();
            int made = 0;
            for (int i = 0; i < kB; i++)
                if (MH_CreateHook(targets + i * 32, (void*)gen_detour, nullptr) == MH_OK) made++;
            CHECK(made == kB);
            CHECK(cinder_hook_layer_stops() == s0);                       // create: nothing stopped
            CHECK(memcmp(before, targets, sizeof before) == 0);           // nor written
            CHECK(MH_RemoveHook(targets + 3 * 32) == MH_OK);              // never enabled: nothing to put back
            CHECK(cinder_hook_layer_stops() == s0 && memcmp(before, targets, sizeof before) == 0);
            for (int i = 0; i < kB; i++)
                if (i != 3) CHECK(MH_QueueEnableHook(targets + i * 32) == MH_OK);
            const int threads = other_threads();
            CHECK(threads >= 0 && threads < kB - 1);                     // more hooks than threads
            CHECK(((G)(targets + 1 * 32))() == 5001);                     // nothing until applied
            CHECK(MH_ApplyQueued() == MH_OK);
            CHECK(cinder_hook_layer_stops() == s0 + 1);                   // one stop for the batch
            int hooked = 0;
            for (int i = 0; i < kB; i++) if (i != 3 && ((G)(targets + i * 32))() == -1) hooked++;
            CHECK(hooked == kB - 1);
            CHECK(((G)(targets + 3 * 32))() == 5003);
            CHECK(MH_QueueDisableHook(MH_ALL_HOOKS) == MH_OK && MH_ApplyQueued() == MH_OK);
            CHECK(cinder_hook_layer_stops() == s0 + 1);                   // disabling stops nobody
            CHECK(((G)(targets + 1 * 32))() == 5001);
            CHECK(MH_EnableHook(MH_ALL_HOOKS) == MH_OK);                  // all written already
            CHECK(cinder_hook_layer_stops() == s0 + 1 && ((G)(targets + 1 * 32))() == -1);
            CHECK(MH_DisableHook(MH_ALL_HOOKS) == MH_OK);
            CHECK(g_call_add1(1) == 2 && g_call_twice(3) == 6);
        }
    }

    // a batch of fewer hooks than there are other threads (all parked): every thread stopped, only
    // the hooks of the batch written, none of the targets next to them
    {
        constexpr int kT = 48, kH = 3, kN = 12;
        HANDLE go = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        std::vector<std::thread> parked;
        for (int i = 0; go && i < kT; i++) parked.emplace_back([go] { WaitForSingleObject(go, 20000); });
        uint8_t* targets = make_targets(kN, 6000);
        CHECK(go != nullptr && targets != nullptr);
        if (targets) {
            using G = int (*)();
            uint8_t before[kN * 32];
            memcpy(before, targets, sizeof before);
            const int threads = other_threads();
            CHECK(threads > kH * 10);                                     // more threads than hooks
            const unsigned long long s0 = cinder_hook_layer_stops();
            for (int i = 0; i < kH; i++) {
                CHECK(MH_CreateHook(targets + i * 32, (void*)gen_detour, nullptr) == MH_OK);
                CHECK(MH_QueueEnableHook(targets + i * 32) == MH_OK);
            }
            CHECK(MH_ApplyQueued() == MH_OK);
            CHECK(cinder_hook_layer_stops() == s0 + 1);
            for (int i = 0; i < kH; i++) CHECK(((G)(targets + i * 32))() == -1);
            for (int i = kH; i < kN; i++) CHECK(((G)(targets + i * 32))() == 6000 + i);
            CHECK(memcmp(before + kH * 32, targets + kH * 32, (kN - kH) * 32) == 0);   // nothing past the batch
            for (int i = 0; i < kH; i++) CHECK(MH_RemoveHook(targets + i * 32) == MH_OK);
            CHECK(memcmp(before, targets, sizeof before) == 0);          // and the batch's bytes back
        }
        if (go) SetEvent(go);
        for (auto& th : parked) th.join();
        if (go) CloseHandle(go);
    }

    // hooks made while another thread runs through an older gate of the same page: the gate page
    // must stay executable the whole time (a fault here ends the test with an access violation)
    {
        constexpr int kNew = 200;
        uint8_t* targets = make_targets(kNew, 7000);
        CHECK(targets != nullptr);
        std::atomic<bool> stop2{false};
        std::atomic<int> bad2{0}, calls2{0};
        std::thread caller([&] {
            while (!stop2) {
                int r = g_call_add1(1);
                if (r != 2 && r != 102) bad2++;
                calls2++;
            }
        });
        while (calls2 == 0) std::this_thread::yield();
        int made = 0;
        const ULONGLONG t0 = GetTickCount64();
        for (int i = 0; targets && i < kNew && !past(t0); i++)   // each written on its own (one stop each)
            if (MH_CreateHook(targets + i * 32, (void*)gen_detour, nullptr) == MH_OK &&
                MH_EnableHook(targets + i * 32) == MH_OK && MH_DisableHook(targets + i * 32) == MH_OK)
                made++;
        stop2 = true;
        caller.join();
        CHECK(!past(t0));
        CHECK(made == kNew);
        CHECK(bad2 == 0 && calls2 > 0);
        if (targets) {
            using G = int (*)();
            CHECK(((G)(targets + 5 * 32))() == 7005);            // disabled: the original
            CHECK(MH_EnableHook(targets + 5 * 32) == MH_OK);
            CHECK(((G)(targets + 5 * 32))() == -1);
        }
    }

    // hooks made while threads start and end: every hook must still be made. Capped: at most
    // kTotal threads in all, kLive alive at once, and kPartMs for the whole part.
    {
        constexpr int kNew = 100, kTotal = 2000, kLive = 64;
        uint8_t* targets = make_targets(kNew, 9000);
        CHECK(targets != nullptr);
        const ULONGLONG t0 = GetTickCount64();
        std::atomic<bool> stop3{false}, spawning{true};
        std::atomic<int> started{0};
        std::thread spawner([&] {
            HANDLE live[kLive];
            int n = 0;
            auto reap = [&](DWORD wait_ms) {
                if (!n) return;
                DWORD w = WaitForMultipleObjects((DWORD)n, live, FALSE, wait_ms);
                if (w >= WAIT_OBJECT_0 && w < WAIT_OBJECT_0 + (DWORD)n) {
                    CloseHandle(live[w - WAIT_OBJECT_0]);
                    live[w - WAIT_OBJECT_0] = live[--n];
                }
            };
            while (!stop3 && started < kTotal && !past(t0)) {
                if (n == kLive) { reap(100); continue; }
                HANDLE h = CreateThread(nullptr, 64 * 1024, [](LPVOID) -> DWORD { return 0; }, nullptr,
                                        STACK_SIZE_PARAM_IS_A_RESERVATION, nullptr);
                if (!h) break;
                live[n++] = h;
                started++;
                reap(0);
            }
            spawning = false;
            if (n) WaitForMultipleObjects((DWORD)n, live, TRUE, 2000);
            for (int i = 0; i < n; i++) CloseHandle(live[i]);
        });
        while (started == 0 && !past(t0)) std::this_thread::yield();
        int made = 0, failed = 0, during = 0;
        MH_STATUS last = MH_OK;
        for (int i = 0; targets && i < kNew && !past(t0); i++) {
            MH_STATUS st = MH_CreateHook(targets + i * 32, (void*)gen_detour, nullptr);
            if (st == MH_OK) st = MH_EnableHook(targets + i * 32);       // the write: the threads stopped
            if (st == MH_OK) st = MH_DisableHook(targets + i * 32);
            if (st == MH_OK) { made++; if (spawning) during++; } else { failed++; last = st; }
        }
        stop3 = true;
        spawner.join();
        std::printf("thread churn: %d of %d hooks made while threads were being started, %d threads started\n",
                    during, kNew, started.load());
        if (failed) std::printf("thread churn: %d of %d hooks failed (last %s), %d threads started\n", failed, kNew,
                                MH_StatusToString(last), started.load());
        CHECK(!past(t0));
        CHECK(made == kNew);
        CHECK(started <= kTotal);
        if (targets) {
            using G = int (*)();
            CHECK(((G)(targets + 7 * 32))() == 9007);
        }
    }

    // the time for all stops used up: what isn't written yet stays off, the rest still switches
    {
        uint8_t* targets = make_targets(2, 8000);
        CHECK(targets != nullptr);
        if (targets) {
            using G = int (*)();
            CHECK(MH_CreateHook(targets, (void*)gen_detour, nullptr) == MH_OK);
            CHECK(MH_CreateHook(targets + 32, (void*)gen_detour, nullptr) == MH_OK);
            CHECK(MH_EnableHook(targets) == MH_OK && MH_DisableHook(targets) == MH_OK);   // written while there is time
            cinder_hook_layer_time((long long)cinder_hook_layer_time(-1));   // none left: the total is what is used
            const unsigned long long s0 = cinder_hook_layer_stops();
            CHECK(MH_EnableHook(targets + 32) != MH_OK);                  // not written: off
            CHECK(((G)(targets + 32))() == 8001 && cinder_hook_layer_stops() == s0);
            CHECK(MH_EnableHook(targets) == MH_OK && ((G)targets)() == -1);   // written before: switches without a stop
            CHECK(MH_DisableHook(targets) == MH_OK && ((G)targets)() == 8000);
            CHECK(MH_RemoveHook(targets + 32) == MH_OK);                  // never written: removed without a stop
            cinder_hook_layer_time(600000);
            CHECK(MH_RemoveHook(targets) == MH_OK && ((G)targets)() == 8000);
        }
    }

    // remove: the target is restored; a second create on it works again
    CHECK(MH_RemoveHook((void*)add1) == MH_OK);
    CHECK(g_call_add1(1) == 2);
    CHECK(MH_RemoveHook((void*)add1) == MH_ERROR_NOT_CREATED);
    CHECK(MH_CreateHook((void*)add1, (void*)add1_detour, (void**)&g_add1_orig) == MH_OK);
    CHECK(MH_EnableHook((void*)add1) == MH_OK && g_call_add1(1) == 102);

    CHECK(MH_CreateHookApi(L"no-such-module.dll", "x", (void*)add1_detour, nullptr) == MH_ERROR_MODULE_NOT_FOUND);
    CHECK(MH_CreateHookApi(L"kernel32.dll", "NoSuchExport", (void*)add1_detour, nullptr) == MH_ERROR_FUNCTION_NOT_FOUND);
    CHECK(std::string_view(MH_StatusToString(MH_ERROR_ENABLED)) == "MH_ERROR_ENABLED");

    // uninitialize removes every hook
    CHECK(MH_Uninitialize() == MH_OK);
    CHECK(g_call_add1(1) == 2 && g_call_twice(3) == 6);
    CHECK(MH_EnableHook((void*)add1) == MH_ERROR_NOT_INITIALIZED);

    // AllocateBuffer (MinHook's buffer.c, used by ui/ui_inject.cpp): 64-byte executable slots within 2 GB
    {
        uint8_t* a = (uint8_t*)AllocateBuffer((void*)add1);
        uint8_t* b = (uint8_t*)AllocateBuffer((void*)add1);
        CHECK(a && b && a != b);
        for (uint8_t* p : {a, b}) {
            if (!p) continue;
            int64_t d = (int64_t)(p - (uint8_t*)add1);
            CHECK(d == (int32_t)d);
            MEMORY_BASIC_INFORMATION mi;
            CHECK(VirtualQuery(p, &mi, sizeof mi) && (mi.Protect & PAGE_EXECUTE_READWRITE));
        }
        if (a && b) CHECK(a + 64 <= b || b + 64 <= a);
    }

    std::printf(g_fail ? "minhook_detours_test: %d failed\n" : "minhook_detours_test: ok\n", g_fail);
    return g_fail ? 1 : 0;
}
