// Shared SmolStr::new hook (core/smolstr.h).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include "MinHook.h"
#include "core/smolstr.h"
#include "core/smolstr_status.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_orig = nullptr;


constexpr int kMax = 16;
SmolStrFilter g_filters[kMax];
std::atomic<int> g_count{0};
std::mutex g_mu;
bool g_tried = false;
std::atomic<bool> g_ok{false};
uint8_t* g_fn = nullptr;   // SmolStr::new itself (resolved once)

uint8_t* resolve() {
    static std::once_flag once;
    std::call_once(once, [] {
        g_fn = cinder_symbol_opt("smolstr_new");
    });
    return g_fn;
}

// The function to make a SmolStr with. Linux maps have it as smol_str_new only (the name ui/modal.cpp
// uses). Filters stay on smolstr_new: they would hook every short string Phoenix makes.
uint8_t* resolve_make() {
    if (uint8_t* fn = resolve()) return fn;
    static uint8_t* const alt = cinder_symbol_opt("smol_str_new");
    return alt;
}

u64 __fastcall smol_hook(ARGS8) {
    int n = g_count.load(std::memory_order_acquire);
    for (int i = 0; i < n; i++) {
        thread_local std::string rep;
        if (g_filters[i]((const char*)a2, (size_t)a3, rep)) return g_orig(a1, (u64)rep.data(), rep.size(), a4, a5, a6, a7, a8);
    }
    return g_orig(PASS8);
}

}  // namespace

bool cinder_smolstr_filter(SmolStrFilter filter) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_tried) {
        g_tried = true;
        uint8_t* p = resolve();
        MH_STATUS st = p ? MH_CreateHook(p, (void*)&smol_hook, (void**)&g_orig) : MH_ERROR_FUNCTION_NOT_FOUND;
        if (st == MH_OK) st = cinder_enable_hook(p, "smolstr_new");
        g_ok = st == MH_OK;
        if (st == MH_OK) cinder_hooks_when_out(p, [] { g_ok = false; });
        vp_log("SmolStr::new hook: %s", MH_StatusToString(st));
    }
    if (!g_ok || g_count.load() >= kMax) return false;
    g_filters[g_count.load()] = filter;
    g_count.fetch_add(1, std::memory_order_release);
    return true;
}

bool cinder_smolstr_filters_ready() { return g_ok.load(); }

bool cinder_smolstr_can_make() { return resolve_make() != nullptr; }

bool cinder_smolstr_make(void* out, const char* ptr, size_t len) {
    uint8_t* fn = resolve_make();
    if (!fn) return false;
    using new_t = void(__fastcall*)(void* out, const char* ptr, size_t len);
    // Hooked: the trampoline skips the filters. Not hooked: the function itself.
    new_t f = g_ok && g_orig ? (new_t)(void*)g_orig : (new_t)(void*)fn;
    f(out, ptr, len);
    return true;
}

void cinder_smolstr_drop(void* s) {
    uint8_t* b = (uint8_t*)s;
    if (b[0] != 25) return;   // 0..23 inline, 24 static: nothing owned
    // 25: Arc<str> {ptr, len} at +8; ArcInner = {strong, weak, bytes}.
    static auto dealloc = (void (*)(void*, size_t, size_t))cinder_symbol_opt("rust_dealloc");
    auto* inner = *(volatile LONG64**)(b + 8);
    size_t len = *(size_t*)(b + 16);
    if (!inner || InterlockedDecrement64(inner) != 0) return;
    if (InterlockedDecrement64(inner + 1) != 0 || !dealloc) return;
    dealloc((void*)inner, (16 + len + 7) & ~size_t(7), 8);
}
