// MinHook's API for macOS on arm64 (see include/MinHook.h).
//
// A hook overwrites the target's first 16 bytes with an absolute jump to the detour
// (ldr x16, #8; br x16; .quad detour). x16/x17 are the intra-procedure-call scratch registers, free
// at a function's entry by the AAPCS64, so every argument register (x0-x8, v0-v7) reaches the
// detour untouched. The trampoline ("original") runs those 4 instructions, relocated when they are
// PC-relative, then jumps back to target + 16. Patching happens with every other thread suspended
// (none may be inside the 16 bytes, or on the page while it is not executable), as MinHook does.
#include "MinHook.h"
#include <libkern/OSCacheControl.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <pthread.h>
#include <sys/mman.h>
#include <unistd.h>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace {
constexpr size_t kPatch = 16;   // bytes replaced at the target

struct Hook {
    uint8_t* target = nullptr;
    uint8_t* trampoline = nullptr;
    uint8_t original[kPatch];
    uint8_t patch[kPatch];
    bool enabled = false, queued = false, queue_enable = false;
};

std::mutex g_mu;
bool g_init = false;
std::unordered_map<uint8_t*, Hook> g_hooks;

void put_abs_jump(std::vector<uint32_t>& out, uint64_t to, int reg = 17) {
    out.push_back(0x58000040u | reg);             // ldr x<reg>, #8
    out.push_back(0xd61f0000u | (reg << 5));      // br x<reg>
    out.push_back((uint32_t)to);
    out.push_back((uint32_t)(to >> 32));
}
void put_literal(std::vector<uint32_t>& out, int rd, uint64_t value) {
    out.push_back(0x58000040u | rd);              // ldr x<rd>, #8
    out.push_back(0x14000003u);                   // b #12 (over the literal)
    out.push_back((uint32_t)value);
    out.push_back((uint32_t)(value >> 32));
}
int64_t sext(uint64_t v, int bits) { return (int64_t)(v << (64 - bits)) >> (64 - bits); }

// Relocates one instruction that ran at `pc` into out. False: cannot be moved safely.
bool relocate(uint32_t ins, uint64_t pc, std::vector<uint32_t>& out) {
    if ((ins & 0x9f000000u) == 0x90000000u) {     // adrp
        int rd = ins & 31;
        int64_t imm = sext(((ins >> 29) & 3) | (((ins >> 5) & 0x7ffff) << 2), 21) << 12;
        put_literal(out, rd, (pc & ~0xfffull) + imm);
        return true;
    }
    if ((ins & 0x9f000000u) == 0x10000000u) {     // adr
        int rd = ins & 31;
        int64_t imm = sext(((ins >> 29) & 3) | (((ins >> 5) & 0x7ffff) << 2), 21);
        put_literal(out, rd, pc + imm);
        return true;
    }
    if ((ins & 0xfc000000u) == 0x14000000u) {     // b
        put_abs_jump(out, pc + (sext(ins & 0x3ffffff, 26) << 2));
        return true;
    }
    if ((ins & 0xfc000000u) == 0x94000000u) {     // bl
        uint64_t to = pc + (sext(ins & 0x3ffffff, 26) << 2);
        out.push_back(0x58000071u);               // ldr x17, #12
        out.push_back(0xd63f0220u);               // blr x17
        out.push_back(0x14000003u);               // b #12 (over the literal)
        out.push_back((uint32_t)to);
        out.push_back((uint32_t)(to >> 32));
        return true;
    }
    // Conditional branches: keep the condition, aim it at an absolute jump two instructions on.
    uint64_t to = 0;
    uint32_t cond = 0;
    if ((ins & 0xff000010u) == 0x54000000u) {     // b.cond
        to = pc + (sext((ins >> 5) & 0x7ffff, 19) << 2);
        cond = (ins & ~(0x7ffffu << 5)) | (2u << 5);
    } else if ((ins & 0x7e000000u) == 0x34000000u) {   // cbz / cbnz
        to = pc + (sext((ins >> 5) & 0x7ffff, 19) << 2);
        cond = (ins & ~(0x7ffffu << 5)) | (2u << 5);
    } else if ((ins & 0x7e000000u) == 0x36000000u) {   // tbz / tbnz
        to = pc + (sext((ins >> 5) & 0x3fff, 14) << 2);
        cond = (ins & ~(0x3fffu << 5)) | (2u << 5);
    }
    if (cond) {
        out.push_back(cond);                      // b.cond #8
        out.push_back(0x14000005u);               // b #20 (past the jump)
        put_abs_jump(out, to);
        return true;
    }
    if ((ins & 0xbf000000u) == 0x18000000u || (ins & 0xff000000u) == 0x98000000u) {   // ldr w/x / ldrsw literal
        int rt = ins & 31;
        uint64_t addr = pc + (sext((ins >> 5) & 0x7ffff, 19) << 2);
        put_literal(out, 17, addr);
        if ((ins & 0xff000000u) == 0x98000000u) out.push_back(0xb9800220u | rt);              // ldrsw xt, [x17]
        else if (ins & 0x40000000u) out.push_back(0xf9400220u | rt);                          // ldr xt, [x17]
        else out.push_back(0xb9400220u | rt);                                                 // ldr wt, [x17]
        return true;
    }
    if ((ins & 0x3b000000u) == 0x18000000u) return false;   // other literal loads (simd, prfm)
    out.push_back(ins);   // position independent: copy as is
    return true;
}

