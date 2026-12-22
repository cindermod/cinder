// MinHook's API (include/MinHook.h) for Windows on ARM64, where MinHook does not run. The x64 build
// keeps MinHook; this file also builds for x64, only to test it on an x64 host (x64-detours).
//
// MinHook's model is create (trampoline ready, target patched but behaving as before), then
// enable/disable as often as needed. Each hook has a gate: two instructions that jump through a
// pointer cell. The target's first instruction (ARM64; the first 5 bytes on x64) becomes a branch
// to the gate. The cell holds the trampoline while the hook is disabled (the target behaves as
// before) and the detour while it is enabled; enable and disable are one atomic pointer store, so
// no thread is stopped for them. MH_RemoveHook (and MH_Uninitialize) writes the original bytes back;
// the gate then leads to the target, and gates and trampolines are never freed, so a thread still in
// one can't land on freed memory.
//
// Microsoft Detours is only used to copy (and relocate) the instructions the patch replaces
// (DetourCopyInstruction, which allocates nothing). The patch itself is written here, because of
// what may happen while the other threads are stopped (patch(), below).
//
// Memory: blocks of 64 KB near the target (a branch reaches +-128 MB on ARM64, a jmp rel32 +-2 GB on
// x64). Page 0 holds the cells (RW). Each hook gets one fresh page of its own for its gate and its
// trampoline, written while it is new, made executable once and never written again: threads run
// through other hooks' gates at any time, so no page in use ever loses its execute right.
#include "MinHook.h"

#include <windows.h>
#include <tlhelp32.h>

#include <cstdint>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <vector>

#include "detours.h"

namespace {

constexpr size_t kPage = 0x1000;
constexpr size_t kBlockSize = 0x10000;                       // one allocation granule
constexpr size_t kHookPages = kBlockSize / kPage - 1;         // page 0: the cells
constexpr size_t kMaxThreads = 4096;                          // more: the hook fails, nothing stopped
constexpr ULONGLONG kPrepareMs = 2000;                        // phase A's budget (see patch())
#if defined(_M_ARM64)
constexpr size_t kPatch = 4;                                  // one instruction: b gate
constexpr int64_t kReach = (128ll << 20) - (int64_t)kBlockSize;
#elif defined(_M_X64)
constexpr size_t kPatch = 5;                                  // jmp rel32 gate
constexpr int64_t kReach = (2ll << 30) - (int64_t)kBlockSize;
#else
#error minhook_detours.cpp: ARM64 (or x64 for its test) only
#endif

struct Block {
    uint8_t* base;
    size_t used;                                  // hook pages handed out
};

struct Hook {
    void* target = nullptr;
    void* detour = nullptr;
    void* real = nullptr;                         // the trampoline: the original function
    void* volatile* cell = nullptr;
    void* gate = nullptr;
    uint8_t saved[kPatch] = {};                   // the target's bytes the patch replaced
    bool enabled = false;
    bool queued = false, queue_enable = false;
};

std::mutex g_mu;                                  // every MH_* call; the arrays below too
bool g_init = false;
std::vector<Block> g_blocks;
std::unordered_map<void*, Hook> g_hooks;
// The other threads, for patch(): fixed arrays, so nothing is allocated while they are stopped.
HANDLE g_threads[kMaxThreads];
HANDLE g_held[kMaxThreads];

bool executable(void* p) {
    MEMORY_BASIC_INFORMATION mbi{};
    if (!VirtualQuery(p, &mbi, sizeof mbi) || mbi.State != MEM_COMMIT) return false;
    return (mbi.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY)) != 0;
}

bool in_reach(const void* a, const void* b) {
    int64_t d = (int64_t)((const uint8_t*)a - (const uint8_t*)b);
    return d < kReach && d > -kReach;
}

