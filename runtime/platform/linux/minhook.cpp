// MinHook's API on Linux. Trampolines come from MinHook's own trampoline.c (instruction
// relocation with hde64); this file provides what MinHook's buffer.c and hook.c do with Win32:
// executable slots within +-2 GiB of a target, and writing the jump.
//
// Difference from Windows: MinHook suspends the other threads while it writes a jump and moves
// any that stand inside the overwritten bytes. Linux has no portable way to do that, so the
// jump is written with one atomic store where the 5 bytes fit in an aligned 8 (Rust aligns
// function starts to 16, so practically always) and a thread can only be caught in the middle
// of the first instructions themselves, a window of a few nanoseconds at startup.
#include <windows.h>
#include "MinHook.h"
// buffer.h / trampoline.h with C++ linkage: trampoline.c and hde64.c are compiled as C++ here.
#include "../../third_party/minhook/src/buffer.h"
#include "../../third_party/minhook/src/trampoline.h"
#include <algorithm>
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>
#include <mutex>
#include <vector>

// ---------------------------------------------------------------- slots near a target (buffer.h)
namespace {
constexpr size_t kBlock = 0x10000;
struct Block { uint8_t* base; std::vector<bool> used; };
std::vector<Block> g_blocks;
std::mutex g_buf_mu;

struct Range { uintptr_t lo, hi; };
std::vector<Range> mapped() {
    std::vector<Range> out;
    FILE* f = fopen("/proc/self/maps", "r");
    if (!f) return out;
    char line[512];
    while (fgets(line, sizeof line, f)) {
        unsigned long a, b;
        if (sscanf(line, "%lx-%lx", &a, &b) == 2) out.push_back({a, b});
    }
    fclose(f);
    return out;
}

uint8_t* map_near(uintptr_t origin) {
    const uintptr_t span = 0x7FF00000;   // stay inside rel32 reach with room for the slot itself
    uintptr_t lo = origin > span ? origin - span : 0x10000, hi = origin + span;
    std::vector<Range> m = mapped();
    // Candidate gaps between mappings, nearest first: try the end of each mapping and the
    // start of the next one.
    std::vector<uintptr_t> cands;
    for (size_t i = 0; i + 1 < m.size(); i++) {
        uintptr_t gap_lo = (m[i].hi + kBlock - 1) & ~(kBlock - 1), gap_hi = m[i + 1].lo & ~(kBlock - 1);
        if (gap_hi <= gap_lo || gap_hi - gap_lo < kBlock) continue;
        if (gap_lo >= lo && gap_lo + kBlock <= hi) cands.push_back(gap_lo);
        if (gap_hi - kBlock >= lo && gap_hi <= hi) cands.push_back(gap_hi - kBlock);
    }
    std::sort(cands.begin(), cands.end(), [origin](uintptr_t a, uintptr_t b) {
        return (a > origin ? a - origin : origin - a) < (b > origin ? b - origin : origin - b);
    });
    for (uintptr_t c : cands) {
        void* p = mmap((void*)c, kBlock, PROT_READ | PROT_WRITE | PROT_EXEC,
                       MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
        if (p == MAP_FAILED) continue;
        if (p == (void*)c) return (uint8_t*)p;
        munmap(p, kBlock);
    }
    return nullptr;
}

bool near(const uint8_t* a, uintptr_t origin) {
    intptr_t d = (intptr_t)a - (intptr_t)origin;
    return d > -(intptr_t)0x7FF00000 && d < (intptr_t)0x7FF00000;
}
}

VOID InitializeBuffer(VOID) {}
VOID UninitializeBuffer(VOID) {}

LPVOID AllocateBuffer(LPVOID origin) {
    std::lock_guard<std::mutex> lk(g_buf_mu);
    const size_t slots = kBlock / MEMORY_SLOT_SIZE;
    for (Block& b : g_blocks) {
        if (!near(b.base, (uintptr_t)origin)) continue;
        for (size_t i = 0; i < slots; i++)
            if (!b.used[i]) { b.used[i] = true; return b.base + i * MEMORY_SLOT_SIZE; }
    }
    uint8_t* base = map_near((uintptr_t)origin);
    if (!base) return nullptr;
    g_blocks.push_back({base, std::vector<bool>(slots, false)});
    g_blocks.back().used[0] = true;
    return base;
}

VOID FreeBuffer(LPVOID p) {
    std::lock_guard<std::mutex> lk(g_buf_mu);
    for (Block& b : g_blocks)
        if ((uint8_t*)p >= b.base && (uint8_t*)p < b.base + kBlock)
            b.used[((uint8_t*)p - b.base) / MEMORY_SLOT_SIZE] = false;
}

BOOL IsExecutableAddress(LPVOID p) {
    MEMORY_BASIC_INFORMATION mi;
    VirtualQuery(p, &mi, sizeof mi);
    return mi.State == MEM_COMMIT && (mi.Protect == PAGE_EXECUTE_READ || mi.Protect == PAGE_EXECUTE_READWRITE);
}

// ---------------------------------------------------------------- writing code
// Writes n bytes at p in code that may be running: one aligned 8-byte store when they fit.
static bool write_code(uint8_t* p, const uint8_t* src, size_t n) {
    long pg = sysconf(_SC_PAGESIZE);
    uintptr_t a = (uintptr_t)p & ~(uintptr_t)(pg - 1), b = ((uintptr_t)p + n + pg - 1) & ~(uintptr_t)(pg - 1);
    if (mprotect((void*)a, b - a, PROT_READ | PROT_WRITE | PROT_EXEC) != 0) {
        // W^X enforced: write through /proc/self/mem, which ignores the page protection.
        int fd = open("/proc/self/mem", O_RDWR | O_CLOEXEC);
        if (fd < 0) return false;
        bool ok = pwrite(fd, src, n, (off_t)(uintptr_t)p) == (ssize_t)n;
        close(fd);
        return ok;
    }
    uintptr_t w = (uintptr_t)p & ~(uintptr_t)7;
    if ((uintptr_t)p + n <= w + 8) {
        uint64_t v;
        memcpy(&v, (void*)w, 8);
        memcpy((uint8_t*)&v + ((uintptr_t)p - w), src, n);
        __atomic_store_n((uint64_t*)w, v, __ATOMIC_SEQ_CST);
    } else {
        memcpy(p, src, n);
    }
    mprotect((void*)a, b - a, PROT_READ | PROT_EXEC);
    return true;
}

// For patching single call sites (ui/ui_inject.cpp): a slot of MEMORY_SLOT_SIZE executable bytes
// within rel32 reach of `origin`, and a write into running code.
void* cinder_near_slot(void* origin) { return AllocateBuffer(origin); }
bool cinder_write_code(uint8_t* p, const uint8_t* src, size_t n) { return write_code(p, src, n); }

// Makes one call go to `to` instead of `callee`: `call rel32`, or `call [rip + GOT slot]` (filled at
// load). False, with nothing changed, when it is another instruction or calls something else.
bool cinder_redirect_call(uint8_t* at, void* callee, void* to) {
    void* target = nullptr;
    size_t n = 0;
    if (at[0] == 0xe8) { target = at + 5 + *(const int32_t*)(at + 1); n = 5; }
    else if (at[0] == 0xff && at[1] == 0x15) { target = *(void* const*)(at + 6 + *(const int32_t*)(at + 2)); n = 6; }
    if (!target || target != callee) return false;
    uint8_t* slot = (uint8_t*)cinder_near_slot(at);
    if (!slot) return false;
    slot[0] = 0x48; slot[1] = 0xb8;   // movabs rax, to; jmp rax
    memcpy(slot + 2, &to, 8);
    slot[10] = 0xff; slot[11] = 0xe0;
    int32_t rel = (int32_t)(slot - (at + 5));
    uint8_t code[6] = {0xe8, 0, 0, 0, 0, 0x90};
    memcpy(code + 1, &rel, 4);
    return write_code(at, code, n);
}

// ---------------------------------------------------------------- hooks (hook.c)
namespace {
struct Hook {
    uint8_t* target;
    uint8_t* detour;
    uint8_t* trampoline;
    uint8_t backup[8];
    bool patch_above, enabled, queue_enable;
};
std::vector<Hook> g_hooks;
std::recursive_mutex g_mu;
bool g_init = false;

Hook* find(void* target) {
    for (Hook& h : g_hooks) if (h.target == target) return &h;
    return nullptr;
}

MH_STATUS enable(Hook& h, bool on) {
    uint8_t* at = h.patch_above ? h.target - 5 : h.target;
    if (on) {
        uint8_t jmp[7];
        jmp[0] = 0xE9;
        int32_t rel = (int32_t)((intptr_t)h.trampoline - (intptr_t)at - 5);   // to the relay
        memcpy(jmp + 1, &rel, 4);
        size_t n = 5;
        if (h.patch_above) { jmp[5] = 0xEB; jmp[6] = (uint8_t)(0 - 7); n = 7; }
        if (!write_code(at, jmp, n)) return MH_ERROR_MEMORY_PROTECT;
    } else {
        if (!write_code(at, h.backup, h.patch_above ? 7 : 5)) return MH_ERROR_MEMORY_PROTECT;
    }
    // queue_enable follows, as in MinHook: a later MH_ApplyQueued would otherwise undo a hook
    // enabled (or disabled) directly, e.g. one a plugin's own thread enables while a batch is open.
    h.enabled = h.queue_enable = on;
    return MH_OK;
}
}

MH_STATUS WINAPI MH_Initialize(VOID) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (g_init) return MH_ERROR_ALREADY_INITIALIZED;
    g_init = true;
    return MH_OK;
}