bool ends_flow(uint32_t ins) {
    return ins == 0xd65f03c0u                       // ret
        || (ins & 0xfffffc1fu) == 0xd65f0000u       // ret xn
        || (ins & 0xfffffc1fu) == 0xd61f0000u       // br xn
        || (ins & 0xfc000000u) == 0x14000000u       // b
        || (ins & 0xfffffc1fu) == 0xd61f0800u       // braa/brab family (approx.)
        || ins == 0xd65f0bffu || ins == 0xd65f0fffu;   // retaa / retab
}

// Writes bytes into code with every other thread of the task suspended and outside the range.
bool write_code(uint8_t* at, const void* bytes, size_t n) {
    thread_act_array_t threads = nullptr;
    mach_msg_type_number_t count = 0;
    if (task_threads(mach_task_self(), &threads, &count) != KERN_SUCCESS) return false;
    thread_t self = mach_thread_self();
    std::vector<thread_t> held;
    held.reserve(count);   // now: a stopped thread may hold malloc's lock, so nothing may allocate below
    bool ok = true;
    for (int attempt = 0; attempt < 50; attempt++) {
        held.clear();
        bool inside = false;
        for (mach_msg_type_number_t i = 0; i < count; i++) {
            if (threads[i] == self) continue;
            if (thread_suspend(threads[i]) != KERN_SUCCESS) continue;
            held.push_back(threads[i]);
            arm_thread_state64_t st;
            mach_msg_type_number_t sc = ARM_THREAD_STATE64_COUNT;
            if (thread_get_state(threads[i], ARM_THREAD_STATE64, (thread_state_t)&st, &sc) == KERN_SUCCESS) {
                uint64_t pc = (uint64_t)arm_thread_state64_get_pc(st);
                if (pc >= (uint64_t)at && pc < (uint64_t)at + n) inside = true;
            }
        }
        if (!inside) break;
        for (thread_t t : held) thread_resume(t);
        held.clear();
        usleep(1000);
        if (attempt == 49) ok = false;
    }
    if (ok) {
        uintptr_t page = (uintptr_t)at & ~(uintptr_t)(vm_page_size - 1);
        size_t len = ((uintptr_t)at + n - page + vm_page_size - 1) & ~(uintptr_t)(vm_page_size - 1);
        ok = mach_vm_protect(mach_task_self(), page, len, FALSE, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_COPY) == KERN_SUCCESS;
        if (ok) {
            memcpy(at, bytes, n);
            ok = mach_vm_protect(mach_task_self(), page, len, FALSE, VM_PROT_READ | VM_PROT_EXECUTE) == KERN_SUCCESS;
            sys_icache_invalidate(at, n);
        }
    }
    for (thread_t t : held) thread_resume(t);
    for (mach_msg_type_number_t i = 0; i < count; i++) mach_port_deallocate(mach_task_self(), threads[i]);
    mach_port_deallocate(mach_task_self(), self);
    vm_deallocate(mach_task_self(), (vm_address_t)threads, count * sizeof(thread_t));
    return ok;
}

MH_STATUS set_enabled(Hook& h, bool on) {
    if (h.enabled == on) return on ? MH_ERROR_ENABLED : MH_ERROR_DISABLED;
    if (!write_code(h.target, on ? h.patch : h.original, kPatch)) return MH_ERROR_MEMORY_PROTECT;
    h.enabled = on;
    return MH_OK;
}
}  // namespace

extern "C" {
// Raw code write (all other threads suspended), for one-off instruction patches.
bool cinder_patch_code(void* at, const void* bytes, size_t n) { return write_code((uint8_t*)at, bytes, n); }

MH_STATUS MH_Initialize(void) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_init) return MH_ERROR_ALREADY_INITIALIZED;
    g_init = true;
    return MH_OK;
}

MH_STATUS MH_Uninitialize(void) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    for (auto& [t, h] : g_hooks) if (h.enabled) set_enabled(h, false);
    g_init = false;
    return MH_OK;
}

