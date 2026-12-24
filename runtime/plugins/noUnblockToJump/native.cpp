// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoUnblockToJump: a jump to a message of someone you blocked or ignored, or of a likely spammer,
// goes to the message instead of opening Phoenix's "unblock to jump" dialog, as Vencord's skips the
// `isBlockedForMessage` test before Discord's modal.
//
// Phoenix (found by the patcher, phxpatch.sym_jump_rejection_for_message; optional: a build without
// it keeps the dialog): jump_rejection_for_message, for_message(out, store, message) -> out, the
// check every jump asks (pins' Jump, both search results views, the inbox, the official messages
// page, and a reply or message link in the chat history). It writes the reason to *out: Blocked or
// Ignored with the author's name, the likely-spammer reason (the name and whether you moderate
// there), or allowed, 0x8000000000000000 in the first qword (the reason enum's niche tag; the
// finder checks the function still writes exactly that). On a reason the caller opens the dialog
// (0xa109e06 on 2.0.101989) instead of navigating; on allowed it navigates.
// While the plugin is on, the hook writes allowed without calling Phoenix's check, as Vencord's
// returns before it (check.h, run by test/nounblocktojump_check_test.cpp). Moderators' "Are you
// sure?" for a likely spammer's message goes too: it is the same reason.
// Nothing else changes: the block or ignore stays, and messages stay hidden as Phoenix hides them.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"
#include "check.h"

namespace {

#if defined(_WIN32) || defined(__linux__)
using check_t = void*(__fastcall*)(void*, void*, void*);
check_t g_orig = nullptr;
std::atomic<bool> g_logged_on{false}, g_logged_off{false};

// The plugin's flag, read again only when the settings change.
bool enabled() {
    static std::atomic<unsigned> gen{~0u};
    static std::atomic<bool> cached{false};
    unsigned g = cinder_settings_generation();
    if (gen.load(std::memory_order_acquire) != g) {
        cached.store(cinder_plugin_enabled("NoUnblockToJump", false), std::memory_order_relaxed);
        gen.store(g, std::memory_order_release);
    }
    return cached.load(std::memory_order_relaxed);
}

// One line per session for each: the hook runs (on or off). Every jump asks the check, a jump to
// anyone's message included, so the line says nothing about which reason Phoenix would have given.
void log_once(std::atomic<bool>& done, const char* text) {
    if (!done.exchange(true)) vp_log("%s", text);
}

void* __fastcall check_hook(void* out, void* store, void* message) {
    bool on = enabled();
    if (on) log_once(g_logged_on, "NoUnblockToJump: jumps answer allowed (first jump this session; logged once)");
    else log_once(g_logged_off, "NoUnblockToJump: off, jumps get Phoenix's answer (logged once)");
    return nutj::answer(on, out, store, message, g_orig);
}

bool start() {
    if (!cinder_exe_base()) return false;
    if (!cinder_symbol_opt("jump_rejection_for_message")) {
        vp_log("NoUnblockToJump: the jump rejection check is not found on this build; jumps keep Phoenix's dialog");
        return false;
    }
    return cinder_hook("jump_rejection_for_message", (void*)&check_hook, (void**)&g_orig);
}
#else
bool start() { vp_log("NoUnblockToJump: off on this platform"); return false; }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Linux: scanner/src/finders/links.rs finds the same check (seen on 2.0.101989 and 2.0.102170).
// Portable: only the mapped check, its arguments and the allowed tag the finder checks it writes.
static NativePatch reg{"NoUnblockToJump", start, true};
