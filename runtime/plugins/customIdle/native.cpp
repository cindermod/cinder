// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// CustomIdle: the time before Discord goes idle comes from the plugin's idleTimeout (minutes, 0 =
// never), as Vencord swaps Discord's 10 minutes (`Date.now() - lastActive > 6e5`) for its setting.
//
// Phoenix: libdiscord's presence update (client ops/presence.rs) spawns an idle timer future that
// holds the idle timeout in milliseconds, a fixed 10 minutes (600000). Each time the future is
// polled it reads that field, compares the time since the last input with it (state idle or
// active, behind status "idle") and sleeps until the earlier of the idle deadline and the AFK one
// (threshold(): the AFK timeout, capped at 10 minutes; not hooked here). Phoenix makes idle imply
// AFK, so a timeout shorter than the AFK timeout also starts push notifications to mobile at the
// idle time; a longer one leaves the AFK timeout as it was. The patcher (phxpatch._idle_timer)
// finds the future's poll (idle_timer_poll: 0xb37be20 on 2.0.101321, 0xc484720 on 2.0.101652,
// 0xc4f03e0 on 2.0.101989) and the field's offset in it (field idle_timer_ms: 0, 0, 0x20) from the
// spawn, and fails closed unless every spawn of that future agrees and the poll compares the
// elapsed time with that field. Before each poll, while the plugin is on, the field gets the
// plugin's timeout, so the comparison and the sleep of that same poll use it; a changed setting
// takes effect at the timer's next wake (while you are active that is at most the AFK timeout, so
// at most 10 minutes). Off again, each timer gets back the value Phoenix gave it (kept per timer) at
// its next wake. Timeout 0 writes 2^40 ms (~35 years): never, without wrapping the deadline
// arithmetic. Any other is at least a minute: each change between idle and active is a presence
// update, and Discord limits how many a client may send.
//
// "Remain in idle" (index.ts): when you come back, Phoenix sends one presence with "online", which index.ts changes to
// idle; Phoenix itself is active from then on and sends no other until something in it changes. So to go online when you
// click the notice's button, Phoenix has to send one more: goOnline() makes the next input count as "gone idle"
// (idle_state_set with state 1 in place of 0), which sends idle, and the input after that as coming back, which sends
// online. Phoenix looks at input at most every 5 seconds while it is active, so that is how long it can take.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <mutex>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using poll_t = uint64_t(__fastcall*)(uint8_t* self, void* cx);   // Future::poll(Pin<&mut Self>, &mut Context)
poll_t g_poll = nullptr;
int64_t g_off = 0;   // the timeout's offset in the future

constexpr uint64_t kNever = 1ull << 40;

// The timers this plugin has written to, by address: Phoenix's own value and the one written last.
// An entry goes when the plugin is turned off; a timer that ended stays until its entry is needed:
// a new timer takes a free entry, else the one polled longest ago (an ended timer is never polled
// again, so a live one is not dropped while fewer than kTimers are alive).
struct Timer {
    uint8_t* self;
    uint64_t orig, written, polled;
};
constexpr int kTimers = 16;
std::mutex g_mu;   // for everything below
unsigned g_gen = ~0u;
int64_t g_ms = -1;
Timer g_timers[kTimers] = {};
uint64_t g_polls = 0;

// The plugin's idle timeout in milliseconds (0: never idle), or -1 when the plugin is off. With g_mu.
int64_t timeout_ms() {
    unsigned g = cinder_settings_generation();
    if (g_gen == g) return g_ms;
    int64_t ms = -1;
    if (cinder_plugin_enabled("CustomIdle", false)) {
        nlohmann::json v = cinder_setting("CustomIdle", "idleTimeout");
        double min = v.is_number() ? v.get<double>() : 10.0;   // Vencord's default
        if (!(min >= 0)) min = 10.0;
        if (min > 1e6) min = 1e6;
        if (min > 0 && min < 1) min = 1;   // a tiny timeout is a minute, not "never"
        ms = (int64_t)std::llround(min * 60000.0);
    }
    g_ms = ms;
    g_gen = g;
    return ms;
}