// A new 64 KB block within reach of `to`, or nullptr. Free regions are searched as MinHook's
// buffer.c does: from `to` downward, then upward, in allocation-granularity steps.
uint8_t* alloc_block_near(const void* to) {
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    const uintptr_t gran = si.dwAllocationGranularity, o = (uintptr_t)to;
    const uintptr_t lo = o > (uintptr_t)kReach + (uintptr_t)si.lpMinimumApplicationAddress ? o - (uintptr_t)kReach : (uintptr_t)si.lpMinimumApplicationAddress;
    const uintptr_t hi = o < (uintptr_t)si.lpMaximumApplicationAddress - (uintptr_t)kReach ? o + (uintptr_t)kReach : (uintptr_t)si.lpMaximumApplicationAddress;
    auto take = [&](uintptr_t a) { return (uint8_t*)VirtualAlloc((void*)a, kBlockSize, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE); };
    MEMORY_BASIC_INFORMATION mi;
    for (uintptr_t a = o - o % gran; a >= lo + gran;) {   // downward
        a -= gran;
        if (!VirtualQuery((void*)a, &mi, sizeof mi)) break;
        if (mi.State == MEM_FREE) {
            if (uint8_t* p = take(a)) return p;
            continue;
        }
        if ((uintptr_t)mi.AllocationBase < lo + gran) break;
        a = (uintptr_t)mi.AllocationBase;
    }
    for (uintptr_t a = o - o % gran + gran; a + kBlockSize <= hi;) {   // upward
        if (!VirtualQuery((void*)a, &mi, sizeof mi)) break;
        if (mi.State == MEM_FREE)
            if (uint8_t* p = take(a)) return p;
        uintptr_t next = (uintptr_t)mi.BaseAddress + mi.RegionSize;
        next = (next + gran - 1) / gran * gran;
        a = next > a ? next : a + gran;
    }
    return nullptr;
}

// A fresh hook page within reach of `target` and its cell, or false.
bool take_page(const void* target, uint8_t** page, void* volatile** cell) {
    Block* b = nullptr;
    for (Block& x : g_blocks)
        if (x.used < kHookPages && in_reach(x.base, target) && in_reach(x.base + kBlockSize, target)) { b = &x; break; }
    if (!b) {
        uint8_t* mem = alloc_block_near(target);
        if (!mem) return false;
        g_blocks.push_back({mem, 0});
        b = &g_blocks.back();
    }
    size_t i = b->used++;
    *page = b->base + (i + 1) * kPage;
    *cell = (void* volatile*)b->base + i;
    return true;
}

// The gate at `code`: a jump through `cell`. Bytes written.
size_t write_gate(uint8_t* code, void* volatile* cell) {
#if defined(_M_ARM64)
    int64_t delta = (int64_t)((uint8_t*)cell - code);   // within the block: in the 1 MB literal range
    uint32_t ldr = 0x58000010u | ((uint32_t)((delta >> 2) & 0x7FFFF) << 5);   // ldr x16, cell
    uint32_t br = 0xD61F0200u;                                                   // br x16
    memcpy(code, &ldr, 4);
    memcpy(code + 4, &br, 4);
    return 8;
#else
    int32_t d32 = (int32_t)((int64_t)((uint8_t*)cell - (code + 6)));
    code[0] = 0xFF; code[1] = 0x25;                                              // jmp [rip+d32]
    memcpy(code + 2, &d32, 4);
    return 6;
#endif
}

// The trampoline at `code`: the instructions the patch replaces (relocated by Detours), then a jump
// back to the first one after them. Bytes written, or 0 if the target can't be patched.
size_t write_trampoline(uint8_t* code, uint8_t* target) {
    uint8_t* dst = code;
    uint8_t* src = target;
    while ((size_t)(src - target) < kPatch) {
        void* jump_to = nullptr;
        LONG extra = 0;
        uint8_t* next = (uint8_t*)DetourCopyInstruction(dst, nullptr, src, &jump_to, &extra);
        if (!next || next <= src) return 0;
#if defined(_M_X64)
        // the function ends (ret, jmp, int3) inside the bytes the patch needs: too small
        if (*src == 0xC3 || *src == 0xC2 || *src == 0xCC || *src == 0xE9 || *src == 0xEB) return 0;
#endif
        dst += (next - src) + extra;
        src = next;
        if (dst - code > 128) return 0;
    }
#if defined(_M_ARM64)
    while (((uintptr_t)dst & 7) != 0) { uint32_t nop = 0xD503201Fu; memcpy(dst, &nop, 4); dst += 4; }
    uint32_t ldr = 0x58000051u;                   // ldr x17, #8 (x17: IP1, free between calls)
    uint32_t br = 0xD61F0220u;                    // br x17
    uint64_t back = (uint64_t)src;
    memcpy(dst, &ldr, 4); memcpy(dst + 4, &br, 4); memcpy(dst + 8, &back, 8);
    dst += 16;
#else
    dst[0] = 0xFF; dst[1] = 0x25; memset(dst + 2, 0, 4);   // jmp [rip+0]
    uint64_t back = (uint64_t)src;
    memcpy(dst + 6, &back, 8);
    dst += 14;
#endif
    return (size_t)(dst - code);
}

