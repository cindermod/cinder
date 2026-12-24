// MinHook's API (include/MinHook.h) for Windows on ARM64, where MinHook does not run. The x64 build
// keeps MinHook; this file also builds for x64, only to test it on an x64 host (x64-detours).
//
// MinHook's model is create (trampoline ready, target unchanged), then enable/disable as often as
// needed. Each hook has a gate: two instructions that jump through a pointer cell. The target's
// first instruction (ARM64; the first 5 bytes on x64) becomes a branch to the gate when the hook is
// first enabled, as MinHook writes on enable too. The cell holds the trampoline while the hook is
// disabled (the target behaves as before) and the detour while it is enabled; after that first
// write, enable and disable are one atomic pointer store, so no thread is stopped for them.
// Writing the branch stops every other thread (patch(), below). MH_ApplyQueued and
// MH_EnableHook(MH_ALL_HOOKS) write all the branches they need under ONE stop (at most kMaxBatch
// per stop), so a batch of hooks (core/hook_batch.h) lists and stops the threads once, not once per
// hook. MH_RemoveHook (and MH_Uninitialize) writes the original bytes back;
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
//
// The far patch (ARM64 only): an image bigger than 128 MB leaves no free memory within a branch's
// reach of a function deep inside it (Phoenix's Discord.exe for ARM64 is 491 MB, every hooked
// function more than 128 MB from both of its ends: no 64 KB block in reach, MH_ERROR_MEMORY_ALLOC
// for every hook). Then the target's first three instructions become adrp x16 / ldr x16 / br x16,
// a jump through the hook's cell straight away (adrp reaches +-4 GB), as Detours patches ARM64. That
// replaces three instructions instead of one, so far_ok() first makes sure it can: the function's
// own code (from its .pdata entry, or up to the next function for a leaf without one) has no
// direct branch into the second or third, neither of those two is a call (its return would land
// there) or the function's end, and patch() never writes while a stopped thread is inside them.
#include "MinHook.h"

#include <windows.h>
#include <tlhelp32.h>

#include <cstdint>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <vector>

#include "detours.h"

// A name that hides another (a parameter, a member, an outer local or global) is an error in this
// file, at every warning level: patch() once lost its hook count to a local thread count that way.
#pragma warning(1 : 4456 4457 4458 4459)
#pragma warning(error : 4456 4457 4458 4459)

void vp_log(const char* fmt, ...);                // core/vpcore.cpp (the test has its own)

namespace {

constexpr size_t kPage = 0x1000;
constexpr size_t kBlockSize = 0x10000;                       // one allocation granule
constexpr size_t kHookPages = kBlockSize / kPage - 1;         // page 0: the cells
constexpr size_t kMaxThreads = 4096;                          // more: the hook fails, nothing stopped
constexpr ULONGLONG kBudgetMs = 2000;                         // list and stop, per stop (see patch())
constexpr int kMaxBatch = 128;                                // targets written under one stop
#if defined(_M_ARM64)
constexpr size_t kNear = 4;                                   // one instruction: b gate
constexpr size_t kFar = 12;                                   // adrp x16, cell; ldr x16, [x16, cell]; br x16
constexpr size_t kPatch = kFar;                               // the most bytes a patch replaces
constexpr int64_t kReach = (128ll << 20) - (int64_t)kBlockSize;
constexpr int64_t kFarReach = (4ll << 30) - 2 * (int64_t)kBlockSize;   // adrp: +-4 GB, page-rounded
constexpr size_t kLeafScan = 0x4000;                          // a leaf's code, at most (far_ok())
#elif defined(_M_X64)
constexpr size_t kNear = 5;                                   // jmp rel32 gate
constexpr size_t kPatch = kNear;                              // (no far patch on x64)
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
    size_t len = kNear;                           // the patch's bytes: kNear, or kFar (ARM64's far patch)
    uint8_t saved[kPatch] = {};                   // the target's bytes the patch replaced (len of them)
    uint8_t branch[kPatch] = {};                  // the patch: a branch to the gate, or the far jump
    bool patched = false;                         // the branch is in the target (first enable)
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
unsigned long long g_stops = 0;                   // patch() calls: writes under one stop (the test)
ULONGLONG g_total_ms = 5000;                      // all stops together, for the whole run (the test may change it)
ULONGLONG g_spent_ms = 0;                         // time in patch() so far, of g_total_ms
bool g_told_spent = false;

// One target and the bytes to write over it, for patch().
struct Write {
    uint8_t* target;
    const uint8_t* bytes;
    size_t len;                                   // kNear, or kFar (ARM64)
};

bool executable(void* p) {
    MEMORY_BASIC_INFORMATION mbi{};
    if (!VirtualQuery(p, &mbi, sizeof mbi) || mbi.State != MEM_COMMIT) return false;
    return (mbi.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY)) != 0;
}

