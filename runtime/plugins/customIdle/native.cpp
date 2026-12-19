// CustomIdle: the time before Discord goes idle comes from the plugin's idleTimeout (minutes, 0 =
// never), as Vencord swaps Discord's 10 minutes (`Date.now() - lastActive > 6e5`) for its setting
// and leaves the AFK timeout alone.
//
// Phoenix: libdiscord's presence update (client ops/presence.rs) spawns an idle timer future that
// holds the idle timeout in milliseconds, a fixed 10 minutes (600000). Each time the future is
// polled it reads that field, compares the time since the last input with it (state idle or
// active, behind status "idle") and sleeps until the earlier of the idle deadline and the AFK one
// (threshold(): the AFK timeout, capped at 10 minutes, which also decides when push notifications
// go to mobile; left alone here). The patcher (phxpatch._idle_timer) finds the future's poll
// (idle_timer_poll: 0xb37be20 on 2.0.101321, 0xc484720 on 2.0.101652, 0xc4f03e0 on 2.0.101989)
// and the field's offset in it (field idle_timer_ms: 0, 0, 0x20) from the spawn, and fails closed
// unless every spawn of that future agrees. Before each poll, while the plugin is on, the field
// gets the plugin's timeout, so the comparison and the sleep of that same poll use it; a changed
// setting takes effect at the timer's next wake (at most the old timeout). Off again, the field
// gets Phoenix's own value back. Timeout 0 writes 2^40 ms (~35 years): never, without wrapping
// the deadline arithmetic.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <cstdint>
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
std::atomic<uint64_t> g_written{0};   // the value last written into a timer (0: none yet)
std::atomic<uint64_t> g_orig{0};      // Phoenix's own value, as last seen in a timer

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
    uint64_t cur = *field, written = g_written.load(std::memory_order_relaxed);
    if (written == 0 || cur != written) g_orig.store(cur, std::memory_order_relaxed);   // Phoenix's value
    int64_t ms = timeout_ms();
    if (ms >= 0) {
        uint64_t v = ms ? (uint64_t)ms : kNever;
        *field = v;
        g_written.store(v, std::memory_order_relaxed);
    } else if (written != 0 && cur == written) {
        uint64_t orig = g_orig.load(std::memory_order_relaxed);
        if (orig) *field = orig;   // plugin off again: Phoenix's value back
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
// 2.0.101652 and 2.0.101989) and checks the poll calls threshold() and reads the field.
static NativePatch reg{"CustomIdle", start, true};