MH_STATUS MH_CreateHook(void* pTarget, void* pDetour, void** ppOriginal) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    uint8_t* target = (uint8_t*)pTarget;
    if (!target || !pDetour || ((uintptr_t)target & 3)) return MH_ERROR_NOT_EXECUTABLE;
    if (g_hooks.count(target)) return MH_ERROR_ALREADY_CREATED;
    mach_vm_address_t addr = (mach_vm_address_t)target;
    mach_vm_size_t size = 0;
    vm_region_basic_info_data_64_t info;
    mach_msg_type_number_t ic = VM_REGION_BASIC_INFO_COUNT_64;
    mach_port_t obj = MACH_PORT_NULL;
    if (mach_vm_region(mach_task_self(), &addr, &size, VM_REGION_BASIC_INFO_64, (vm_region_info_t)&info, &ic, &obj) != KERN_SUCCESS ||
        addr > (mach_vm_address_t)target || !(info.protection & VM_PROT_EXECUTE))
        return MH_ERROR_NOT_EXECUTABLE;

    Hook h;
    h.target = target;
    memcpy(h.original, target, kPatch);
    std::vector<uint32_t> code;
    for (size_t i = 0; i < kPatch / 4; i++) {
        uint32_t ins;
        memcpy(&ins, target + i * 4, 4);
        // A function this short would have its neighbour overwritten by the patch.
        if (i < kPatch / 4 - 1 && ends_flow(ins)) return MH_ERROR_UNSUPPORTED_FUNCTION;
        if (!relocate(ins, (uint64_t)target + i * 4, code)) return MH_ERROR_UNSUPPORTED_FUNCTION;
    }
    put_abs_jump(code, (uint64_t)target + kPatch);
    size_t bytes = code.size() * 4;
    void* mem = mmap(nullptr, (size_t)vm_page_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (mem == MAP_FAILED) return MH_ERROR_MEMORY_ALLOC;
    memcpy(mem, code.data(), bytes);
    if (mprotect(mem, (size_t)vm_page_size, PROT_READ | PROT_EXEC) != 0) {
        munmap(mem, (size_t)vm_page_size);
        return MH_ERROR_MEMORY_PROTECT;
    }
    sys_icache_invalidate(mem, bytes);
    h.trampoline = (uint8_t*)mem;
    uint32_t patch[4] = {0x58000050u, 0xd61f0200u, (uint32_t)(uintptr_t)pDetour, (uint32_t)((uintptr_t)pDetour >> 32)};   // ldr x16, #8; br x16
    memcpy(h.patch, patch, kPatch);
    if (ppOriginal) *ppOriginal = h.trampoline;
    g_hooks.emplace(target, h);
    return MH_OK;
}

MH_STATUS MH_RemoveHook(void* pTarget) {
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_hooks.find((uint8_t*)pTarget);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    if (it->second.enabled) {
        MH_STATUS st = set_enabled(it->second, false);
        if (st != MH_OK) return st;
    }
    // The trampoline stays mapped: a thread may still be running in it.
    g_hooks.erase(it);
    return MH_OK;
}

static MH_STATUS enable_all_or_one(void* pTarget, bool on) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (pTarget == MH_ALL_HOOKS) {
        for (auto& [t, h] : g_hooks)
            if (h.enabled != on) {
                MH_STATUS st = set_enabled(h, on);
                if (st != MH_OK) return st;
                h.queued = false;
            }
        return MH_OK;
    }
    auto it = g_hooks.find((uint8_t*)pTarget);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    // Set directly: a mark left from a queue (MH_ApplyQueued stops at its first failure) no longer
    // holds, or a later MH_ApplyQueued would undo this, as MinHook's EnableHookLL avoids.
    MH_STATUS st = set_enabled(it->second, on);
    if (st == MH_OK) it->second.queued = false;
    return st;
}

MH_STATUS MH_EnableHook(void* pTarget) { return enable_all_or_one(pTarget, true); }
MH_STATUS MH_DisableHook(void* pTarget) { return enable_all_or_one(pTarget, false); }

static MH_STATUS queue(void* pTarget, bool on) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    if (pTarget == MH_ALL_HOOKS) {
        for (auto& [t, h] : g_hooks) { h.queued = true; h.queue_enable = on; }
        return MH_OK;
    }
    auto it = g_hooks.find((uint8_t*)pTarget);
    if (it == g_hooks.end()) return MH_ERROR_NOT_CREATED;
    it->second.queued = true;
    it->second.queue_enable = on;
    return MH_OK;
}

MH_STATUS MH_QueueEnableHook(void* pTarget) { return queue(pTarget, true); }
MH_STATUS MH_QueueDisableHook(void* pTarget) { return queue(pTarget, false); }

MH_STATUS MH_ApplyQueued(void) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_init) return MH_ERROR_NOT_INITIALIZED;
    for (auto& [t, h] : g_hooks) {
        if (!h.queued) continue;
        h.queued = false;
        if (h.enabled != h.queue_enable) {
            MH_STATUS st = set_enabled(h, h.queue_enable);
            if (st != MH_OK) return st;
        }
    }
    return MH_OK;
}

const char* MH_StatusToString(MH_STATUS s) {
    switch (s) {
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
}  // extern "C"
