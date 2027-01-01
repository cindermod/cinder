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
//
// Linux (2.0.101989 to 2.0.102204; scanner/src/finders/dms.rs) has the same key, but no update function
// of its own: the state's event handler (dm_event_handler) compares the state's version (field
// dm_state_version) with the one the order was made for (dm_order_at + dm_order_seen, then a byte that is
// 1 once there is an order) and, when they differ, rebuilds the order and reports the change itself. So
// after the pins change, the hook makes that remembered version one the state never has (all ones),
// right before the handler runs; the rebuild writes the true one again.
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
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
using json = nlohmann::json;
using key_t_ = void*(__fastcall*)(uint8_t* out, void* state, void* channel);
#ifndef __linux__
using update_t = void*(__fastcall*)(void* a0, void* order, void* state, void* change, u64 s0, u64 s1, u64 s2, u64 s3);
using rebuild_t = bool(__fastcall*)(void* order, void* state);   // true: the order changed
update_t g_update_orig = nullptr;
rebuild_t g_rebuild = nullptr;
int64_t g_changed = 0x18;   // field
#endif
key_t_ g_key_orig = nullptr;

std::mutex g_mu;
std::vector<u64> g_pins;   // in the user's order
bool g_custom = false;
std::atomic<bool> g_resort{false};
int64_t g_flag = 0x10, g_channel = 0x18;   // fields

// Asked again whenever the settings change: switched on or off, the list is put in order again.
std::atomic<unsigned> g_gen{~0u};
std::atomic<bool> g_on{false};
bool enabled() {
    if (g_gen.load(std::memory_order_acquire) != cinder_settings_generation()) {
        std::lock_guard<std::mutex> lk(g_mu);
        unsigned gen = cinder_settings_generation();   // before the value: a change after it is read next time
        bool on = cinder_plugin_enabled("PinDMs", false);
        if (g_on.exchange(on) != on) g_resort = true;
        g_gen.store(gen, std::memory_order_release);
    }
    return g_on.load(std::memory_order_relaxed);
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

#ifndef __linux__
void* __fastcall update_hook(void* a0, void* order, void* state, void* change, u64 s0, u64 s1, u64 s2, u64 s3) {
    void* r = g_update_orig(a0, order, state, change, s0, s1, s2, s3);
    if (g_resort.exchange(false) && a0 && order && state && g_rebuild(order, state)) {
        // As the update does after its own full rebuild: tell the caller the order changed.
        *(uint8_t*)a0 = 0xff;
        *((uint8_t*)a0 + g_changed) = 8;
    }
    return r;
}
#endif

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

#ifdef __linux__
using event_t = void* (*)(void* out, uint8_t* state, void* change, u64 a4, u64 a5, u64 a6);
event_t g_event_orig = nullptr;
int64_t g_order_seen = 0, g_version = 0;   // from the state

void* event_hook(void* out, uint8_t* state, void* change, u64 a4, u64 a5, u64 a6) {
    enabled();   // (first: it may ask for the order)
    if (g_resort.load(std::memory_order_relaxed) && state && g_resort.exchange(false)) {
        u64* seen = (u64*)(state + g_order_seen);
        // Without an order yet, the first one is made with the pins. A version the state has not
        // reached is not the word this knows (or is still this hook's own).
        if (*((uint8_t*)seen + 8) == 1 && *seen <= *(u64*)(state + g_version)) *seen = ~0ull;
    }
    return g_event_orig(out, state, change, a4, a5, a6);
}

void start() {
    if (!cinder_exe_base()) return;
    uint8_t* key = cinder_symbol_opt("dm_sort_key");
    uint8_t* event = cinder_symbol_opt("dm_event_handler");
    if (!key || !event) { vp_log("PinDMs: the DM list's order not found on this build (%p %p)", key, event); return; }
    int64_t flag = cinder_field("dm_key_flag", kNoField), channel = cinder_field("dm_key_channel", kNoField),
            order = cinder_field("dm_order_at", kNoField), seen = cinder_field("dm_order_seen", kNoField),
            version = cinder_field("dm_state_version", kNoField);
    if (flag == kNoField || channel == kNoField || order == kNoField || seen == kNoField || version == kNoField) {
        vp_log("PinDMs: the DM list's order fields not found on this build");
        return;
    }
    g_flag = flag, g_channel = channel, g_order_seen = order + seen, g_version = version;
    // Both or none: without the event the list would show the pins only after a restart.
    HookUnit unit;
    if (!cinder_hook("dm_sort_key", (void*)&key_hook, (void**)&g_key_orig)) return;
    if (!cinder_hook("dm_event_handler", (void*)&event_hook, (void**)&g_event_orig)) return;
    vp_log("PinDMs: hooks made");
}
#else
void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* key = cinder_symbol_opt("dm_sort_key");
    uint8_t* upd = cinder_symbol_opt("dm_order_update");
    uint8_t* reb = cinder_symbol_opt("dm_order_rebuild");
    if (!key || !upd || !reb) { vp_log("PinDMs: the DM list's order not found on this build (%p %p %p)", key, upd, reb); return; }
    int64_t flag = cinder_field("dm_key_flag", 0x10), channel = cinder_field("dm_key_channel", 0x18),
            changed = cinder_field("dm_update_changed", 0x18);
    if (flag == kNoField || channel == kNoField || changed == kNoField) {
        vp_log("PinDMs: the DM list's order fields not found on this build");
        return;
    }
    g_flag = flag, g_channel = channel, g_changed = changed;
    g_rebuild = (rebuild_t)reb;
    MH_STATUS st = MH_CreateHook(key, (void*)&key_hook, (void**)&g_key_orig);
    if (st == MH_OK) st = cinder_enable_hook(key);
    if (st == MH_OK) st = MH_CreateHook(upd, (void*)&update_hook, (void**)&g_update_orig);
    if (st == MH_OK) st = cinder_enable_hook(upd);
    vp_log("PinDMs: hooks %s", MH_StatusToString(st));
}
#endif

}  // namespace

static NativePatch reg{"PinDMs", start, true, "hook.dmOrder"};
static NativeHelper h1{"PinDMs", "setPins", set_pins, true};   // Cinder's own state
