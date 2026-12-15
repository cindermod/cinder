// PinDMs: pinned private channels at the top of Phoenix's DM list.
//
// Phoenix (2.0.101321) orders the DM list by a key per channel, made by dm_sort_key(out: &mut Key,
// state, channel) 0xc604810: { +0 u64 last activity (ms), +8 u64, +0x10 u8 flag, +0x18 channel
// id }, compared flag, activity, +8, id, all descending. A pinned channel gets flag 1, so it sorts
// above the others; with the custom order its activity is replaced by u64::MAX - its place, so
// the pins keep the order the user gave them.
//
// The order is kept by dm_order_update(out, order, state, change) 0xaac8790, run while Phoenix
// handles an event; it rebuilds the order fully (dm_order_rebuild(order, state) 0xaac9bb0, true
// when the order changed) only now and then, and tells its caller through out (0xff and 8 at +0x18:
// changed, 0xfe: not). After the pins change, the next update rebuilds it and reports the change;
// the plugin sends an event that changes nothing else (index.tsx) so that one comes at once.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <vector>
#include "MinHook.h"
#include "json.hpp"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using u64 = uint64_t;
using json = nlohmann::json;
using key_t_ = void*(__fastcall*)(uint8_t* out, void* state, void* channel);
using update_t = void*(__fastcall*)(void* a0, void* order, void* state, void* change, u64 s0, u64 s1, u64 s2, u64 s3);
using rebuild_t = bool(__fastcall*)(void* order, void* state);   // true: the order changed
key_t_ g_key_orig = nullptr;
update_t g_update_orig = nullptr;
rebuild_t g_rebuild = nullptr;

std::mutex g_mu;
std::vector<u64> g_pins;   // in the user's order
bool g_custom = false;
std::atomic<bool> g_resort{false};

struct Fn { const char* sym; uintptr_t rva; uint8_t head[16]; };
const Fn kKey = {"dm_sort_key", 0xc604810, {0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x55,0x53,0x48,0x81,0xec,0x88}};
const Fn kUpdate = {"dm_order_update", 0xaac8790, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x98}};
const Fn kRebuild = {"dm_order_rebuild", 0xaac9bb0, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x88}};

bool enabled() {
    static ULONGLONG last = 0;
    static bool on = false;
    ULONGLONG now = GetTickCount64();
    if (now - last > 1000) {
        bool was = on;
        last = now;
        on = cinder_plugin_enabled("PinDMs", false);
        if (was != on) g_resort = true;
    }
    return on;
}

// The pin's place, or -1.
long long pin_index(u64 id) {
    std::lock_guard<std::mutex> lk(g_mu);
    for (size_t i = 0; i < g_pins.size(); i++)
        if (g_pins[i] == id) return (long long)i;
    return -1;
}

void* __fastcall key_hook(uint8_t* out, void* state, void* channel) {
    void* r = g_key_orig(out, state, channel);
    if (!out || !enabled()) return r;
    u64 id = *(u64*)(out + 0x18);
    long long i = pin_index(id);
    if (i >= 0) {
        *(uint8_t*)(out + 0x10) = 1;
        bool custom;
        { std::lock_guard<std::mutex> lk(g_mu); custom = g_custom; }
        if (custom) *(u64*)out = ~0ull - (u64)i;
    }
    return r;
}

void* __fastcall update_hook(void* a0, void* order, void* state, void* change, u64 s0, u64 s1, u64 s2, u64 s3) {
    void* r = g_update_orig(a0, order, state, change, s0, s1, s2, s3);
    if (g_resort.exchange(false) && a0 && order && state && g_rebuild(order, state)) {
        // As the update does after its own full rebuild: tell the caller the order changed.
        *(uint8_t*)a0 = 0xff;
        *((uint8_t*)a0 + 0x18) = 8;
    }
    return r;
}

uint8_t* find(uint8_t* exe, const Fn& f) {
    uint8_t* p = cinder_symbol_opt(f.sym);
    if (!p && memcmp(exe + f.rva, f.head, 16) == 0) p = exe + f.rva;
    return p;
}

// pinDms.setPins({ ids: [...channel ids in order], custom: bool })
json set_pins(const json& args) {
    std::vector<u64> ids;
    bool custom = false;
    if (args.is_array() && !args.empty() && args[0].is_object()) {
        const json& a = args[0];
        if (a.contains("ids") && a["ids"].is_array())
            for (const json& v : a["ids"]) if (v.is_string()) ids.push_back(_strtoui64(v.get<std::string>().c_str(), nullptr, 10));
        custom = a.value("custom", false);
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (ids == g_pins && custom == g_custom) return nullptr;
        g_pins = std::move(ids);
        g_custom = custom;
    }
    g_resort = true;
    return nullptr;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* key = find(exe, kKey);
    uint8_t* upd = find(exe, kUpdate);
    uint8_t* reb = find(exe, kRebuild);
    if (!key || !upd || !reb) { vp_log("PinDMs: the DM list's order not found on this build (%p %p %p)", key, upd, reb); return; }
    g_rebuild = (rebuild_t)reb;
    MH_STATUS st = MH_CreateHook(key, (void*)&key_hook, (void**)&g_key_orig);
    if (st == MH_OK) st = MH_EnableHook(key);
    if (st == MH_OK) st = MH_CreateHook(upd, (void*)&update_hook, (void**)&g_update_orig);
    if (st == MH_OK) st = MH_EnableHook(upd);
    vp_log("PinDMs: hooks %s", MH_StatusToString(st));
}

}  // namespace

static NativePatch reg{"PinDMs", start};
static NativeHelper h1{"PinDMs", "setPins", set_pins};
