// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoPendingCount: the badges stop counting incoming friend requests and message requests, as
// Vencord's patches of getPendingCount() and getMessageRequestsCount() (return 0).
//
// Phoenix (2.0.101989), each (store), found by phxpatch._pending_counts:
//   - pending_friends_row (0xcb8f8b0) -> u32: the incoming friend request count (two store
//     counts added). The DM list's Friends row shows it as its badge.
//   - pending_home_total (0xccecba0) -> u32: that count plus the message request count. Two
//     store observers read it; which badge they draw is for the live check.
//   - message_requests_count (0xcbc2280) -> (requests, spam) in rax:rdx. The Message Requests
//     row shows when requests + spam > 0 and badges requests. Hooked for the badge's call alone
//     (message_requests_badge_ret, 0x15be3b0 on 2.0.102170; maps from before it lack that): the
//     row still shows and the page keeps its numbers.
// While the plugin is on, the Friends row answers 0 and the total leaves out the hidden counts
// (clamped at 0). Not covered yet: the other place Phoenix adds the friend
// request count (0xcce8fc0, rax:rdx too) and the Nitro offers count.
// Linux (2.0.101989 to 2.0.102204; scanner/src/finders/pending.rs) has the same three functions, with the
// same answers in the same registers, and the same call for the badge.
// Phoenix redraws a badge when its store changes, so a settings change shows from then on.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/prehook.h"
#include "core/settings.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
using count_t = u64(__fastcall*)(u64, u64, u64, u64);
count_t g_row_orig = nullptr, g_total_orig = nullptr, g_requests = nullptr;

constexpr const char* kPlugin = "NoPendingCount";

// Compared instruction by instruction on these three, with the Message Requests row.
constexpr const char* kLinuxBuilds[] = {
    "linux-e2779f8468c8",   // 2.0.101989
    "linux-3c7b1c35f689",   // 2.0.102170
    "linux-7d70c30ec215",   // 2.0.102204
};

// The two settings the hooks use, re-read only when the settings change (the badges are drawn
// often). Unset or not a boolean: Vencord's default, hidden.
std::atomic<unsigned> g_gen{~0u};
std::atomic<bool> g_hide_friends{true}, g_hide_requests{true};

bool flag(const char* key) {
    nlohmann::json v = cinder_setting(kPlugin, key);
    return v.is_boolean() ? v.get<bool>() : true;
}

void refresh() {
    unsigned gen = cinder_settings_generation();
    if (g_gen.load(std::memory_order_acquire) == gen) return;
    g_hide_friends.store(flag("hideFriendRequestsCount"), std::memory_order_relaxed);
    g_hide_requests.store(flag("hideMessageRequestsCount"), std::memory_order_relaxed);
    g_gen.store(gen, std::memory_order_release);
}

bool enabled() { return cinder_plugin_enabled(kPlugin, false); }

u64 __fastcall row_hook(u64 store, u64 a2, u64 a3, u64 a4) {
    if (!enabled()) return g_row_orig(store, a2, a3, a4);
    refresh();
    return g_hide_friends.load(std::memory_order_relaxed) ? 0 : g_row_orig(store, a2, a3, a4);
}

// Phoenix's total less the parts this hides, each asked of the same store: the friend request
// count from the Friends row getter's original, the message requests from the low half of the
// getter's rax (what the total adds). Clamped at 0.
u64 __fastcall total_hook(u64 store, u64 a2, u64 a3, u64 a4) {
    u64 total = (uint32_t)g_total_orig(store, a2, a3, a4);
    if (!enabled()) return total;
    refresh();
    u64 hidden = 0;
    if (g_hide_friends.load(std::memory_order_relaxed)) hidden += (uint32_t)g_row_orig(store, a2, a3, a4);
    if (g_hide_requests.load(std::memory_order_relaxed)) hidden += (uint32_t)g_requests(store, 0, 0, 0);
    return total > hidden ? total - hidden : 0;
}

// The Message Requests row's badge, which reads the low register only.
u64 __fastcall badge_hook(u64 store, u64 a2, u64 a3, u64 a4) {
    if (!enabled()) return g_requests(store, a2, a3, a4);
    refresh();
    return g_hide_requests.load(std::memory_order_relaxed) ? 0 : g_requests(store, a2, a3, a4);
}

// On its own: without it the two others still work.
void hook_badge(uint8_t* requests) {
    uint8_t* ret = cinder_symbol_opt("message_requests_badge_ret");
    void* stub = ret ? make_return_stub((void*)&badge_hook, ret, (void**)&g_requests) : nullptr;
    if (!stub) { vp_log("NoPendingCount: the Message Requests badge not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(requests, stub, (void**)&g_requests);
    if (st == MH_OK && (st = cinder_enable_hook(requests, "message_requests_count")) != MH_OK) {
        MH_RemoveHook(requests);
        g_requests = (count_t)requests;
    }
    vp_log("NoPendingCount: Message Requests badge hook %s", MH_StatusToString(st));
}

void start() {
    const char* build = cinder_build();
    if (!cinder_build_compared(kLinuxBuilds)) { vp_log("NoPendingCount: off, the badge counts were not compared on %s", *build ? build : "this build"); return; }
    uint8_t* row = cinder_symbol_opt("pending_friends_row");
    uint8_t* total = cinder_symbol_opt("pending_home_total");
    uint8_t* requests = cinder_symbol_opt("message_requests_count");
    if (!row || !total || !requests || row == total || row == requests || total == requests) {
        vp_log("NoPendingCount: badge counts not found on this build");
        return;
    }
    g_requests = (count_t)requests;
    // Both hooks or none: the total's hook calls the Friends row's original.
    uint8_t* badge = nullptr;
    {
        HookUnit unit;   // (also when one can't be written in the start's batch)
        MH_STATUS st = MH_CreateHook(row, (void*)&row_hook, (void**)&g_row_orig);
        bool made_row = st == MH_OK, made_total = false;
        if (st == MH_OK) { st = MH_CreateHook(total, (void*)&total_hook, (void**)&g_total_orig); made_total = st == MH_OK; }
        if (st == MH_OK) st = cinder_enable_hook(row);
        if (st == MH_OK) st = cinder_enable_hook(total);
        if (st != MH_OK) {
            if (made_total) MH_RemoveHook(total);   // (disables it first when enabled)
            if (made_row) MH_RemoveHook(row);
        }
        vp_log("NoPendingCount: hooks %s", MH_StatusToString(st));
        if (st == MH_OK) badge = requests;
    }
    if (badge) hook_badge(badge);
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Registered as portable so it starts off the baseline build, but start() only hooks on the
// builds in core/compared_builds.h and kLinuxBuilds (it reads no struct offsets).
static NativePatch reg{"NoPendingCount", start, true};
