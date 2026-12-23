// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// PinDMs: pinned private channels at the top of Phoenix's DM list.
//
// Phoenix (2.0.101321) orders the DM list by a key per channel, made by dm_sort_key(out: &mut Key,
// state, channel) 0xc604810: { +0 u64 last activity (ms), +8 u64, +0x10 u8 flag, +0x18 channel
// id }, compared flag, activity, +8, id, all descending. A pinned channel keeps its flag (1 is
// Phoenix's own pin on 2.0.101989, whose list sizes its pinned section by Phoenix's pins: a channel
// given flag 1 there was drawn over the native pin's row, live in 0.35.7) and gets an activity above
// every real one: the top bit set over its last activity, or with the custom order u64::MAX - its
// place, so the pins keep the order the user gave them. They sit right under Phoenix's own pins.
//
// The order is kept by dm_order_update(out, order, state, change) 0xaac8790, run while Phoenix
// handles an event; it rebuilds the order fully (dm_order_rebuild(order, state) 0xaac9bb0, true
// when the order changed) only now and then, and tells its caller through out (0xff and 8 at +0x18:
// changed, 0xfe: not). After the pins change, the next update rebuilds it and reports the change;
// the plugin sends an event that changes nothing else (index.tsx) so that one comes at once.
//
// The key's flag and channel id and the update's "changed" byte come from fields.py (dm_key_flag,
// dm_key_channel, dm_update_changed; the same on 2.0.101652, where dm_sort_key is 0xdae0310 and
// dm_order_rebuild 0xb98c850, and on 2.0.101989: update 0xbe12da0, rebuild 0xbe13ef0, key 0xccf9fc0).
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

#include "core/log.h"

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
int64_t g_flag = 0x10, g_channel = 0x18, g_changed = 0x18;   // fields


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
    u64 id = *(u64*)(out + g_channel);
    long long i = pin_index(id);
    if (i >= 0) {
        bool custom;
        { std::lock_guard<std::mutex> lk(g_mu); custom = g_custom; }
        *(u64*)out = custom ? ~0ull - (u64)i : *(u64*)out | (1ull << 63);
    }
    return r;
}

void* __fastcall update_hook(void* a0, void* order, void* state, void* change, u64 s0, u64 s1, u64 s2, u64 s3) {
    void* r = g_update_orig(a0, order, state, change, s0, s1, s2, s3);
    if (g_resort.exchange(false) && a0 && order && state && g_rebuild(order, state)) {
        // As the update does after its own full rebuild: tell the caller the order changed.
        *(uint8_t*)a0 = 0xff;
        *((uint8_t*)a0 + g_changed) = 8;
    }
    return r;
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

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* key = cinder_symbol_opt("dm_sort_key");
    uint8_t* upd = cinder_symbol_opt("dm_order_update");
    uint8_t* reb = cinder_symbol_opt("dm_order_rebuild");
    if (!key || !upd || !reb) { vp_log("PinDMs: the DM list's order not found on this build (%p %p %p)", key, upd, reb); return false; }
    int64_t flag = cinder_field("dm_key_flag", 0x10), channel = cinder_field("dm_key_channel", 0x18),
            changed = cinder_field("dm_update_changed", 0x18);
    if (flag == kNoField || channel == kNoField || changed == kNoField) {
        vp_log("PinDMs: the DM list's order fields not found on this build");
        return false;
    }
    g_flag = flag, g_channel = channel, g_changed = changed;
    g_rebuild = (rebuild_t)reb;
    MH_STATUS st = MH_CreateHook(key, (void*)&key_hook, (void**)&g_key_orig);
    if (st == MH_OK) st = MH_EnableHook(key);
    if (st == MH_OK) st = MH_CreateHook(upd, (void*)&update_hook, (void**)&g_update_orig);
    if (st == MH_OK) st = MH_EnableHook(upd);
    vp_log("PinDMs: hooks %s", MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

static NativePatch reg{"PinDMs", start, true, "hook.dmOrder"};
static NativeHelper h1{"PinDMs", "setPins", set_pins, true};   // Cinder's own state