bool in_reach(const void* a, const void* b, int64_t reach) {
    int64_t d = (int64_t)((const uint8_t*)a - (const uint8_t*)b);
    return d < reach && d > -reach;
}

// A new 64 KB block within `reach` of `to`, or nullptr. Free regions are searched as MinHook's
// buffer.c does: from `to` downward, then upward, in allocation-granularity steps.
uint8_t* alloc_block_near(const void* to, int64_t reach) {
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    const uintptr_t gran = si.dwAllocationGranularity, o = (uintptr_t)to;
    const uintptr_t lo = o > (uintptr_t)reach + (uintptr_t)si.lpMinimumApplicationAddress ? o - (uintptr_t)reach : (uintptr_t)si.lpMinimumApplicationAddress;
    const uintptr_t hi = o < (uintptr_t)si.lpMaximumApplicationAddress - (uintptr_t)reach ? o + (uintptr_t)reach : (uintptr_t)si.lpMaximumApplicationAddress;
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

// A fresh hook page within `reach` of `target` and its cell, or false.
bool take_page(const void* target, int64_t reach, uint8_t** page, void* volatile** cell) {
    Block* b = nullptr;
    for (Block& x : g_blocks)
        if (x.used < kHookPages && in_reach(x.base, target, reach) && in_reach(x.base + kBlockSize, target, reach)) { b = &x; break; }
    if (!b) {
        uint8_t* mem = alloc_block_near(target, reach);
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

// The trampoline at `code`: the instructions the patch replaces (its first `len` bytes, relocated by
// Detours), then a jump back to the first one after them. Bytes written, or 0 if the target can't be
// patched.
size_t write_trampoline(uint8_t* code, uint8_t* target, size_t len) {
    uint8_t* dst = code;
    uint8_t* src = target;
    while ((size_t)(src - target) < len) {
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

// The patch: a branch from the target to its gate (kNear bytes).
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

#if defined(_M_ARM64)
// The far patch (kFar bytes): a jump through the hook's cell, which must lie within kFarReach of the
// target (adrp: +-1M pages). x16 is IP0, which a call may always lose (veneers use it); the gate
// uses it too.
void patch_far(uint8_t* out, const uint8_t* target, void* volatile* cell) {
    int64_t pages = (int64_t)((uintptr_t)cell >> 12) - (int64_t)((uintptr_t)target >> 12);
    uint32_t adrp = 0x90000010u | ((uint32_t)(pages & 3) << 29) | ((uint32_t)((pages >> 2) & 0x7FFFF) << 5);   // adrp x16, cell
    uint32_t ldr = 0xF9400210u | ((uint32_t)(((uintptr_t)cell & 0xFFF) >> 3) << 10);   // ldr x16, [x16, #cell & 0xfff]
    uint32_t br = 0xD61F0200u;                                                        // br x16
    memcpy(out, &adrp, 4);
    memcpy(out + 4, &ldr, 4);
    memcpy(out + 8, &br, 4);
}

// Where a direct branch, call or adr at `pc` leads, or nullptr (any other instruction).
const uint8_t* branch_dest(const uint8_t* pc, uint32_t w) {
    auto sx = [](uint32_t v, int bits) { const int64_t m = (int64_t)1 << (bits - 1); return (int64_t)(v ^ (uint32_t)m) - m; };
    if ((w & 0x7C000000u) == 0x14000000u) return pc + 4 * sx(w & 0x03FFFFFFu, 26);           // b, bl
    if ((w & 0xFF000010u) == 0x54000000u) return pc + 4 * sx((w >> 5) & 0x7FFFFu, 19);       // b.cond
    if ((w & 0x7E000000u) == 0x34000000u) return pc + 4 * sx((w >> 5) & 0x7FFFFu, 19);       // cbz, cbnz
    if ((w & 0x7E000000u) == 0x36000000u) return pc + 4 * sx((w >> 5) & 0x3FFFu, 14);        // tbz, tbnz
    if ((w & 0x9F000000u) == 0x10000000u)                                                     // adr
        return pc + sx(((w >> 3) & 0x1FFFFCu) | ((w >> 29) & 3u), 21);
    return nullptr;
}

// Whether `w` ends the code that runs on after it (ret, br, b, brk, udf), or is a call (bl, blr),
// whose return would come back to the instruction after it.
bool ends_or_calls(uint32_t w) {
    if ((w & 0xFFFFFC1Fu) == 0xD65F0000u) return true;    // ret
    if ((w & 0xFFFFFC1Fu) == 0xD61F0000u) return true;    // br
    if ((w & 0xFFFFFC1Fu) == 0xD63F0000u) return true;    // blr
    if ((w & 0x7C000000u) == 0x14000000u) return true;    // b, bl
    if ((w & 0xFFE0001Fu) == 0xD4200000u) return true;    // brk
    if ((w & 0xFFFF0000u) == 0x00000000u) return true;    // udf
    return false;
}

// The code of the function `target` starts, as [*lo, *hi): from its .pdata entry when one starts
// there; a leaf (no entry of its own) runs at most to the next function's entry, kLeafScan bytes
// and the end of its memory region. false: a target inside another function's entry, or an entry
// that can't be read (the far patch then isn't used).
bool function_code(const uint8_t* target, const uint8_t** lo, const uint8_t** hi) {
    MEMORY_BASIC_INFORMATION mbi{};
    if (!VirtualQuery(target, &mbi, sizeof mbi) || mbi.State != MEM_COMMIT) return false;
    const uint8_t* region_end = (const uint8_t*)mbi.BaseAddress + mbi.RegionSize;
    const uint8_t* end = region_end - target > (ptrdiff_t)kLeafScan ? target + kLeafScan : region_end;
    HMODULE mod = nullptr;
    if (GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                           (LPCWSTR)target, &mod) && mod) {
        const uint8_t* base = (const uint8_t*)mod;
        auto* nt = (const IMAGE_NT_HEADERS*)(base + ((const IMAGE_DOS_HEADER*)base)->e_lfanew);
        const uint64_t size = nt->OptionalHeader.SizeOfImage;
        const IMAGE_DATA_DIRECTORY& ex = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION];
        const uint64_t rva = (uint64_t)(target - base);
        if (ex.VirtualAddress && ex.Size >= 8 && (uint64_t)ex.VirtualAddress + ex.Size <= size) {
            const DWORD* e = (const DWORD*)(base + ex.VirtualAddress);   // {BeginAddress, UnwindData}, sorted
            const size_t n = ex.Size / 8;
            size_t a = 0, b = n;
            while (a < b) { size_t m = (a + b) / 2; if (e[2 * m] <= rva) a = m + 1; else b = m; }   // a: first entry past rva
            if (a > 0) {
                const DWORD begin = e[2 * (a - 1)], unwind = e[2 * (a - 1) + 1];
                uint64_t len = 0;
                if (unwind & 3) len = (uint64_t)((unwind >> 2) & 0x7FF) * 4;   // packed
                else if ((uint64_t)unwind + 4 <= size) len = (uint64_t)(*(const DWORD*)(base + unwind) & 0x3FFFF) * 4;
                else return false;
                if (begin == rva) { *lo = target; *hi = target + len; return len > 0; }
                if (rva < (uint64_t)begin + len) return false;             // inside another function
            }
            if (a < n && base + e[2 * a] < end) end = base + e[2 * a];      // a leaf ends where the next one starts
        }
    }
    *lo = target;
    *hi = end;
    return true;
}

// Whether the far patch may go over `target` (see the top of this file).
bool far_ok(const uint8_t* target) {
    const uint8_t *lo = nullptr, *hi = nullptr;
    if (!function_code(target, &lo, &hi) || hi - lo < (ptrdiff_t)kFar) return false;
    uint32_t w0, w1;
    memcpy(&w0, target, 4);
    memcpy(&w1, target + 4, 4);
    if (ends_or_calls(w0) || ends_or_calls(w1)) return false;
    for (const uint8_t* pc = lo; pc + 4 <= hi; pc += 4) {
        uint32_t w;
        memcpy(&w, pc, 4);
        const uint8_t* d = branch_dest(pc, w);
        if (d && d > target && d < target + kFar) return false;   // a way into the second or third
    }
    return true;
}
#endif

// Why open_threads() or the stopping failed; patch() logs it once the threads run again.
enum class ListError { none, too_many, no_list, not_opened, over_budget, no_context, not_stopped, spent };
const char* list_error_text(ListError e) {
    switch (e) {
    case ListError::too_many: return "more threads than the list holds";
    case ListError::no_list: return "the thread list could not be made";
    case ListError::not_opened: return "a live thread could not be opened";
    case ListError::over_budget: return "the time budget ran out";
    case ListError::no_context: return "a stopped thread's context could not be read, and it is not ending";
    case ListError::not_stopped: return "a live thread could not be stopped";
    case ListError::spent: return "the time for all stops of this run is used up";
    default: return "none";
    }
}

// Opens every other thread of the process into g_threads; their number, or -1 with *err set when
// the list isn't complete (the hook then fails: nothing is stopped, nothing changed). Complete
// means: the snapshot was made and read, every live thread of ours in it was opened (a thread that
// ended since the snapshot is left out, as OpenThread can't find its id), at most kMaxThreads.
int open_threads(ULONGLONG start, ULONGLONG budget, ListError* err) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) { *err = ListError::no_list; return -1; }
    int n = 0;
    ListError e = ListError::none;
    THREADENTRY32 te{sizeof te};
    DWORD pid = GetCurrentProcessId(), me = GetCurrentThreadId();
    BOOL ok = Thread32First(snap, &te);
    if (!ok) e = ListError::no_list;                          // there is always one thread: ours
    for (; ok; ok = Thread32Next(snap, &te)) {
        if (GetTickCount64() - start > budget) { e = ListError::over_budget; break; }
        if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
        if (n == (int)kMaxThreads) { e = ListError::too_many; break; }
        HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | SYNCHRONIZE, FALSE, te.th32ThreadID);
        if (h) { g_threads[n++] = h; continue; }
        if (GetLastError() == ERROR_INVALID_PARAMETER) continue;   // no such thread now: it has ended
        e = ListError::not_opened;
        break;
    }
    if (e == ListError::none && !ok && GetLastError() != ERROR_NO_MORE_FILES) e = ListError::no_list;   // read to the end?
    CloseHandle(snap);
    if (e != ListError::none) {
        for (int i = 0; i < n; i++) CloseHandle(g_threads[i]);
        *err = e;
        return -1;
    }
    return n;
}

