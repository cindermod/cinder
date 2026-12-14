// Shared SmolStr::new hook (core/smolstr.h).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include "MinHook.h"
#include "core/smolstr.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_orig = nullptr;

constexpr uintptr_t kRva = 0xaefc9a9;
const uint8_t kHead[32] = {0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x40,0x4c,0x89,0xc7,0x48,0x89,
                           0xd3,0x48,0x89,0xce,0x4c,0x8d,0x74,0x24,0x28,0x4c,0x89,0xf1,0xe8,0xb6,0xfe,0xff};

constexpr int kMax = 16;
SmolStrFilter g_filters[kMax];
std::atomic<int> g_count{0};
std::mutex g_mu;
bool g_tried = false, g_ok = false;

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
        uint8_t* exe = cinder_exe_base();
        uint8_t* p = cinder_symbol_opt("smolstr_new");
        if (!p && exe && memcmp(exe + kRva, kHead, sizeof kHead) == 0) p = exe + kRva;
        MH_STATUS st = p ? MH_CreateHook(p, (void*)&smol_hook, (void**)&g_orig) : MH_ERROR_FUNCTION_NOT_FOUND;
        if (st == MH_OK) st = MH_EnableHook(p);
        g_ok = st == MH_OK;
        vp_log("SmolStr::new hook: %s", MH_StatusToString(st));
    }
    if (!g_ok || g_count.load() >= kMax) return false;
    g_filters[g_count.load()] = filter;
    g_count.fetch_add(1, std::memory_order_release);
    return true;
}