MH_STATUS WINAPI MH_Uninitialize(VOID) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    for (Hook& h : g_hooks) if (h.enabled) enable(h, false);
    g_init = false;
    return MH_OK;
}

MH_STATUS WINAPI MH_CreateHook(LPVOID pTarget, LPVOID pDetour, LPVOID* ppOriginal) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (!IsExecutableAddress(pTarget) || !IsExecutableAddress(pDetour)) return MH_ERROR_NOT_EXECUTABLE;
    if (find(pTarget)) return MH_ERROR_ALREADY_CREATED;
    void* buf = AllocateBuffer(pTarget);
    if (!buf) return MH_ERROR_MEMORY_ALLOC;
    TRAMPOLINE ct = {};
    ct.pTarget = pTarget;
    ct.pDetour = pDetour;
    ct.pTrampoline = buf;
    if (!CreateTrampolineFunction(&ct)) { FreeBuffer(buf); return MH_ERROR_UNSUPPORTED_FUNCTION; }
    Hook h = {};
    h.target = (uint8_t*)pTarget;
    // The jump goes to the relay (an absolute jump to the detour next to the trampoline): a
    // detour in the runtime's own mapping can be further than 2 GiB from Phoenix's code.
    h.detour = (uint8_t*)pDetour;
    h.trampoline = (uint8_t*)ct.pRelay;
    h.patch_above = ct.patchAbove;
    memcpy(h.backup, h.patch_above ? h.target - 5 : h.target, h.patch_above ? 7 : 5);
    g_hooks.push_back(h);
    if (ppOriginal) *ppOriginal = buf;
    return MH_OK;
}

