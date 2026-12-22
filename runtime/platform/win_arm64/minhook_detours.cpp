// MinHook's API (include/MinHook.h) on Microsoft Detours, for Windows on ARM64, where MinHook does
// not run. The x64 build keeps MinHook.
//
// MinHook's model is create (trampoline ready, target untouched), then enable/disable as often as
// needed. Detours patches and builds the trampoline in one commit. To keep MinHook's semantics,
// MH_CreateHook commits a Detours hook whose detour is a per-hook gate: two instructions that jump
// through a pointer cell. The cell holds the trampoline while the hook is disabled (so the target
// behaves as before) and the detour while it is enabled; enable and disable are one atomic pointer
// store, so no thread has to be suspended for them. The trampoline (*ppOriginal) is valid from
// MH_CreateHook on, as in MinHook. MH_RemoveHook (and MH_Uninitialize) detaches the hook; the gate
// then points at the restored target, and gates are never freed, so a thread still inside one
// cannot land on freed memory.
//
// Detours suspends the other threads while it commits (DetourUpdateThread), as MinHook freezes
// them. Gates: ARM64 `ldr x16, cell; br x16` (cell within the 1 MB literal range: the cells page
// follows the code page); x64 (only to test this file on an x64 host) `nop; jmp [rip+cell]`.
// Neither looks like an import jump to Detours, which would otherwise follow it to the cell's value.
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
constexpr size_t kGateSize = 16;                 // bytes of code per gate
constexpr size_t kGatesPerBlock = kPage / kGateSize;

struct Block {                                    // one RX code page, then one RW page of cells
    uint8_t* code;
    void* volatile* cells;
    size_t used;
};

struct Hook {
    void* target = nullptr;
    void* detour = nullptr;
    void* real = nullptr;                         // Detours' pointer: the trampoline once attached
    void* volatile* cell = nullptr;
    void* gate = nullptr;
    bool enabled = false;
    bool queued = false, queue_enable = false;
};

std::mutex g_mu;
bool g_init = false;
std::vector<Block> g_blocks;
std::unordered_map<void*, Hook> g_hooks;

bool write_gate(uint8_t* code, void* volatile* cell) {
#if defined(_M_ARM64)
    int64_t delta = (int64_t)((uint8_t*)cell - code);
    if (delta % 4 || delta >= (1 << 20) || delta < -(1 << 20)) return false;
    uint32_t ldr = 0x58000010u | ((uint32_t)((delta >> 2) & 0x7FFFF) << 5);   // ldr x16, cell
    uint32_t br = 0xD61F0200u;                                                   // br x16
    memcpy(code, &ldr, 4);
    memcpy(code + 4, &br, 4);
    return true;
#elif defined(_M_X64)
    int64_t delta = (int64_t)((uint8_t*)cell - (code + 7));
    if (delta > INT32_MAX || delta < INT32_MIN) return false;
    int32_t d32 = (int32_t)delta;
    code[0] = 0x90;                                   // nop: Detours must not follow the gate as a jump
    code[1] = 0xFF; code[2] = 0x25;                                              // jmp [rip+d32]
    memcpy(code + 3, &d32, 4);
    return true;
#else
#error minhook_detours.cpp: ARM64 (or x64 for its test) only
#endif
}

// A new gate whose cell holds `to`, or nullptr. A block's code page is written whole while it is new
// (every gate's code depends only on its place), made executable once and never written again:
// threads run through the older gates of a page at any time, also while a hook is being made, so
// that page must never lose its execute right. Only the cells (the RW page) change afterwards.
void* new_gate(void* to, void* volatile** cell_out) {
    if (g_blocks.empty() || g_blocks.back().used == kGatesPerBlock) {
        uint8_t* mem = (uint8_t*)VirtualAlloc(nullptr, 2 * kPage, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
        if (!mem) return nullptr;
        void* volatile* cells = (void* volatile*)(mem + kPage);
        bool ok = true;
        for (size_t i = 0; i < kGatesPerBlock && ok; i++) ok = write_gate(mem + i * kGateSize, cells + i);
        DWORD old = 0;
        if (!ok || !VirtualProtect(mem, kPage, PAGE_EXECUTE_READ, &old)) {
            VirtualFree(mem, 0, MEM_RELEASE);      // never executable, no gate of it handed out
            return nullptr;
        }
        FlushInstructionCache(GetCurrentProcess(), mem, kPage);
        g_blocks.push_back({mem, cells, 0});
    }
    Block& b = g_blocks.back();
    size_t i = b.used++;
    void* volatile* cell = b.cells + i;
    InterlockedExchangePointer((PVOID volatile*)cell, to);   // set before the gate is reachable
    *cell_out = cell;
    return b.code + i * kGateSize;
}

void set_cell(void* volatile* cell, void* to) {
    InterlockedExchangePointer((PVOID volatile*)cell, to);
}

bool executable(void* p) {
    MEMORY_BASIC_INFORMATION mbi{};
    if (!VirtualQuery(p, &mbi, sizeof mbi) || mbi.State != MEM_COMMIT) return false;
    return (mbi.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY)) != 0;
}

