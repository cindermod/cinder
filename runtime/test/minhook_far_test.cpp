// platform/win_arm64/minhook_detours.cpp's far patch, on ARM64 only: a function with no free memory
// within a branch's reach (+-128 MB), as every hooked function deep inside Phoenix's 491 MB
// Discord.exe for ARM64 is. Here the function lies in the middle of 1 GB of reserved memory, so the
// near patch can't be used: before the far patch, MH_CreateHook answered MH_ERROR_MEMORY_ALLOC.
// Also: what the far patch refuses (a branch into its second or third instruction, a call or the
// function's end in its first two), PC-relative instructions in the bytes it moves, a stopped thread
// inside its 12 bytes, the queue, removal, and the near patch where memory is in reach.
// runtime\test\minhook_far_test.cmd (builds on x64, runs on an ARM64 machine)
#if !defined(_M_ARM64)
#error minhook_far_test.cpp: ARM64 only
#endif
#include "MinHook.h"

#include <windows.h>

#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>

extern "C" unsigned long long cinder_hook_layer_time(long long total_ms);   // platform/win_arm64/minhook_detours.cpp

static int g_fail = 0, g_checks = 0;

void vp_log(const char* fmt, ...) {
    va_list a;
    va_start(a, fmt);
    std::printf("log: ");
    std::vprintf(fmt, a);
    std::printf("\n");
    va_end(a);
}
#define CHECK(c)                                                                        \
    do {                                                                                \
        g_checks++;                                                                     \
        if (!(c)) { std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); g_fail++; } \
    } while (0)

using Fn = uint64_t (*)(uint64_t);

// The test functions, as machine code (64 bytes apart, udf #0 between them).
static const uint32_t kAdd3[] = {0x91000400, 0x91000400, 0x91000400, 0xD65F03C0};   // add x0, x0, #1 (3x); ret
static const uint32_t kAdd3b[] = {0x91000400, 0x91000400, 0x91000400, 0xD65F03C0};  // the same, for the thread case
static const uint32_t kAdr[] = {0x10000081,                     // adr x1, #16 (PC-relative, in the moved bytes)
                                0xF9400020,                     // ldr x0, [x1]
                                0x91000800,                     // add x0, x0, #2
                                0xD65F03C0,                     // ret
                                42, 0};                         // the 8 bytes adr points at: 42
static const uint32_t kCbz[] = {0xAA0003E8,                     // mov x8, x0
                                0xD503201F,                     // nop
                                0xB4000068,                     // cbz x8, #12 (PC-relative, moved)
                                0xD28000E0, 0xD65F03C0,         // mov x0, #7; ret
                                0xD2800120, 0xD65F03C0};        // mov x0, #9; ret
static const uint32_t kLoop[] = {0xD2800001,                    // mov x1, #0
                                 0x91000421,                    // add x1, x1, #1   <- the loop's head: +4
                                 0xEB00003F,                    // cmp x1, x0
                                 0x54FFFFCB,                    // b.lt +4
                                 0xAA0103E0, 0xD65F03C0};       // mov x0, x1; ret
static const uint32_t kCall[] = {0xD10043FF,                    // sub sp, sp, #16
                                 0x94000003,                    // bl #12: its return lands on +8
                                 0x910043FF, 0xD65F03C0,        // add sp, sp, #16; ret
                                 0xD65F03C0};                   // ret
static const uint32_t kShort[] = {0xD28000A0, 0xD65F03C0};      // mov x0, #5; ret: only 8 bytes

static Fn g_add3_orig, g_add3b_orig, g_adr_orig, g_cbz_orig, g_near_orig;
static uint64_t add3_detour(uint64_t x) { return g_add3_orig(x) + 1000; }
static uint64_t add3b_detour(uint64_t x) { return g_add3b_orig(x) + 2000; }
static uint64_t adr_detour(uint64_t x) { return g_adr_orig(x) + 100; }
static uint64_t cbz_detour(uint64_t x) { return g_cbz_orig(x) * 10; }
static uint64_t near_detour(uint64_t x) { return g_near_orig(x) + 5000; }

static uint8_t* place(uint8_t* page, int slot, const uint32_t* code, size_t words) {
    uint8_t* p = page + 64 * slot;
    memcpy(p, code, words * 4);
    return p;
}

