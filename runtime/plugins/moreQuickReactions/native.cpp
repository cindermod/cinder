// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// MoreQuickReactions: how many reactions the bar over a message offers comes from the plugin's reactionCount, as Vencord
// swaps Discord's `.slice(0, 3)` for its setting.
//
// Phoenix: quick_reactions_list(out, ..) makes the list of the reactions you use most, at most 42 of them, and ends with
// `.take(3).collect()`. The collect is a function of its own, quick_reactions_take(out, &iter), called from nowhere else;
// the number to take is at iter + 0x20 and the loop also ends with the list, so any number is safe. The list function has
// two callers: the bar's selector, whose call returns to quick_reactions_ret, and the chat's dialog state, which keeps its
// 3. The patcher (phxpatch._quick_reactions) finds all three and checks that offset.
//
// The bar keeps its list until Discord makes it again, so a changed setting can show a little later.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/features.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/hook_batch.h"
#include "core/log.h"
#ifdef _MSC_VER
#include <intrin.h>
#define CALLER() ((uint8_t*)_ReturnAddress())
#else
#define CALLER() ((uint8_t*)__builtin_return_address(0))
#endif

namespace {

using u64 = uint64_t;
using fn4_t = u64(__fastcall*)(u64, u64, u64, u64);
fn4_t g_list = nullptr, g_take = nullptr;
uint8_t* g_ret = nullptr;
thread_local bool t_bar = false;   // the list being made on this thread is the bar's

constexpr u64 kPhoenix = 3, kMax = 42;

u64 wanted() {
    nlohmann::json v = cinder_setting("MoreQuickReactions", "reactionCount");
    double n = v.is_number() ? v.get<double>() : 5.0;   // Vencord's default
    if (!(n >= 0)) return 0;
    return n > (double)kMax ? kMax : (u64)n;
}

u64 __fastcall list_hook(u64 out, u64 a2, u64 a3, u64 a4) {
    bool was = t_bar;
    t_bar = CALLER() == g_ret && cinder_plugin_enabled("MoreQuickReactions", false);
    u64 r = g_list(out, a2, a3, a4);
    t_bar = was;
    return r;
}

u64 __fastcall take_hook(u64 out, u64 iter, u64 a3, u64 a4) {
    if (t_bar && iter) {
        u64* n = (u64*)(iter + 0x20);
        if (*n == kPhoenix) *n = wanted();
    }
    return g_take(out, iter, a3, a4);
}

void start() {
#ifndef _WIN32
    // The patcher finds the list on Windows only (quick_reactions_* are "w" symbols).
    cinder_feature_none();
    vp_log("MoreQuickReactions: Windows only for now, off on this platform");
    return;
#endif
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* list = cinder_symbol_opt("quick_reactions_list");
    uint8_t* take = cinder_symbol_opt("quick_reactions_take");
    g_ret = cinder_symbol_opt("quick_reactions_ret");
    if (!list || !take || !g_ret) {
        vp_log("MoreQuickReactions: quick reactions not found on this build (%d%d%d)", !!list, !!take, !!g_ret);
        return;
    }
    // The count first: without it the other hook would do nothing.
    MH_STATUS st = MH_CreateHook(take, (void*)&take_hook, (void**)&g_take);
    if (st == MH_OK) st = cinder_enable_hook(take);
    if (st == MH_OK) st = MH_CreateHook(list, (void*)&list_hook, (void**)&g_list);
    if (st == MH_OK) st = cinder_enable_hook(list);
    vp_log("MoreQuickReactions: hooks @ +%#llx, +%#llx: %s", (unsigned long long)(list - exe),
           (unsigned long long)(take - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativePatch reg{"MoreQuickReactions", start, true};