// Writes each of count writes (its len bytes over its target, count <= kMaxBatch), the other threads stopped
// once for all of them: all are written, or none. Three phases:
//
// A. Everything that may allocate, take a lock or wait runs while every thread runs: the thread
//    list (fixed array, at most kMaxThreads), and making the targets' pages writable while they stay
//    executable (their other code keeps running). Writing a target's own bytes back to it makes the
//    private copy of an image page now, not in phase B. The list must be complete, or the hook
//    fails with nothing stopped: no snapshot, a snapshot that can't be read to its end, a live
//    thread that can't be opened, or more than kMaxThreads (open_threads()).
// B. The threads are stopped, and nothing in this phase allocates, loads a module, takes a lock or
//    waits on one: SuspendThread, GetThreadContext, a zero-timeout wait on a thread whose context
//    can't be read, the store, FlushInstructionCache and ResumeThread are system calls only, and
//    the arrays are fixed. A stopped thread may hold the heap's or the loader's lock (a thread that
//    is starting or ending holds the loader lock); as we take neither, we can't wait for it. Every
//    thread stopped is resumed: there is no way out of the phase before the resume loop.
//    SuspendThread returns before the thread has really stopped (the request is queued); only
//    GetThreadContext waits until it has. So the context of every stopped thread is read (into one
//    CONTEXT on the stack) before anything is written, on ARM64 too, where it isn't needed for
//    anything else: a thread still running on another core while its instruction changes under it
//    is exactly what stopping them is for (on ARM64 a concurrently changed instruction may run as
//    neither the old nor the new one, unless both are branches or NOPs, which a function's first
//    instruction isn't). When a context can't be read, the thread must have ended (its handle is
//    signalled); otherwise it isn't proven stopped, so nothing is written, all are resumed and the
//    round counts as failed.
//    On ARM64 a near patch is one aligned instruction (MH_CreateHook refuses a target that isn't
//    4-byte aligned), so no stopped thread can be halfway through it: nothing is moved. A far patch
//    is three: a stopped thread at the second or third (PC inside the 12 bytes, past the first)
//    makes the round end without writing, as one inside a target's 5 bytes does on x64 (test host
//    only); it is tried again, at most kRounds times. The three are written one by one, after every
//    stopped thread is known to be outside them.
// C. The pages' protection is set back and checked, the handles closed.
//
// Time: kBudgetMs counts from the start of the stop, for making the list and for stopping the
// threads; it is looked at before each thread is opened, stopped or read. Past it, every thread
// already stopped is resumed and the hook fails with nothing written. A single system call that
// waits (the snapshot itself, one GetThreadContext) can't be cut short from here.
//
// Not closed: a thread created after phase A's snapshot isn't stopped, and may run the target's
// first instruction on another core in the moment the store lands. The window is milliseconds,
// not less: between the snapshot and the store come all of the system's threads in the snapshot,
// opening each of ours, stopping each and waiting for each one's context. The hooks go in from
// Cinder's own thread while Phoenix starts up beside it, when many threads are made, so a new
// thread in the window is likely; what keeps the risk small is that it would also have to reach
// exactly this function's first instruction at the moment of the store. What would happen: the
// old instruction (that one call isn't hooked), the new branch (it is), or, as the architecture
// allows, something else for that one instruction, which could crash Discord.
// Today every hook on Windows ARM64 is made once at start (gateway_arm64_install and
// http_arm64_install, before the plugins start). Once plugins' native code runs here, hooks are
// made whenever a plugin is turned on, some on functions that run all the time, and the gap then
// counts at any moment on hot code. Closing it is a condition for that port: in phase B, walk the
// process's threads with NtGetNextThread (no buffer of ours), stop each one not yet held, and
// repeat until a walk finds no new one, then write.
//
// The page being writable and executable for a moment: the other code in it keeps running, as
// execute is never taken away. An image page is shared copy-on-write, so the first write gives
// this process its own copy (phase A does that write); other processes keep the file's page.
// Control Flow Guard checks indirect call targets against its bitmap, not page protection, and
// VirtualProtect on image code doesn't change the bitmap, so the functions in the page stay valid
// targets. Where the process forbids writable code (Arbitrary Code Guard), VirtualProtect fails
// and the hook fails with MH_ERROR_MEMORY_PROTECT, with nothing changed.
//
// *written tells whether the bytes are in (all of them): then the result is MH_OK, also when a
// page's protection couldn't be set back (only logged: the write is done). Without, why not.
//
// All stops of a run together get g_total_ms, 5 s (each at most kBudgetMs of what is left): once that is
// used up, nothing more is written, and a hook that isn't in by then stays off (logged once; the
// batch logs which). Today every hook is made at start (see above); hooks made later, once plugins'
// native code runs here, need their own budget.
MH_STATUS patch(const Write* w, int count, bool* written) {
    constexpr int kRounds = 3;
    *written = false;
    if (count <= 0 || count > kMaxBatch) return MH_UNKNOWN;
    if (g_spent_ms >= g_total_ms) {               // what isn't in by now stays off
        if (!g_told_spent) vp_log("hook layer: %s (%llu ms): no more hooks are written", list_error_text(ListError::spent),
                                  (unsigned long long)g_total_ms);
        g_told_spent = true;
        return MH_UNKNOWN;
    }
    g_stops++;                                    // one write, however many rounds it takes
    const ULONGLONG start = GetTickCount64();
    const ULONGLONG budget = g_total_ms - g_spent_ms < kBudgetMs ? g_total_ms - g_spent_ms : kBudgetMs;
    // every page a target touches, once (x64: 5 bytes may cross into the next page)
    uint8_t* pages[2 * kMaxBatch];
    DWORD old[2 * kMaxBatch] = {};
    int np = 0;
    auto add_page = [&](uint8_t* pg) {
        for (int k = 0; k < np; k++) if (pages[k] == pg) return;
        pages[np++] = pg;
    };
    for (int j = 0; j < count; j++) {
        uint8_t* first = (uint8_t*)((uintptr_t)w[j].target & ~(uintptr_t)(kPage - 1));
        add_page(first);
        if ((size_t)(w[j].target + w[j].len - first) > kPage) add_page(first + kPage);
    }
    for (int k = 0; k < np; k++)
        if (!VirtualProtect(pages[k], kPage, PAGE_EXECUTE_READWRITE, &old[k])) {
            for (int b = k - 1; b >= 0; b--) { DWORD was; VirtualProtect(pages[b], kPage, old[b], &was); }
            return MH_ERROR_MEMORY_PROTECT;
        }
    for (int j = 0; j < count; j++)
        for (size_t i = 0; i < w[j].len; i++) ((volatile uint8_t*)w[j].target)[i] = w[j].target[i];   // private copy now
    MH_STATUS st = MH_UNKNOWN;
    ListError why = ListError::none;
    bool inside = false;
    for (int round = 0; round < kRounds && !*written; round++) {
        why = ListError::none;
        inside = false;
        int threads = open_threads(start, budget, &why);                                        // phase A
        if (threads < 0) { st = why == ListError::too_many ? MH_ERROR_MEMORY_ALLOC : MH_UNKNOWN; break; }
        int held = 0;                                                              // phase B
        for (int i = 0; i < threads && why == ListError::none; i++) {
            if (GetTickCount64() - start > budget) { why = ListError::over_budget; break; }
            if (SuspendThread(g_threads[i]) != (DWORD)-1) { g_held[held++] = g_threads[i]; continue; }
            if (WaitForSingleObject(g_threads[i], 0) == WAIT_OBJECT_0) continue;     // it has ended: runs no code
            why = ListError::not_stopped;                                          // alive and not stopped: no write
        }
        alignas(16) CONTEXT ctx;
        for (int i = 0; i < held && why == ListError::none; i++) {
            if (GetTickCount64() - start > budget) { why = ListError::over_budget; break; }
            memset(&ctx, 0, sizeof ctx);
            ctx.ContextFlags = CONTEXT_CONTROL;
            if (!GetThreadContext(g_held[i], &ctx)) {
                if (WaitForSingleObject(g_held[i], 0) == WAIT_OBJECT_0) continue;   // ended: runs no code
                why = ListError::no_context;
                break;
            }
#if defined(_M_X64)
            const DWORD64 pc = ctx.Rip;
#else
            const DWORD64 pc = ctx.Pc;
#endif
            for (int j = 0; j < count; j++)
                if (pc > (DWORD64)w[j].target && pc < (DWORD64)w[j].target + w[j].len) inside = true;
        }
        if (why == ListError::none && !inside) {
            for (int j = 0; j < count; j++) {
#if defined(_M_ARM64)
                for (size_t k = 0; k < w[j].len; k += 4) {    // near: one aligned store; far: three
                    uint32_t insn;
                    memcpy(&insn, w[j].bytes + k, 4);
                    InterlockedExchange((volatile LONG*)(w[j].target + k), (LONG)insn);
                }
#else
                memcpy(w[j].target, w[j].bytes, w[j].len);
#endif
                FlushInstructionCache(GetCurrentProcess(), w[j].target, w[j].len);
            }
            *written = true;
            st = MH_OK;
        }
        for (int i = 0; i < held; i++) ResumeThread(g_held[i]);
        for (int i = 0; i < threads; i++) CloseHandle(g_threads[i]);                      // phase C
        if (why == ListError::over_budget) break;
        if (!*written) Sleep(1);                                                   // let it leave, or end
    }
    for (int k = np - 1; k >= 0; k--) {
        DWORD was = 0;
        if (!VirtualProtect(pages[k], kPage, old[k], &was)) {
            vp_log("hook layer: the protection of the page at %p could not be set back (error %lu): it stays "
                   "writable and executable", (void*)pages[k], GetLastError());
            // (the bytes are in, the hook works: its answer stays MH_OK, so a unit's partner isn't left on alone)
        }
    }
    g_spent_ms += GetTickCount64() - start;
    if (!*written)
        vp_log("hook layer: %p%s not patched: %s", (void*)w[0].target, count > 1 ? " and the others of its stop" : "",
               why != ListError::none ? list_error_text(why) : inside ? "a thread stayed inside the bytes to patch"
                                                                      : "failed");
    return st;
}