// Every other thread of the process, opened for Detours to suspend and fix up during a commit.
// At most kMaxThreads: a process with more fails the hook (too_many) instead of stopping them all,
// since every hook stops every thread and its cost grows with their number.
constexpr size_t kMaxThreads = 4096;
std::vector<HANDLE> other_threads(bool* too_many) {
    std::vector<HANDLE> out;
    *too_many = false;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return out;
    THREADENTRY32 te{sizeof te};
    DWORD pid = GetCurrentProcessId(), me = GetCurrentThreadId();
    for (BOOL ok = Thread32First(snap, &te); ok; ok = Thread32Next(snap, &te)) {
        if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
        if (out.size() == kMaxThreads) { *too_many = true; break; }
        HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_SET_CONTEXT, FALSE, te.th32ThreadID);
        if (h) out.push_back(h);
    }
    CloseHandle(snap);
    if (*too_many) {
        for (HANDLE h : out) CloseHandle(h);
        out.clear();
    }
    return out;
}

MH_STATUS from_detours(LONG err) {
    switch (err) {
    case NO_ERROR: return MH_OK;
    case ERROR_NOT_ENOUGH_MEMORY: return MH_ERROR_MEMORY_ALLOC;
    case ERROR_INVALID_BLOCK: return MH_ERROR_UNSUPPORTED_FUNCTION;   // too small to patch
    case ERROR_INVALID_HANDLE: return MH_ERROR_NOT_EXECUTABLE;
    default: return MH_UNKNOWN;
    }
}

// One Detours transaction attaching (or detaching) `h`, the other threads updated.
// Detours allocates and frees (new/delete: with /MT the process heap) while other threads are
// suspended: DetourUpdateThread allocates after the threads before it are stopped, and the commit
// frees its records before it resumes them. A thread stopped while it held the process heap's lock
// would then hang us, and with us the process. So the heap's lock is taken first and held for the
// whole transaction: no stopped thread can hold it, and ours may take it again (it is recursive).
// Phoenix's own allocator may use other heaps; Detours only uses this one.
//
// A thread that ends between other_threads() and DetourUpdateThread would make Detours' own
// SuspendThread fail, which it keeps as the transaction's error: the commit would then give up and
// the hook fail at random (threads start and end all the time while Phoenix starts). So each thread
// is suspended here first and only the ones that could be stopped go to Detours (as MinHook leaves
// out a thread it can't stop): a stopped thread can't end, so Detours' second SuspendThread on it
// can't fail. They are resumed after Detours resumed its count. If a commit fails anyway, it has
// undone everything and is tried again with a new list of threads, up to kTries times. An attach or
// detach that Detours refuses (e.g. a function too small to patch) is not tried again.
MH_STATUS transact(Hook& h, bool attach) {
    constexpr int kTries = 3;
    LONG err = NO_ERROR;
    for (int attempt = 0; attempt < kTries; attempt++) {
        bool too_many = false;
        std::vector<HANDLE> threads = other_threads(&too_many);
        if (too_many) return MH_ERROR_MEMORY_ALLOC;   // nothing stopped or changed; the caller logs it
        std::vector<HANDLE> held;
        held.reserve(threads.size());
        HANDLE heap = GetProcessHeap();
        bool locked = HeapLock(heap) != FALSE;
        for (HANDLE t : threads)
            if (SuspendThread(t) != (DWORD)-1) held.push_back(t);   // reserved: no allocation here
        bool committed = false;
        err = DetourTransactionBegin();
        if (err == NO_ERROR) {
            err = attach ? DetourAttach(&h.real, h.gate) : DetourDetach(&h.real, h.gate);
            if (err == NO_ERROR) {
                for (HANDLE t : held) DetourUpdateThread(t);
                err = DetourTransactionCommit();
                committed = true;
            } else {
                DetourTransactionAbort();
            }
        }
        for (HANDLE t : held) ResumeThread(t);
        if (locked) HeapUnlock(heap);
        for (HANDLE t : threads) CloseHandle(t);
        if (err == NO_ERROR || !committed) break;   // done, or refused before any thread was stopped
    }
    return from_detours(err);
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
    MH_STATUS st = transact(h, false);            // h.real is the target again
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
    h.real = pTarget;
    h.gate = new_gate(pTarget, &h.cell);          // until the attach: the target itself
    if (!h.gate) return MH_ERROR_MEMORY_ALLOC;
    MH_STATUS st = transact(h, true);
    if (st != MH_OK) return st;                   // the gate stays unused
    set_cell(h.cell, h.real);                     // disabled: through to the trampoline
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