uint64_t __fastcall poll_hook(uint8_t* self, void* cx) {
    volatile uint64_t* field = (volatile uint64_t*)(self + g_off);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        int64_t ms = timeout_ms();
        Timer* t = nullptr;
        for (Timer& e : g_timers) if (e.self == self) t = &e;
        uint64_t cur = *field;
        if (!t && ms >= 0) {
            t = &g_timers[0];
            for (Timer& e : g_timers) {
                if (!e.self) { t = &e; break; }
                if (e.polled < t->polled) t = &e;
            }
            *t = {self, cur, 0, 0};
        } else if (t && cur != t->written) {
            t->orig = cur;   // Phoenix's value (Phoenix wrote it, or a new timer at this address)
        }
        if (ms >= 0) {
            uint64_t v = ms ? (uint64_t)ms : kNever;
            if (v != t->written) vp_log("CustomIdle: idle after %llu ms (Phoenix: %llu)", (unsigned long long)v, (unsigned long long)t->orig);
            *field = v;
            t->written = v;
            t->polled = ++g_polls;
        } else if (t) {
            if (t->written && cur == t->written && t->orig) *field = t->orig;   // plugin off: Phoenix's value back
            vp_log("CustomIdle: off, idle after Phoenix's %llu ms", (unsigned long long)*field);
            *t = {};
        }
    }
    return g_poll(self, cx);
}

// presence.rs's set_idle(out, &client, state, reason): state 1 idle, 0 active again, 2 as it was; input comes with reason 1.
using set_idle_t = void*(__fastcall*)(void* out, void* client, uint8_t state, uint8_t reason);
set_idle_t g_set_idle = nullptr;
std::atomic<bool> g_go_online{false};

void* __fastcall set_idle_hook(void* out, void* client, uint8_t state, uint8_t reason) {
    if (state == 0 && reason == 1 && g_go_online.exchange(false)) {
        vp_log("CustomIdle: going online");
        state = 1;
    }
    return g_set_idle(out, client, state, reason);
}

// Looked up once, like the timer below.
uint8_t* idle_state_set() {
    static uint8_t* const fn = cinder_symbol_opt("idle_state_set");
    return fn;
}

// The idle timer of this build: its poll (null when not found) and the timeout's offset. Looked up
// once, from the symbol map: index.ts asks before start() has run, and once hooked the poll's first
// bytes no longer match the map.
struct Found {
    uint8_t* poll;
    int64_t off;
};
const Found& idle_timer() {
    static const Found found = [] {
        Found f{cinder_symbol_opt("idle_timer_poll"), cinder_field_opt("idle_timer_ms", kNoField)};
        if (f.off < 0 || f.off > 0x1000 || f.off % 8) f.poll = nullptr;   // (kNoField is negative)
        return f;
    }();
    return found;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    if (uint8_t* set = idle_state_set()) {
        MH_STATUS st = MH_CreateHook(set, (void*)&set_idle_hook, (void**)&g_set_idle);
        if (st == MH_OK) st = cinder_enable_hook(set, "idle_state_set");
        vp_log("CustomIdle: idle state hook @ +%#llx: %s", (unsigned long long)(set - exe), MH_StatusToString(st));
    } else {
        cinder_symbol_unchecked("idle_state_set");
        vp_log("CustomIdle: the idle state's function not found on this build, no \"remain in idle\"");
    }
    auto [fn, off] = idle_timer();
    if (!fn) {
        cinder_symbol_unchecked("idle_timer_poll");   // (looked up once, maybe before: said again for core/features.h)
        vp_log("CustomIdle: the idle timer not found on this build (%lld)", (long long)off);
        return;
    }
    g_off = off;
    MH_STATUS st = MH_CreateHook(fn, (void*)&poll_hook, (void**)&g_poll);
    if (st == MH_OK) st = cinder_enable_hook(fn, "idle_timer_poll");
    vp_log("CustomIdle: idle timer poll hook @ +%#llx (timeout at +%#llx): %s",
           (unsigned long long)(fn - exe), (unsigned long long)off, MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings, the gateway rewrite for timeout 0) is index.ts; this is
// its native side. Portable: the patcher finds the timer from its spawn on each build (2.0.101321,
// 2.0.101652 and 2.0.101989) and checks the poll calls threshold() and compares the elapsed time
// with the field it loads through self.
static NativePatch reg{"CustomIdle", start, true};
// index.ts offers other timeouts than 0 only where this is true.
static NativeHelper found{"CustomIdle", "timerFound", [](const nlohmann::json&) -> nlohmann::json { return idle_timer().poll != nullptr; }, true};
// ... and "remain in idle" only where this is.
static NativeHelper remain{"CustomIdle", "canRemain", [](const nlohmann::json&) -> nlohmann::json { return idle_state_set() != nullptr; }, true};
static NativeHelper online{"CustomIdle", "goOnline", [](const nlohmann::json&) -> nlohmann::json { g_go_online = g_set_idle != nullptr; return g_set_idle != nullptr; }, true};
