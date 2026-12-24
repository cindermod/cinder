// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// AlwaysExpandRoles: profile role lists start expanded, with a working "Collapse Roles" button, as
// Vencord's (it defaults the expanded state to true).
//
// Phoenix (2.0.101321), docs/research-timestamps-crown-roles.md section 2: the profile card keeps an
// "expanded" byte (initially 0) and passes it to
//   - the role-count helper (0xcb11fce)(out, roles, total, visible, f32, u8 expanded): shown =
//     expanded ? total : visible;
//   - right after, the roles section (0x12033fd), 10th argument: the toggle state (0 "View All
//     Roles", 1 "Collapse Roles", 2 no button). A click flips the byte.
// The plugin inverts the byte's meaning in both places: 0 shows every role with "Collapse Roles".
// The helper arms a thread-local flag so only the section call that follows it is changed.
//
// Linux passes the f32 of both in xmm0, not in a word's place: the byte is the helper's 5th word
// there, and still the section's 10th. The scanner checks both (scanner/src/finders/lists.rs).
#include <windows.h>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
#ifdef __linux__
using count_t = u64 (*)(u64 out, u64 roles, u64 total, u64 visible, u64 expanded, float f);
using section_t = u64 (*)(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 toggle, u64 a11, u64 a12, u64 a13, float f);
count_t g_count_orig = nullptr;
section_t g_section_orig = nullptr;
#else
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
// The section takes 13 (2.0.101321 to 2.0.102154): with 12 the last one only arrived where the
// compiler made the call a jump. 16 leaves room (phxpatch.HOOK_ARGS refuses a section with more).
#define ARGS16 ARGS12, u64 a13, u64 a14, u64 a15, u64 a16
#define PASS16 PASS12, a13, a14, a15, a16
using count_t = u64(__fastcall*)(ARGS12);
using section_t = u64(__fastcall*)(ARGS16);
count_t g_count_orig = nullptr;
section_t g_section_orig = nullptr;
#endif
thread_local bool t_armed = false;


bool enabled() { return cinder_plugin_enabled("AlwaysExpandRoles", false); }

#ifdef __linux__
u64 count_hook(u64 out, u64 roles, u64 total, u64 visible, u64 expanded, float f) {
    if (enabled() && (expanded & 0xff) <= 1) {
        expanded = (expanded & 0xff) ^ 1;
        t_armed = true;
    }
    return g_count_orig(out, roles, total, visible, expanded, f);
}

u64 section_hook(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 toggle, u64 a11, u64 a12, u64 a13, float f) {
    if (t_armed) {
        t_armed = false;
        if ((toggle & 0xff) <= 1) toggle ^= 1;
    }
    return g_section_orig(a1, a2, a3, a4, a5, a6, a7, a8, a9, toggle, a11, a12, a13, f);
}
#else
// Note: a5 is an f32 passed on the stack; as a u64 slot it is forwarded unchanged.
u64 __fastcall count_hook(ARGS12) {
    if (enabled() && (a6 & 0xff) <= 1) {
        a6 ^= 1;
        t_armed = true;
    }
    return g_count_orig(PASS12);
}

u64 __fastcall section_hook(ARGS16) {
    if (t_armed) {
        t_armed = false;
        if ((a10 & 0xff) <= 1) a10 ^= 1;
    }
    return g_section_orig(PASS16);
}
#endif

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* count = cinder_symbol_opt("profile_roles_count");
    uint8_t* section = cinder_symbol_opt("profile_roles_section");
    if (!count || !section) { vp_log("AlwaysExpandRoles: profile roles not found on this build"); return false; }
    // The section hook first, so the helper never arms a flag nobody clears; in the start's batch
    // the two go in together or not at all.
    HookUnit unit;
    MH_STATUS st = MH_CreateHook(section, (void*)&section_hook, (void**)&g_section_orig);
    if (st == MH_OK) st = cinder_enable_hook(section);
    if (st == MH_OK) st = MH_CreateHook(count, (void*)&count_hook, (void**)&g_count_orig);
    if (st == MH_OK) st = cinder_enable_hook(count);
    vp_log("AlwaysExpandRoles: hooks %s", MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Portable: only the two functions' arguments. Compared on 2.0.101652: the count helper still takes
// the expanded byte as its 6th argument, the section the toggle byte as its 10th; the same on
// 2.0.101989 (count 0x8f7e51d, section 0x116921c).
static NativePatch reg{"AlwaysExpandRoles", start, true};
