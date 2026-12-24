// Windows on ARM64: thunk slots, the SEH guard and the image range (abi_arm64.h).
#if defined(_M_ARM64)
#include "platform/win_arm64/abi_arm64.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
#include <windows.h>
#include <MinHook.h>
#include <cstdlib>
#include <cstring>
#include <mutex>

#include "core/log.h"

// Call thunks in abi_arm64.asm (SRET_THUNK 0..63): the ports' calls and the native pages' widgets.
constexpr int kSretThunks = 64;
extern "C" {
void* cinder_sret_targets[kSretThunks];
void* cinder_entry_targets[16];
void cinder_sret_thunks();
void cinder_entry_thunks();
}

namespace {
constexpr size_t kThunkBytes = 48;   // 12 instructions, see abi_arm64.asm
std::mutex g_mu;
int g_sret_used = 0, g_entry_used = 0;

int read_guarded(void* dst, const void* src, size_t n) {
    __try { memcpy(dst, src, n); return 1; } __except (EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
int run_guarded(void (*fn)(void*), void* ctx) {
    __try { fn(ctx); return 1; } __except (EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
// bytes' STATIC_VTABLE, from static_clone: `adrp x9, P; add x9, x9, #O` and
// `stp x2, xzr, [x8, #0x10]` in its first four instructions (either order). Its slot 0 is the clone.
const void* decode_static_vtable() {
    const uint32_t* c = (const uint32_t*)cinder_symbol("bytes_static_clone");
    if (!c) return nullptr;
    bool stores = false;
    int at = -1;
    for (int i = 0; i < 4; i++) {
        if (c[i] == 0xa9017d02u) stores = true;   // stp x2, xzr, [x8, #0x10]
        if (i < 3 && (c[i] & 0x9f00001fu) == 0x90000009u && (c[i + 1] & 0xffc003ffu) == 0x91000129u) at = i;
    }
    if (!stores || at < 0) return nullptr;
    uint32_t adrp = c[at], add = c[at + 1];
    int64_t pages = (int64_t)(((adrp >> 29) & 3) | (((adrp >> 5) & 0x7ffff) << 2));
    if (pages & (1 << 20)) pages -= 1 << 21;
    uint64_t base = ((uint64_t)(c + at) & ~0xfffull) + (uint64_t)(pages << 12);
    const void* vt = (const void*)(base + ((add >> 10) & 0xfff));
    void* slot0 = nullptr;
    if (!arm64_safe_read(&slot0, vt, sizeof slot0) || slot0 != (const void*)c) return nullptr;
    return vt;
}

}  // namespace

int arm64_sret_thunks_left() {
    std::lock_guard<std::mutex> lk(g_mu);
    return kSretThunks - g_sret_used;
}

void* arm64_sret_thunk(void* target) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!target || g_sret_used >= kSretThunks) return nullptr;
    cinder_sret_targets[g_sret_used] = target;
    return (uint8_t*)(void*)&cinder_sret_thunks + kThunkBytes * g_sret_used++;
}

void* arm64_sret_entry(void* c_fn) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!c_fn || g_entry_used >= 16) return nullptr;
    cinder_entry_targets[g_entry_used] = c_fn;
    return (uint8_t*)(void*)&cinder_entry_thunks + kThunkBytes * g_entry_used++;
}

bool arm64_hook_sret(const char* name, void* c_fn, void** orig) {
    uint8_t* target = cinder_symbol(name);
    void* entry = target ? arm64_sret_entry(c_fn) : nullptr;
    if (!entry) { cinder_hooks_unit_fail(); return false; }   // (in a unit: its partners don't go in alone)
    void* tramp = nullptr;
    MH_STATUS st = MH_CreateHook(target, entry, &tramp);
    if (st == MH_OK) {
        *orig = arm64_sret_thunk(tramp);
        // queued while a batch is open (core/hook_batch.h: one stop of the other threads for all)
        st = *orig ? cinder_enable_hook(target, name) : MH_ERROR_MEMORY_ALLOC;
        if (st != MH_OK) MH_RemoveHook(target);
    }
    if (st != MH_OK) cinder_hooks_unit_fail();
    vp_log("hook %s @ +%#llx: %s", name, (unsigned long long)(target - cinder_exe_base()), MH_StatusToString(st));
    if (st != MH_OK) *orig = nullptr;
    return st == MH_OK;
}

bool arm64_guarded(void (*fn)(void*), void* ctx) { return run_guarded(fn, ctx) != 0; }

bool arm64_safe_read(void* dst, const void* src, size_t n) { return src && read_guarded(dst, src, n) != 0; }

bool arm64_exe_range(uint8_t** lo, uint8_t** hi) {
    uint8_t* base = cinder_exe_base();
    if (!base) return false;
    auto* dos = (const IMAGE_DOS_HEADER*)base;
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return false;
    auto* nt = (const IMAGE_NT_HEADERS64*)(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE || nt->OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC) return false;
    *lo = base;
    *hi = base + nt->OptionalHeader.SizeOfImage;
    return true;
}

void* arm64_bytes_drop_checked(const uint64_t* b) {
    uint8_t *lo = nullptr, *hi = nullptr;
    if (!b || !arm64_exe_range(&lo, &hi)) return nullptr;
    auto inside = [&](uint64_t p) { return p >= (uint64_t)lo && p < (uint64_t)hi; };
    uint64_t vt = 0, drop = 0;
    if (!arm64_safe_read(&vt, b, sizeof vt)) return nullptr;
    if (!inside(vt) || (vt & 7) || !inside(vt + 5 * 8)) return nullptr;
    if (!arm64_safe_read(&drop, (const uint64_t*)vt + 4, sizeof drop)) return nullptr;
    return inside(drop) ? (void*)drop : nullptr;
}

const void* arm64_bytes_static_vtable() {
    static const void* vt = decode_static_vtable();
    return vt;
}

Arm64Hooks arm64_hooks_mode() {
    static const Arm64Hooks mode = [] {
        const char* v = getenv("CINDER_ARM64_HOOKS");
        if (v && _stricmp(v, "on") == 0) return Arm64Hooks::on;
        if (v && _stricmp(v, "passthru") == 0) return Arm64Hooks::passthru;
        return Arm64Hooks::off;
    }();
    return mode;
}
#endif
