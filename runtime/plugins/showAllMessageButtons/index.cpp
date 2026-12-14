// ShowAllMessageButtons: always show the message hover bar's extra buttons, as if Shift were held.
//
// Phoenix (2.0.101321): HoverBar::render (0xa11fd35)(props, window, ...) draws the bar. Its extra
// buttons come from a Vec<u8> of kinds in the props (cap +0x18, ptr +0x20, len +0x28; 0 Copy ID,
// 1 Copy Link, 2 Configure, 3 Mark Unread, 4 Bookmark, 5 Pin, 6 Thread, 7 Reply), see
// docs/research-buttons-reactions-emoji.md section 1. props+0x4c != 0 is the delete-only bar.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_orig = nullptr;

constexpr uintptr_t kRenderRva = 0xa11fd35;
const uint8_t kRenderHead[32] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x08,
                                 0x01,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x85,0x80,0x00};

bool enabled() { return cinder_plugin_enabled("ShowAllMessageButtons", false); }

// Kinds that need no permission: Copy ID, Copy Link, Mark Unread, Reply. Pin, Thread and Bookmark
// depend on permissions and state Phoenix checks where it builds the list, so they are left to it.
const uint8_t kSafe[] = {0, 1, 3, 7};

bool read_vec(uint8_t* props, u64 v[3]) {
    __try { memcpy(v, props + 0x18, 24); return props[0x4c] == 0; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall render_hook(ARGS8) {
    uint8_t* props = (uint8_t*)a1;
    u64 v[3];
    // Only an empty, unallocated list (cap 0) is replaced: the static buffer also has cap 0, so
    // whoever drops the props frees nothing. Phoenix's own list (Shift held) is left as it is.
    if (!props || !enabled() || !read_vec(props, v) || v[0] != 0 || v[2] != 0) return g_orig(PASS8);
    u64 mine[3] = {0, (u64)kSafe, sizeof kSafe};
    memcpy(props + 0x18, mine, 24);
    u64 r = g_orig(PASS8);
    memcpy(props + 0x18, v, 24);
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) vp_log("ShowAllMessageButtons: extra buttons added to the hover bar");
    return r;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* p = cinder_symbol_opt("hover_bar_render");
    if (!p && memcmp(exe + kRenderRva, kRenderHead, 32) == 0) p = exe + kRenderRva;
    if (!p) { vp_log("ShowAllMessageButtons: hover bar not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(p, (void*)&render_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(p);
    vp_log("ShowAllMessageButtons: hover bar hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
}

}  // namespace

const PluginDef& plugin_showAllMessageButtons() {
    static const PluginDef def = {
        .name = "ShowAllMessageButtons",
        .description = "Always show all message buttons no matter if you are holding the shift key or not.",
        .authors = {"Nuckyz"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
