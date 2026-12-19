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
// takes effect at the timer's next wake (at most the old timeout). Off again, each timer gets back
// the value Phoenix gave it (kept per timer). Timeout 0 writes 2^40 ms (~35 years): never, without
// wrapping the deadline arithmetic.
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

namespace {

using poll_t = uint64_t(__fastcall*)(uint8_t* self, void* cx);   // Future::poll(Pin<&mut Self>, &mut Context)
poll_t g_poll = nullptr;
int64_t g_off = 0;   // the timeout's offset in the future

constexpr uint64_t kNever = 1ull << 40;

std::atomic<unsigned> g_gen{~0u};
std::atomic<int64_t> g_ms{-1};
// The timers this plugin has written to, by address: Phoenix's own value and the one written last.
// An entry goes when the plugin is turned off; a timer that ended stays until its entry is needed:
// a new timer takes a free entry, else the one polled longest ago (an ended timer is never polled
// again, so a live one is not dropped while fewer than kTimers are alive).
struct Timer {
    uint8_t* self;
    uint64_t orig, written, polled;
};
constexpr int kTimers = 16;
std::mutex g_mu;
Timer g_timers[kTimers] = {};
uint64_t g_polls = 0;

// The plugin's idle timeout in milliseconds (0: never idle), or -1 when the plugin is off.
int64_t timeout_ms() {
    unsigned g = cinder_settings_generation();
    if (g_gen.load(std::memory_order_acquire) == g) return g_ms.load(std::memory_order_relaxed);
    int64_t ms = -1;
    if (cinder_plugin_enabled("CustomIdle", false)) {
        nlohmann::json v = cinder_setting("CustomIdle", "idleTimeout");
        double min = v.is_number() ? v.get<double>() : 10.0;   // Vencord's default
        if (!(min >= 0)) min = 10.0;
        if (min > 1e6) min = 1e6;
        ms = min > 0 ? (int64_t)std::llround(min * 60000.0) : 0;
        if (min > 0 && ms < 1000) ms = 1000;   // a tiny timeout is one second, not "never"
    }
    g_ms.store(ms, std::memory_order_relaxed);
    g_gen.store(g, std::memory_order_release);
    return ms;
}

uint64_t __fastcall poll_hook(uint8_t* self, void* cx) {
    volatile uint64_t* field = (volatile uint64_t*)(self + g_off);
    int64_t ms = timeout_ms();
    {
        std::lock_guard<std::mutex> lk(g_mu);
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
            *field = v;
            t->written = v;
            t->polled = ++g_polls;
        } else if (t) {
            if (t->written && cur == t->written && t->orig) *field = t->orig;   // plugin off: Phoenix's value back
            *t = {};
        }
    }
    return g_poll(self, cx);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("idle_timer_poll");
    int64_t off = cinder_field_opt("idle_timer_ms", kNoField);
    if (!fn || off == kNoField || off < 0 || off > 0x1000 || off % 8) {
        vp_log("CustomIdle: the idle timer not found on this build (%d, %lld)", !!fn, (long long)off);
        return;
    }
    g_off = off;
    MH_STATUS st = MH_CreateHook(fn, (void*)&poll_hook, (void**)&g_poll);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("CustomIdle: idle timer poll hook @ +%#llx (timeout at +%#llx): %s",
           (unsigned long long)(fn - exe), (unsigned long long)off, MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings, the gateway rewrite for timeout 0) is index.ts; this is
// its native side. Portable: the patcher finds the timer from its spawn on each build (2.0.101321,
// 2.0.101652 and 2.0.101989) and checks the poll calls threshold() and compares the elapsed time
// with the field it loads through self.
static NativePatch reg{"CustomIdle", start, true};