// The patch: a branch from the target to its gate.
void patch_bytes(uint8_t* out, const uint8_t* target, const uint8_t* gate) {
#if defined(_M_ARM64)
    int64_t d = (int64_t)(gate - target) >> 2;
    uint32_t b = 0x14000000u | (uint32_t)(d & 0x03FFFFFF);   // b gate
    memcpy(out, &b, 4);
#else
    int32_t d32 = (int32_t)((int64_t)(gate - (target + 5)));
    out[0] = 0xE9;                                           // jmp rel32
    memcpy(out + 1, &d32, 4);
#endif
}

// Opens every other thread of the process into g_threads; their number, or -1 when there are more
// than kMaxThreads (the hook then fails: nothing is stopped, nothing changed).
int open_threads() {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    int n = 0;
    bool too_many = false;
    THREADENTRY32 te{sizeof te};
    DWORD pid = GetCurrentProcessId(), me = GetCurrentThreadId();
    for (BOOL ok = Thread32First(snap, &te); ok; ok = Thread32Next(snap, &te)) {
        if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
        if (n == (int)kMaxThreads) { too_many = true; break; }
        HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT, FALSE, te.th32ThreadID);
        if (h) g_threads[n++] = h;
    }
    CloseHandle(snap);
    if (too_many) {
        for (int i = 0; i < n; i++) CloseHandle(g_threads[i]);
        return -1;
    }
    return n;
}