// Whether a 64 KB block could be had within `reach` of p (what the near patch looks for).
static bool free_block_within(const uint8_t* p, int64_t reach) {
    MEMORY_BASIC_INFORMATION mi;
    for (const uint8_t* a = p - reach; a < p + reach;) {
        if (!VirtualQuery(a, &mi, sizeof mi)) return false;
        if (mi.State == MEM_FREE && mi.RegionSize >= 0x10000) return true;
        a = (const uint8_t*)mi.BaseAddress + mi.RegionSize;
    }
    return false;
}

static bool is_far(const uint8_t* t) {
    uint32_t w[3];
    memcpy(w, t, 12);
    return (w[0] & 0x9F00001Fu) == 0x90000010u && (w[1] & 0xFFC003FFu) == 0xF9400210u && w[2] == 0xD61F0200u;
}

static DWORD WINAPI idle_thread(LPVOID) { return 0; }

int main() {
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    cinder_hook_layer_time(60000);
    CHECK(MH_Initialize() == MH_OK);

    // 1 GB reserved, one page in its middle: nothing free within 128 MB of the code there
    constexpr size_t kSpan = 1ull << 30;
    uint8_t* span = (uint8_t*)VirtualAlloc(nullptr, kSpan, MEM_RESERVE, PAGE_NOACCESS);
    CHECK(span != nullptr);
    if (!span) return 1;
    uint8_t* page = (uint8_t*)VirtualAlloc(span + kSpan / 2, 0x1000, MEM_COMMIT, PAGE_READWRITE);
    CHECK(page != nullptr);
    if (!page) return 1;
    memset(page, 0, 0x1000);                                   // udf #0 everywhere else
    uint8_t* add3 = place(page, 0, kAdd3, 4);
    uint8_t* add3b = place(page, 1, kAdd3b, 4);
    uint8_t* adr = place(page, 2, kAdr, 6);
    uint8_t* cbz = place(page, 3, kCbz, 7);
    uint8_t* loop = place(page, 4, kLoop, 6);
    uint8_t* call = place(page, 5, kCall, 5);
    uint8_t* shrt = place(page, 6, kShort, 2);
    DWORD old;
    CHECK(VirtualProtect(page, 0x1000, PAGE_EXECUTE_READ, &old));
    FlushInstructionCache(GetCurrentProcess(), page, 0x1000);
    CHECK(!free_block_within(add3, 128ll << 20));             // the case of the Surface: none in reach
    uint8_t before[0x1000];
    memcpy(before, page, sizeof before);

    // made: far, since nothing is near (before the far patch: MH_ERROR_MEMORY_ALLOC)
    MH_STATUS st = MH_CreateHook(add3, (void*)&add3_detour, (void**)&g_add3_orig);
    std::printf("create add3 (no memory within 128 MB): %s\n", MH_StatusToString(st));
    CHECK(st == MH_OK);
    CHECK(memcmp(page, before, sizeof before) == 0);          // made: the target unchanged
    CHECK(((Fn)add3)(1) == 4);
    if (st == MH_OK) {
        CHECK(MH_EnableHook(add3) == MH_OK);
        CHECK(is_far(add3));
        CHECK(memcmp(add3 + 12, before + 12, 0x1000 - 12) == 0);   // 12 bytes changed, nothing else
        CHECK(((Fn)add3)(1) == 1004);                      // the detour, and through it the original
        CHECK(g_add3_orig(1) == 4);
        CHECK(MH_DisableHook(add3) == MH_OK);
        CHECK(((Fn)add3)(1) == 4);                         // disabled: the trampoline
        CHECK(MH_EnableHook(add3) == MH_OK);
        CHECK(((Fn)add3)(5) == 1008);
    }

    // PC-relative instructions among the three moved ones: relocated, also through the queue
    st = MH_CreateHook(adr, (void*)&adr_detour, (void**)&g_adr_orig);
    CHECK(st == MH_OK);
    MH_STATUS st2 = MH_CreateHook(cbz, (void*)&cbz_detour, (void**)&g_cbz_orig);
    CHECK(st2 == MH_OK);
    if (st == MH_OK && st2 == MH_OK) {
        CHECK(MH_QueueEnableHook(adr) == MH_OK);
        CHECK(MH_QueueEnableHook(cbz) == MH_OK);
        CHECK(MH_ApplyQueued() == MH_OK);
        CHECK(is_far(adr) && is_far(cbz));
        CHECK(((Fn)adr)(0) == 144);                        // 42 + 2 (adr moved) + 100
        CHECK(((Fn)cbz)(0) == 90);                         // cbz taken, from the trampoline
        CHECK(((Fn)cbz)(1) == 70);                         // not taken: back in the function at +12
    }

    // refused, nothing written: a branch into +4, a call at +4, a function of 8 bytes
    st = MH_CreateHook(loop, (void*)&add3_detour, nullptr);
    std::printf("create loop (branch into +4): %s\n", MH_StatusToString(st));
    CHECK(st == MH_ERROR_UNSUPPORTED_FUNCTION);
    CHECK(MH_CreateHook(call, (void*)&add3_detour, nullptr) == MH_ERROR_UNSUPPORTED_FUNCTION);
    CHECK(MH_CreateHook(shrt, (void*)&add3_detour, nullptr) == MH_ERROR_UNSUPPORTED_FUNCTION);
    CHECK(memcmp(loop, before + (loop - page), 64 * 3) == 0);
    CHECK(((Fn)loop)(3) == 3 && ((Fn)shrt)(0) == 5);

    // a stopped thread at +4: no write while it is there, written once it is gone
    st = MH_CreateHook(add3b, (void*)&add3b_detour, (void**)&g_add3b_orig);
    CHECK(st == MH_OK);
    HANDLE th = CreateThread(nullptr, 0, idle_thread, nullptr, CREATE_SUSPENDED, nullptr);
    CHECK(th != nullptr);
    if (st == MH_OK && th) {
        alignas(16) CONTEXT ctx;
        memset(&ctx, 0, sizeof ctx);
        ctx.ContextFlags = CONTEXT_CONTROL;
        CHECK(GetThreadContext(th, &ctx));
        ctx.Pc = (DWORD64)(add3b + 4);
        CHECK(SetThreadContext(th, &ctx));
        st = MH_EnableHook(add3b);
        std::printf("enable add3b with a thread at +4: %s\n", MH_StatusToString(st));
        CHECK(st != MH_OK);
        CHECK(memcmp(add3b, kAdd3b, 16) == 0);             // unchanged
        CHECK(TerminateThread(th, 0));
        CHECK(WaitForSingleObject(th, 5000) == WAIT_OBJECT_0);
        CloseHandle(th);
        CHECK(MH_EnableHook(add3b) == MH_OK);
        CHECK(is_far(add3b) && ((Fn)add3b)(0) == 2003);
    }

    // removed: the original bytes back
    CHECK(MH_RemoveHook(add3) == MH_OK);
    CHECK(memcmp(add3, kAdd3, 16) == 0 && ((Fn)add3)(1) == 4);

    // near where memory is in reach: one instruction, b gate
    uint8_t* np = (uint8_t*)VirtualAlloc(nullptr, 0x1000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    CHECK(np != nullptr);
    if (np) {
        memset(np, 0, 0x1000);
        uint8_t* nf = place(np, 0, kAdd3, 4);
        CHECK(VirtualProtect(np, 0x1000, PAGE_EXECUTE_READ, &old));
        FlushInstructionCache(GetCurrentProcess(), np, 0x1000);
        CHECK(free_block_within(nf, 128ll << 20));
        CHECK(MH_CreateHook(nf, (void*)&near_detour, (void**)&g_near_orig) == MH_OK);
        CHECK(MH_EnableHook(nf) == MH_OK);
        uint32_t w0;
        memcpy(&w0, nf, 4);
        CHECK((w0 & 0xFC000000u) == 0x14000000u);           // b gate
        CHECK(memcmp(nf + 4, kAdd3 + 1, 12) == 0);         // the rest as it was
        CHECK(((Fn)nf)(1) == 5004);
    }

    CHECK(MH_Uninitialize() == MH_OK);
    CHECK(memcmp(adr, kAdr, 24) == 0 && memcmp(cbz, kCbz, 28) == 0 && memcmp(add3b, kAdd3b, 16) == 0);
    std::printf("%s: %d of %d checks failed\n", g_fail ? "FAIL" : "PASS", g_fail, g_checks);
    return g_fail ? 1 : 0;
}