MH_STATUS WINAPI MH_RemoveHook(LPVOID pTarget) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    for (size_t i = 0; i < g_hooks.size(); i++) {
        if (g_hooks[i].target != pTarget) continue;
        if (g_hooks[i].enabled) { MH_STATUS s = enable(g_hooks[i], false); if (s != MH_OK) return s; }
        // The trampoline stays allocated: a thread may still be running in it.
        g_hooks.erase(g_hooks.begin() + (long)i);
        return MH_OK;
    }
    return MH_ERROR_NOT_CREATED;
}

static MH_STATUS set_enabled(LPVOID pTarget, bool on) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (pTarget == MH_ALL_HOOKS) {
        for (Hook& h : g_hooks) if (h.enabled != on) { MH_STATUS s = enable(h, on); if (s != MH_OK) return s; }
        return MH_OK;
    }
    Hook* h = find(pTarget);
    if (!h) return MH_ERROR_NOT_CREATED;
    if (h->enabled == on) return on ? MH_ERROR_ENABLED : MH_ERROR_DISABLED;
    return enable(*h, on);
}
MH_STATUS WINAPI MH_EnableHook(LPVOID pTarget) { return set_enabled(pTarget, true); }
MH_STATUS WINAPI MH_DisableHook(LPVOID pTarget) { return set_enabled(pTarget, false); }