MH_STATUS patch_one(uint8_t* target, const uint8_t* bytes, size_t len, bool* written) {
    const Write w{target, bytes, len};
    return patch(&w, 1, written);
}

// Writes the branch of every hook in hs that isn't patched yet, kMaxBatch under one stop. MH_OK when
// all are in; else the status of the first stop that failed (the hooks it held stay unpatched, those
// of earlier stops are in).
MH_STATUS patch_hooks(Hook** hs, size_t n) {
    std::vector<Write> w;
    std::vector<Hook*> of;
    for (size_t i = 0; i < n; i++)
        if (!hs[i]->patched) { w.push_back({(uint8_t*)hs[i]->target, hs[i]->branch, hs[i]->len}); of.push_back(hs[i]); }
    for (size_t at = 0; at < w.size(); at += kMaxBatch) {
        const int k = (int)(w.size() - at < (size_t)kMaxBatch ? w.size() - at : (size_t)kMaxBatch);
        bool written = false;
        MH_STATUS st = patch(w.data() + at, k, &written);
        if (!written) return st;
        for (int j = 0; j < k; j++) of[at + j]->patched = true;
    }
    return MH_OK;
}

void set_cell(void* volatile* cell, void* to) {
    InterlockedExchangePointer((PVOID volatile*)cell, to);
}