// Writes `bytes` (kPatch of them) over the target, the other threads stopped. Three phases:
//
// A. Everything that may allocate, take a lock or wait runs while every thread runs: the thread
//    list (fixed array, at most kMaxThreads), and making the target's page writable while it stays
//    executable (its other code keeps running). Writing the page's own bytes back to it makes the
//    private copy of an image page now, not in phase B. Phase A is bounded by kPrepareMs: with a
//    storm of threads the heap or the loader may make us wait; past the budget the hook fails, with
//    nothing stopped or changed.
// B. The threads are stopped, and nothing in this phase allocates, loads a module, takes a lock or
//    waits on one: SuspendThread, GetThreadContext, the store, FlushInstructionCache and
//    ResumeThread are system calls only, and the arrays are fixed. A stopped thread may hold the
//    heap's or the loader's lock (a thread that is starting or ending holds the loader lock); as we
//    take neither, we can't wait for it. Every thread stopped is resumed: there is no way out of
//    the phase before the resume loop.
//    SuspendThread returns before the thread has really stopped (the request is queued); only
//    GetThreadContext waits until it has. So the context of every stopped thread is read (into one
//    CONTEXT on the stack) before anything is written, on ARM64 too, where it isn't needed for
//    anything else: a thread still running on another core while its instruction changes under it
//    is exactly what stopping them is for (on ARM64 a concurrently changed instruction may run as
//    neither the old nor the new one, unless both are branches or NOPs, which a function's first
//    instruction isn't).
//    On ARM64 the patch is one aligned instruction, so no stopped thread can be halfway through it:
//    nothing is moved. On x64 (test host only) a thread whose RIP is inside the 5 bytes makes the
//    round end without writing; it is tried again, at most kRounds times.
// C. The page's protection is set back, the handles closed.
//
// Not closed: a thread created after phase A's snapshot isn't stopped, and may run the target's
// first instruction on another core in the moment the store lands. It would have to be new (made
// in the microseconds between the snapshot and the store) and reach exactly this function's first
// instruction then; Cinder makes its hooks at start, before most of Phoenix's threads run its code.
// What would happen: the old instruction (that one call isn't hooked), the new branch (it is), or,
// as the architecture allows, something else for that one instruction, which could crash Discord.
// Taking a second list while the threads are stopped would make the gap smaller still, but needs a
// big buffer for NtQuerySystemInformation; not done.
//
// The page being writable and executable for a moment: the other code in it keeps running, as
// execute is never taken away. An image page is shared copy-on-write, so the first write gives
// this process its own copy (phase A does that write); other processes keep the file's page.
// Control Flow Guard checks indirect call targets against its bitmap, not page protection, and
// VirtualProtect on image code doesn't change the bitmap, so the functions in the page stay valid
// targets. Where the process forbids writable code (Arbitrary Code Guard), VirtualProtect fails
// and the hook fails with MH_ERROR_MEMORY_PROTECT, with nothing changed.
MH_STATUS patch(uint8_t* target, const uint8_t* bytes) {
    constexpr int kRounds = 3;
    const ULONGLONG start = GetTickCount64();
    uint8_t* page = (uint8_t*)((uintptr_t)target & ~(uintptr_t)(kPage - 1));
    size_t span = (size_t)(target + kPatch - page) > kPage ? 2 * kPage : kPage;   // x64: may cross a page
    DWORD old = 0;
    if (!VirtualProtect(page, span, PAGE_EXECUTE_READWRITE, &old)) return MH_ERROR_MEMORY_PROTECT;
    for (size_t i = 0; i < kPatch; i++) ((volatile uint8_t*)target)[i] = target[i];   // private copy now
    MH_STATUS st = MH_UNKNOWN;
    for (int round = 0; round < kRounds; round++) {
        int n = open_threads();                                                   // phase A
        if (n < 0) { st = MH_ERROR_MEMORY_ALLOC; break; }
        if (GetTickCount64() - start > kPrepareMs) {
            for (int i = 0; i < n; i++) CloseHandle(g_threads[i]);
            st = MH_UNKNOWN;
            break;
        }
        int held = 0;                                                              // phase B
        for (int i = 0; i < n; i++)
            if (SuspendThread(g_threads[i]) != (DWORD)-1) g_held[held++] = g_threads[i];
        bool inside = false;
        alignas(16) CONTEXT ctx;
        for (int i = 0; i < held; i++) {
            memset(&ctx, 0, sizeof ctx);
            ctx.ContextFlags = CONTEXT_CONTROL;
            if (!GetThreadContext(g_held[i], &ctx)) continue;   // it is ending: it runs no user code
#if defined(_M_X64)
            if (ctx.Rip > (DWORD64)target && ctx.Rip < (DWORD64)target + kPatch) inside = true;
#endif
        }
        if (!inside) {
#if defined(_M_ARM64)
            uint32_t insn;
            memcpy(&insn, bytes, 4);
            InterlockedExchange((volatile LONG*)target, (LONG)insn);   // one aligned store
#else
            memcpy(target, bytes, kPatch);
#endif
            FlushInstructionCache(GetCurrentProcess(), target, kPatch);
        }
        for (int i = 0; i < held; i++) ResumeThread(g_held[i]);
        for (int i = 0; i < n; i++) CloseHandle(g_threads[i]);                      // phase C
        if (!inside) { st = MH_OK; break; }
        Sleep(1);                                                                  // x64: let it leave
    }
    VirtualProtect(page, span, old, &old);
    return st;
}

void set_cell(void* volatile* cell, void* to) {
    InterlockedExchangePointer((PVOID volatile*)cell, to);
}

// The hook's page (gate + trampoline) and cell, ready but not patched in; false if not possible.
MH_STATUS prepare(Hook& h) {
    uint8_t* page = nullptr;
    void* volatile* cell = nullptr;
    if (!take_page(h.target, &page, &cell)) return MH_ERROR_MEMORY_ALLOC;
    size_t g = write_gate(page, cell);
    uint8_t* tramp = page + ((g + 15) & ~(size_t)15);
    if (!write_trampoline(tramp, (uint8_t*)h.target)) return MH_ERROR_UNSUPPORTED_FUNCTION;   // the page stays unused
    DWORD old = 0;
    if (!VirtualProtect(page, kPage, PAGE_EXECUTE_READ, &old)) return MH_ERROR_MEMORY_PROTECT;
    FlushInstructionCache(GetCurrentProcess(), page, kPage);
    set_cell(cell, tramp);                        // disabled: straight to the original
    h.gate = page;
    h.cell = cell;
    h.real = tramp;
    memcpy(h.saved, h.target, kPatch);
    return MH_OK;
}

MH_STATUS set_enabled(void* target, bool on) {
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (target == MH_ALL_HOOKS) {
        for (auto& [_, h] : g_hooks) {
            if (h.enabled != on) {
                set_cell(h.cell, on ? h.detour : h.real);
                h.enabled = on;
            }
        }
        return MH_OK;
    }
    auto it = g_hooks.find(target);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    Hook& h = it->second;
    if (h.enabled == on) return on ? MH_ERROR_ENABLED : MH_ERROR_DISABLED;
    set_cell(h.cell, on ? h.detour : h.real);
    h.enabled = on;
    return MH_OK;
}

