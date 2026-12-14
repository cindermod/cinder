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
#include <windows.h>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);
fn_t g_count_orig = nullptr, g_section_orig = nullptr;
thread_local bool t_armed = false;

struct Fn { const char* sym; uintptr_t rva; uint8_t head[32]; };
const Fn kCount = {"profile_roles_count", 0xcb11fce,
    {0x56,0x57,0x53,0x48,0x81,0xec,0x80,0x00,0x00,0x00,0x48,0x89,0xce,0x8a,0x84,0x24,0xc8,0x00,0x00,0x00,0xf3,0x0f,0x10,0x84,0x24,0xc0,0x00,0x00,0x00,0x48,0x8d,0x4c}};
const Fn kSection = {"profile_roles_section", 0x12033fd,
    {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0xf8,0x06,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x85,0x70,0x06}};

bool enabled() { return cinder_plugin_enabled("AlwaysExpandRoles", false); }

// Note: a5 is an f32 passed on the stack; as a u64 slot it is forwarded unchanged.
u64 __fastcall count_hook(ARGS12) {
    if (enabled() && (a6 & 0xff) <= 1) {
        a6 ^= 1;
        t_armed = true;
    }
    return g_count_orig(PASS12);
}

u64 __fastcall section_hook(ARGS12) {
    if (t_armed) {
        t_armed = false;
        if ((a10 & 0xff) <= 1) a10 ^= 1;
    }
    return g_section_orig(PASS12);
}

uint8_t* find(uint8_t* exe, const Fn& f) {
    uint8_t* p = cinder_symbol_opt(f.sym);
    if (!p && memcmp(exe + f.rva, f.head, 32) == 0) p = exe + f.rva;
    return p;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* count = find(exe, kCount);
    uint8_t* section = find(exe, kSection);
    if (!count || !section) { vp_log("AlwaysExpandRoles: profile roles not found on this build"); return; }
    // The section hook first, so the helper never arms a flag nobody clears.
    MH_STATUS st = MH_CreateHook(section, (void*)&section_hook, (void**)&g_section_orig);
    if (st == MH_OK) st = MH_EnableHook(section);
    if (st == MH_OK) st = MH_CreateHook(count, (void*)&count_hook, (void**)&g_count_orig);
    if (st == MH_OK) st = MH_EnableHook(count);
    vp_log("AlwaysExpandRoles: hooks %s", MH_StatusToString(st));
}

}  // namespace

const PluginDef& plugin_alwaysExpandRoles() {
    static const PluginDef def = {
        .name = "AlwaysExpandRoles",
        .description = "Always expands the role list in profile popouts",
        .authors = {"surgedevs"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
