// core/smolstr.h on macOS: SmolStr::new (smolstr_new in the map: x8 = out, x0 = ptr, x1 = len)
// reached through a call thunk, so cinder_smolstr_make keeps the Windows shape. The filter hook
// (cinder_smolstr_filter, used by plugins not ported to macOS) is not here.
#include "core/smolstr.h"
#include "core/symbols.h"
#include "platform/mac/native_page_mac.h"
#include <atomic>
#include <cstdint>
#include <mutex>

void vp_log(const char* fmt, ...);

namespace {
using New = void (*)(void* out, const char* ptr, size_t len);   // through a call thunk
New g_new = nullptr;

New resolve() {
    static std::once_flag once;
    std::call_once(once, [] {
        uint8_t* p = cinder_symbol_opt("smolstr_new");
        if (p) g_new = (New)mac_sret_thunk(p);
        if (!g_new) vp_log("smolstr: SmolStr::new not found on this build");
    });
    return g_new;
}
}  // namespace

bool cinder_smolstr_make(void* out, const char* ptr, size_t len) {
    New f = resolve();
    if (!f) return false;
    f(out, ptr, len);
    return true;
}

void cinder_smolstr_drop(void* s) {
    uint8_t* b = (uint8_t*)s;
    if (b[0] != 25) return;   // 0..23 inline, 24 static: nothing owned
    // 25: Arc<str> {ptr, len} at +8; ArcInner = {strong, weak, bytes}.
    static auto dealloc = (void (*)(void*, size_t, size_t))cinder_symbol_opt("rust_dealloc");
    int64_t* inner = *(int64_t**)(b + 8);
    size_t len = *(size_t*)(b + 16);
    if (!inner || __atomic_sub_fetch(inner, 1, __ATOMIC_ACQ_REL) != 0) return;
    if (__atomic_sub_fetch(inner + 1, 1, __ATOMIC_ACQ_REL) != 0 || !dealloc) return;
    dealloc((void*)inner, (16 + len + 7) & ~size_t(7), 8);
}