MH_STATUS queue(void* target, bool on) {
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (target == MH_ALL_HOOKS) {
        for (auto& [_, h] : g_hooks) { h.queued = true; h.queue_enable = on; }
        return MH_OK;
    }
    auto it = g_hooks.find(target);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    it->second.queued = true;
    it->second.queue_enable = on;
    return MH_OK;
}

MH_STATUS remove_locked(void* target) {
    auto it = g_hooks.find(target);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    Hook& h = it->second;
    set_cell(h.cell, h.real);                     // calls still in flight go to the trampoline
    MH_STATUS st = patch((uint8_t*)h.target, h.saved);   // the original bytes back
    if (st != MH_OK) return st;
    set_cell(h.cell, h.target);                   // the gate (never freed) now reaches the target
    g_hooks.erase(it);
    return MH_OK;
}

}  // namespace

extern "C" {

MH_STATUS WINAPI MH_Initialize(VOID) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_init) return MH_ERROR_ALREADY_INITIALIZED;
    g_init = true;
    return MH_OK;
}

MH_STATUS WINAPI MH_Uninitialize(VOID) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    std::vector<void*> targets;
    for (auto& [t, _] : g_hooks) targets.push_back(t);
    MH_STATUS st = MH_OK;
    for (void* t : targets) {
        MH_STATUS r = remove_locked(t);
        if (r != MH_OK) st = r;
    }
    g_init = false;
    return st;
}

MH_STATUS WINAPI MH_CreateHook(LPVOID pTarget, LPVOID pDetour, LPVOID* ppOriginal) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (!pTarget || !pDetour || !executable(pTarget) || !executable(pDetour)) return MH_ERROR_NOT_EXECUTABLE;
    if (g_hooks.count(pTarget)) return MH_ERROR_ALREADY_CREATED;
    Hook h;
    h.target = pTarget;
    h.detour = pDetour;
    MH_STATUS st = prepare(h);                    // gate and trampoline, the cell at the trampoline
    if (st != MH_OK) return st;
    uint8_t bytes[kPatch];
    patch_bytes(bytes, (uint8_t*)pTarget, (uint8_t*)h.gate);
    st = patch((uint8_t*)pTarget, bytes);
    if (st != MH_OK) return st;                   // the target unchanged; its page stays unused
    if (ppOriginal) *ppOriginal = h.real;
    g_hooks.emplace(pTarget, h);
    return MH_OK;
}

MH_STATUS WINAPI MH_CreateHookApiEx(LPCWSTR pszModule, LPCSTR pszProcName, LPVOID pDetour, LPVOID* ppOriginal,
                                    LPVOID* ppTarget) {
    HMODULE mod = GetModuleHandleW(pszModule);
    if (!mod) return MH_ERROR_MODULE_NOT_FOUND;
    void* target = (void*)GetProcAddress(mod, pszProcName);
    if (!target) return MH_ERROR_FUNCTION_NOT_FOUND;
    if (ppTarget) *ppTarget = target;
    return MH_CreateHook(target, pDetour, ppOriginal);
}

MH_STATUS WINAPI MH_CreateHookApi(LPCWSTR pszModule, LPCSTR pszProcName, LPVOID pDetour, LPVOID* ppOriginal) {
    return MH_CreateHookApiEx(pszModule, pszProcName, pDetour, ppOriginal, nullptr);
}

MH_STATUS WINAPI MH_RemoveHook(LPVOID pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    return remove_locked(pTarget);
}

MH_STATUS WINAPI MH_EnableHook(LPVOID pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    return set_enabled(pTarget, true);
}

MH_STATUS WINAPI MH_DisableHook(LPVOID pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    return set_enabled(pTarget, false);
}

MH_STATUS WINAPI MH_QueueEnableHook(LPVOID pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    return queue(pTarget, true);
}

MH_STATUS WINAPI MH_QueueDisableHook(LPVOID pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    return queue(pTarget, false);
}