static MH_STATUS queue(LPVOID pTarget, bool on) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (pTarget == MH_ALL_HOOKS) { for (Hook& h : g_hooks) h.queue_enable = on; return MH_OK; }
    Hook* h = find(pTarget);
    if (!h) return MH_ERROR_NOT_CREATED;
    h->queue_enable = on;
    return MH_OK;
}
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID pTarget) { return queue(pTarget, true); }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID pTarget) { return queue(pTarget, false); }
MH_STATUS WINAPI MH_ApplyQueued(VOID) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    for (Hook& h : g_hooks)
        if (h.enabled != h.queue_enable) { MH_STATUS s = enable(h, h.queue_enable); if (s != MH_OK) return s; }
    return MH_OK;
}

MH_STATUS WINAPI MH_CreateHookApi(LPCWSTR, LPCSTR, LPVOID, LPVOID*) { return MH_ERROR_MODULE_NOT_FOUND; }
MH_STATUS WINAPI MH_CreateHookApiEx(LPCWSTR, LPCSTR, LPVOID, LPVOID*, LPVOID*) { return MH_ERROR_MODULE_NOT_FOUND; }

const char* WINAPI MH_StatusToString(MH_STATUS s) {
    switch (s) {
#define C(x) case x: return #x;
    C(MH_UNKNOWN) C(MH_OK) C(MH_ERROR_ALREADY_INITIALIZED) C(MH_ERROR_NOT_INITIALIZED) C(MH_ERROR_ALREADY_CREATED)
    C(MH_ERROR_NOT_CREATED) C(MH_ERROR_ENABLED) C(MH_ERROR_DISABLED) C(MH_ERROR_NOT_EXECUTABLE)
    C(MH_ERROR_UNSUPPORTED_FUNCTION) C(MH_ERROR_MEMORY_ALLOC) C(MH_ERROR_MEMORY_PROTECT)
    C(MH_ERROR_MODULE_NOT_FOUND) C(MH_ERROR_FUNCTION_NOT_FOUND)
#undef C
    }
    return "(unknown)";
}

// ---------------------------------------------------------------- GOT slots (Linux only)
// Phoenix's Linux build calls most functions through its GOT. Pointing a slot elsewhere
// redirects every such call at once (direct calls to the function are unaffected); the store is
// one aligned 8-byte write, safe while other threads call through it. The GOT is read-only after
// relocation (RELRO), so the page is made writable for the store and read-only again.
bool cinder_got_swap(void** slot, void* value, void** old) {
    std::lock_guard<std::recursive_mutex> lk(g_mu);
    long pg = sysconf(_SC_PAGESIZE);
    uintptr_t a = (uintptr_t)slot & ~(uintptr_t)(pg - 1);
    if (((uintptr_t)slot & 7) != 0) return false;
    if (mprotect((void*)a, (size_t)pg, PROT_READ | PROT_WRITE) != 0) return false;
    void* prev = __atomic_exchange_n(slot, value, __ATOMIC_SEQ_CST);
    mprotect((void*)a, (size_t)pg, PROT_READ);
    if (old) *old = prev;
    return true;
}