// The hook's page (gate + trampoline) and cell, ready but not patched in; false if not possible.
// Near (a branch to the gate) when a block is in a branch's reach; else, on ARM64, the far patch.
MH_STATUS prepare(Hook& h) {
    uint8_t* page = nullptr;
    void* volatile* cell = nullptr;
    size_t len = kNear;
    if (!take_page(h.target, kReach, &page, &cell)) {
#if defined(_M_ARM64)
        if (!far_ok((const uint8_t*)h.target)) return MH_ERROR_UNSUPPORTED_FUNCTION;   // nothing taken
        if (!take_page(h.target, kFarReach, &page, &cell)) return MH_ERROR_MEMORY_ALLOC;
        len = kFar;
#else
        return MH_ERROR_MEMORY_ALLOC;
#endif
    }
    size_t g = write_gate(page, cell);
    uint8_t* tramp = page + ((g + 15) & ~(size_t)15);
    if (!write_trampoline(tramp, (uint8_t*)h.target, len)) return MH_ERROR_UNSUPPORTED_FUNCTION;   // the page stays unused
    DWORD old = 0;
    if (!VirtualProtect(page, kPage, PAGE_EXECUTE_READ, &old)) return MH_ERROR_MEMORY_PROTECT;
    FlushInstructionCache(GetCurrentProcess(), page, kPage);
    set_cell(cell, tramp);                        // disabled: straight to the original
    h.gate = page;
    h.cell = cell;
    h.real = tramp;
    h.len = len;
    memcpy(h.saved, h.target, len);
#if defined(_M_ARM64)
    if (len == kFar) { patch_far(h.branch, (uint8_t*)h.target, cell); return MH_OK; }
#endif
    patch_bytes(h.branch, (uint8_t*)h.target, (uint8_t*)h.gate);
    return MH_OK;
}