MH_STATUS WINAPI MH_ApplyQueued(VOID) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    for (auto& [_, h] : g_hooks) {
        if (!h.queued) continue;
        h.queued = false;
        if (h.enabled != h.queue_enable) {
            set_cell(h.cell, h.queue_enable ? h.detour : h.real);
            h.enabled = h.queue_enable;
        }
    }
    return MH_OK;
}

const char* WINAPI MH_StatusToString(MH_STATUS status) {
    switch (status) {
    case MH_UNKNOWN: return "MH_UNKNOWN";
    case MH_OK: return "MH_OK";
    case MH_ERROR_ALREADY_INITIALIZED: return "MH_ERROR_ALREADY_INITIALIZED";
    case MH_ERROR_NOT_INITIALIZED: return "MH_ERROR_NOT_INITIALIZED";
    case MH_ERROR_ALREADY_CREATED: return "MH_ERROR_ALREADY_CREATED";
    case MH_ERROR_NOT_CREATED: return "MH_ERROR_NOT_CREATED";
    case MH_ERROR_ENABLED: return "MH_ERROR_ENABLED";
    case MH_ERROR_DISABLED: return "MH_ERROR_DISABLED";
    case MH_ERROR_NOT_EXECUTABLE: return "MH_ERROR_NOT_EXECUTABLE";
    case MH_ERROR_UNSUPPORTED_FUNCTION: return "MH_ERROR_UNSUPPORTED_FUNCTION";
    case MH_ERROR_MEMORY_ALLOC: return "MH_ERROR_MEMORY_ALLOC";
    case MH_ERROR_MEMORY_PROTECT: return "MH_ERROR_MEMORY_PROTECT";
    case MH_ERROR_MODULE_NOT_FOUND: return "MH_ERROR_MODULE_NOT_FOUND";
    case MH_ERROR_FUNCTION_NOT_FOUND: return "MH_ERROR_FUNCTION_NOT_FOUND";
    }
    return "(unknown)";
}

// MinHook's buffer.c AllocateBuffer, which ui/ui_inject.cpp calls (not part of MinHook.h): 64 bytes
// of executable memory within 2 GB of pOrigin, never freed. Free regions are found as buffer.c does
// (VirtualQuery from pOrigin downward, then upward, in allocation-granularity steps).
LPVOID AllocateBuffer(LPVOID pOrigin) {
    constexpr size_t kSlot = 64, kRange = 0x7ff00000;
    static std::mutex mu;
    static std::vector<std::pair<uint8_t*, size_t>> regions;   // base, bytes used
    std::lock_guard<std::mutex> lk(mu);
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    const uintptr_t gran = si.dwAllocationGranularity, o = (uintptr_t)pOrigin;
    const uintptr_t lo = o > kRange + (uintptr_t)si.lpMinimumApplicationAddress ? o - kRange : (uintptr_t)si.lpMinimumApplicationAddress;
    const uintptr_t hi = o < (uintptr_t)si.lpMaximumApplicationAddress - kRange ? o + kRange : (uintptr_t)si.lpMaximumApplicationAddress;
    for (auto& [base, used] : regions)
        if (used + kSlot <= gran && (uintptr_t)base >= lo && (uintptr_t)base + gran <= hi) {
            uint8_t* p = base + used;
            used += kSlot;
            return p;
        }
    auto take = [&](uintptr_t a) -> uint8_t* {
        uint8_t* p = (uint8_t*)VirtualAlloc((void*)a, gran, MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE);
        if (p) regions.push_back({p, kSlot});
        return p;
    };
    MEMORY_BASIC_INFORMATION mi;
    for (uintptr_t a = o - o % gran; a >= lo + gran;) {   // downward
        a -= gran;
        if (!VirtualQuery((void*)a, &mi, sizeof mi)) break;
        if (mi.State == MEM_FREE) {
            if (uint8_t* p = take(a)) return p;
            continue;
        }
        if ((uintptr_t)mi.AllocationBase < lo + gran) break;
        a = (uintptr_t)mi.AllocationBase;
    }
    for (uintptr_t a = o - o % gran + gran; a + gran <= hi;) {   // upward
        if (!VirtualQuery((void*)a, &mi, sizeof mi)) break;
        if (mi.State == MEM_FREE)
            if (uint8_t* p = take(a)) return p;
        uintptr_t next = (uintptr_t)mi.BaseAddress + mi.RegionSize;
        next = (next + gran - 1) / gran * gran;
        a = next > a ? next : a + gran;
    }
    return nullptr;
}

}  // extern "C"
