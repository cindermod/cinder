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
// idle; Phoenix itself is active from then on. So to go online when you click the notice's button, Phoenix has to send its
// status once more, and nothing else makes it: while it is active, input calls neither idle_state_set nor sends anything
// (seen live on 2.0.102170). goOnline() asks for it with presence_send, as Phoenix does itself after a RESUMED: the status
// as Phoenix has it at that moment, over the connection of the same account. What is sent is Phoenix's own, so a status you
// picked stays what you picked, and nothing is left waiting that could change a later one.
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>
#include "MinHook.h"
#include "core/js.h"
#include "core/plugins.h"
#include "core/seh.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/thread_name.h"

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

// The account you came back to idle in, for goOnline(): Phoenix's Arc<Client>, held weakly, so signing out ends it as
// always. Each one's weak count goes up once and never down: the last one would have to free the memory, which then stays.
// An address in the list is never another client's for the same reason.
struct Client {
    void* arc = nullptr;
    uint64_t accounts = 0;   // cinder_js_accounts_epoch() when it was seen
};
std::mutex g_client_mu;   // for these two
Client g_client;
std::vector<void*>& g_known = *new std::vector<void*>;

// ArcInner {strong, weak, the client}, as Phoenix's own code counts.
volatile LONG64* counts(void* arc) { return (volatile LONG64*)arc; }

// Arc::downgrade, of a client its caller holds. -1: locked for a moment.
bool hold_weak(void* arc) {
    SEH_TRY {
        volatile LONG64* weak = counts(arc) + 1;
        for (int i = 0; i < 1'000'000; i++) {
            LONG64 n = *weak;
            if (n == -1) { std::this_thread::yield(); continue; }
            if (n <= 0) return false;
            if (InterlockedCompareExchange64(weak, n + 1, n) == n) return true;
        }
        return false;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// Weak::upgrade: false when the client is gone.
bool take(void* arc) {
    SEH_TRY {
        for (;;) {
            LONG64 n = *counts(arc);
            if (n <= 0) return false;
            if (InterlockedCompareExchange64(counts(arc), n + 1, n) == n) return true;
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// False: Phoenix let go of it meanwhile and ours is the last. Ending a client is Phoenix's own code, so it stays then.
bool give_back(void* arc) {
    SEH_TRY {
        for (;;) {
            LONG64 n = *counts(arc);
            if (n <= 1) return false;
            if (InterlockedCompareExchange64(counts(arc), n - 1, n) == n) return true;
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
bool gone(void* arc) {
    SEH_TRY { return *counts(arc) <= 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return true; }
}
void* read_arc(void* const* client) {
    SEH_TRY { return *client; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

// changes: it goes idle or comes back. Else (Phoenix looks at it again) only when none is known for who is signed in now.
void remember(void* const* client, bool changes) {
    void* arc = client ? read_arc(client) : nullptr;
    if (!arc || ((uintptr_t)arc & 7)) return;
    const uint64_t accounts = cinder_js_accounts_epoch();
    std::lock_guard<std::mutex> lk(g_client_mu);
    if (!changes && g_client.arc && g_client.accounts == accounts && !gone(g_client.arc)) return;
    if (std::find(g_known.begin(), g_known.end(), arc) == g_known.end()) {
        if (!hold_weak(arc)) return;
        g_known.push_back(arc);
    }
    g_client = {arc, accounts};
}

// presence.rs's set_idle(out, &client, state, reason): state 1 idle, 0 active again, 2 as it was.
using set_idle_t = void*(__fastcall*)(void* out, void* const* client, uint8_t state, uint8_t reason);
set_idle_t g_set_idle = nullptr;

void* __fastcall set_idle_hook(void* out, void* const* client, uint8_t state, uint8_t reason) {
    remember(client, state != 2);
    return g_set_idle(out, client, state, reason);
}

// presence.rs's send(out, &client, always, late): sends the presence as it is now, or a moment later when there were five in
// 20 seconds (Discord's limit, kept by Phoenix). always: also when it is the one sent last. out: a Result of 0x80 bytes that
// starts with -1 when it went well.
using send_t = void*(__fastcall*)(void* out, void* const* client, uint8_t always, uint8_t late);

uint8_t* presence_send() {
    static uint8_t* const fn = cinder_symbol_opt("presence_send");
    return fn;
}

// Phoenix's answer: -1 fine, -2 it faulted. (An error's memory isn't freed: a small leak, and only without a connection.)
int send_presence(void* const* client) {
    SEH_TRY {
        alignas(16) int32_t out[0x100 / 4] = {};
        ((send_t)presence_send())(out, client, 1, 0);
        return out[0];
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -2; }
}
std::atomic<bool> g_faulted{false};

// A thread of its own: index.ts asks with the plugins' lock held, and the presence passes the plugins on its way out.
DWORD WINAPI go_online(LPVOID p) {
    cinder_thread_name("cinder-idle");
    std::unique_ptr<Client> c((Client*)p);
    if (c->accounts != cinder_js_accounts_epoch() || !take(c->arc)) {
        vp_log("CustomIdle: not going online, the account changed");
        return 0;
    }
    int r = send_presence(&c->arc);
    if (r == -2) g_faulted = true;
    // Without a connection there is an error: signing in again sends the status.
    vp_log("CustomIdle: going online: %s", r == -1 ? "asked Discord to send its status" : r == -2 ? "faulted, off from now on" : "Discord can't send it now");
    if (!give_back(c->arc)) vp_log("CustomIdle: the account was signed out meanwhile");
    return 0;
}

bool ask_online() {
    if (!presence_send() || g_faulted) return false;
    Client c;
    {
        std::lock_guard<std::mutex> lk(g_client_mu);
        c = g_client;
    }
    if (!c.arc || c.accounts != cinder_js_accounts_epoch() || gone(c.arc)) {
        vp_log("CustomIdle: not going online, no account known to do it for");
        return false;
    }
    auto p = std::make_unique<Client>(c);
    HANDLE t = CreateThread(nullptr, 0, go_online, p.get(), 0, nullptr);
    if (!t) return false;
    p.release();
    CloseHandle(t);
    return true;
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
    if (!presence_send()) {
        cinder_symbol_unchecked("presence_send");
        vp_log("CustomIdle: the function that sends the status not found on this build, no \"remain in idle\"");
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
// ... and "remain in idle" only where this is: without presence_send there would be no way back online.
static NativeHelper remain{"CustomIdle", "canRemain", [](const nlohmann::json&) -> nlohmann::json { return idle_state_set() && presence_send(); }, true};
static NativeHelper online{"CustomIdle", "goOnline", [](const nlohmann::json&) -> nlohmann::json { return ask_online(); }, true};
