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
// Linux passes the same arguments another way: the helper's f32 in xmm0 and its expanded byte in r8;
// the section's first six in registers, an f32 in xmm0, and seven words on the stack, the toggle
// state in the fourth. The hooks there are typed so, or the f32 would be lost on the way.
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
thread_local bool t_armed = false;

bool enabled() { return cinder_plugin_enabled("AlwaysExpandRoles", false); }

#ifndef __linux__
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
void *const kCount = (void*)&count_hook, *const kSection = (void*)&section_hook;
void **const kCountOrig = (void**)&g_count_orig, **const kSectionOrig = (void**)&g_section_orig;
#else
using lx_count_t = u64 (*)(u64 out, u64 roles, u64 total, u64 visible, float gap, u64 expanded);
using lx_section_t = u64 (*)(u64, u64, u64, u64, u64, u64, float, u64 s1, u64 s2, u64 s3, u64 toggle, u64 s5, u64 s6, u64 s7);
lx_count_t g_lx_count = nullptr;
lx_section_t g_lx_section = nullptr;

u64 lx_count_hook(u64 out, u64 roles, u64 total, u64 visible, float gap, u64 expanded) {
    if (enabled() && (expanded & 0xff) <= 1) {
        expanded ^= 1;
        t_armed = true;
    }
    return g_lx_count(out, roles, total, visible, gap, expanded);
}

u64 lx_section_hook(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, float gap, u64 s1, u64 s2, u64 s3, u64 toggle, u64 s5, u64 s6, u64 s7) {
    if (t_armed) {
        t_armed = false;
        if ((toggle & 0xff) <= 1) toggle ^= 1;
    }
    return g_lx_section(a1, a2, a3, a4, a5, a6, gap, s1, s2, s3, toggle, s5, s6, s7);
}
void *const kCount = (void*)&lx_count_hook, *const kSection = (void*)&lx_section_hook;
void **const kCountOrig = (void**)&g_lx_count, **const kSectionOrig = (void**)&g_lx_section;
#endif

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* count = cinder_symbol_opt("profile_roles_count");
    uint8_t* section = cinder_symbol_opt("profile_roles_section");
    if (!count || !section) { vp_log("AlwaysExpandRoles: profile roles not found on this build"); return; }
    // The section hook first, so the helper never arms a flag nobody clears; in the start's batch
    // the two go in together or not at all.
    HookUnit unit;
    MH_STATUS st = MH_CreateHook(section, kSection, kSectionOrig);
    if (st == MH_OK) st = cinder_enable_hook(section);
    if (st == MH_OK) st = MH_CreateHook(count, kCount, kCountOrig);
    if (st == MH_OK) st = cinder_enable_hook(count);
    vp_log("AlwaysExpandRoles: hooks %s", MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Portable: only the two functions' arguments. Compared on 2.0.101652: the count helper still takes
// the expanded byte as its 6th argument, the section the toggle byte as its 10th; the same on
// 2.0.101989 (count 0x8f7e51d, section 0x116921c).
static NativePatch reg{"AlwaysExpandRoles", start, true};