MH_STATUS set_enabled(void* target, bool on) {
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (target == MH_ALL_HOOKS) {
        MH_STATUS st = MH_OK;
        if (on) {   // every branch still to write, under as few stops as possible
            std::vector<Hook*> todo;
            for (auto& [_, h] : g_hooks) if (!h.enabled && !h.patched) todo.push_back(&h);
            st = patch_hooks(todo.data(), todo.size());
        }
        for (auto& [_, h] : g_hooks) {
            if (h.enabled != on && (!on || h.patched)) {
                set_cell(h.cell, on ? h.detour : h.real);
                h.enabled = on;
                h.queued = false;                 // as MinHook: a hook switched now isn't queued any more
            }
        }
        return st;
    }
    auto it = g_hooks.find(target);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    Hook& h = it->second;
    if (h.enabled == on) return on ? MH_ERROR_ENABLED : MH_ERROR_DISABLED;
    MH_STATUS st = MH_OK;
    if (on && !h.patched) {
        bool written = false;
        st = patch_one((uint8_t*)h.target, h.branch, h.len, &written);
        if (!written) return st;                  // the target unchanged, the hook stays disabled
        h.patched = true;
    }
    set_cell(h.cell, on ? h.detour : h.real);
    h.enabled = on;
    h.queued = false;                             // as MinHook: a hook switched on its own isn't queued any more
    return st;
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
    h.enabled = false;                            // so it is, also if the bytes can't go back now
    if (!h.patched) {                             // never enabled: the target is as it was
        set_cell(h.cell, h.target);               // as below: the gate (never freed) reaches the target
        g_hooks.erase(it);
        return MH_OK;
    }
    bool written = false;
    MH_STATUS st = patch_one((uint8_t*)h.target, h.saved, h.len, &written);   // the original bytes back
    if (!written) return st;
    set_cell(h.cell, h.target);                   // the gate (never freed) now reaches the target
    g_hooks.erase(it);
    return st;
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
#if defined(_M_ARM64)
    if ((uintptr_t)pTarget & 3) return MH_ERROR_UNSUPPORTED_FUNCTION;   // not an instruction: refused before anything is stopped
#endif
    Hook h;
    h.target = pTarget;
    h.detour = pDetour;
    MH_STATUS st = prepare(h);                    // gate and trampoline, the cell at the trampoline
    if (st != MH_OK) return st;
    if (ppOriginal) *ppOriginal = h.real;
    g_hooks.emplace(pTarget, h);                  // made, the target unchanged until the first enable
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
    // The branches the queue needs, under one stop (kMaxBatch a stop). When a stop fails, nothing of
    // the queue changes (hooks of an earlier stop are written but stay disabled), as MinHook leaves
    // its queue when a write fails: core/hook_batch.h then enables each hook on its own.
    std::vector<Hook*> todo;
    for (auto& [_, h] : g_hooks) if (h.queued && h.queue_enable && !h.enabled && !h.patched) todo.push_back(&h);
    MH_STATUS st = patch_hooks(todo.data(), todo.size());
    for (Hook* h : todo) if (!h->patched) return st;
    for (auto& [_, h] : g_hooks) {
        if (!h.queued) continue;
        h.queued = false;
        if (h.enabled != h.queue_enable) {
            set_cell(h.cell, h.queue_enable ? h.detour : h.real);
            h.enabled = h.queue_enable;
        }
    }
    return st;
}

// For test/minhook_detours_test.cpp: how many writes under a stop of the other threads were made (a
// write that has to try again, x64 only, counts once).
unsigned long long cinder_hook_layer_stops() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_stops;
}

// For the test only (Cinder never calls it): the time all stops of the run may take together (below
// 0: unchanged), and how much of it is used. The test's many stops need more than a start's 5 s.
unsigned long long cinder_hook_layer_time(long long total_ms) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (total_ms >= 0) { g_total_ms = (ULONGLONG)total_ms; g_told_spent = false; }
    return g_spent_ms;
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
