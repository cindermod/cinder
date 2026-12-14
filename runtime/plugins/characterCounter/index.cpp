// CharacterCounter: Vencord's character counter for the chat input ("123/2000" while the draft is
// not empty). Native, because it runs on every keystroke.
//
// Phoenix (2.0.101321) has its own counter in the composer, shown only in the last 10% of the limit
// or past it (docs/research-text-injection.md, section 2):
//   - counter_state (0xbdc9d4d)(out, count, max) fills the counter's props: +0 kind (1 = show the
//     number, 2 = no counter), +8 remaining, +0x28 upsell state, +0x30 max, +0x38 count, +0x40 flair.
//     After it, the counter is made visible whenever the draft is not empty.
//   - counter_render (0x670234f)(props) formats the number inline and makes it a SmolStr with
//     SmolStr::new (0xaefc9a9): its first SmolStr::new call is the number. While it runs, that one
//     call gets "count/max" instead.
// Colours stay Phoenix's (red past the limit).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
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
fn8_t g_state_orig = nullptr, g_render_orig = nullptr, g_smol_orig = nullptr;

struct Fn { const char* sym; uintptr_t rva; uint8_t head[32]; };
const Fn kState = {"char_counter_state", 0xbdc9d4d,
    {0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x38,0x4c,0x89,0xc3,0x48,0x89,0xd7,0x48,0x89,0xce,0x4c,0x8d,0x74,0x24,0x20,0x4c,0x89,0xf1,0xe8,0x5c,0xe0,0x00,0x00,0x49}};
const Fn kRender = {"char_counter_render", 0x670234f,
    {0x55,0x41,0x57,0x41,0x56,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x00,0x01,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x45,0x78,0xfe,0xff,0xff}};
const Fn kSmolNew = {"smolstr_new", 0xaefc9a9,
    {0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x83,0xec,0x40,0x4c,0x89,0xc7,0x48,0x89,0xd3,0x48,0x89,0xce,0x4c,0x8d,0x74,0x24,0x28,0x4c,0x89,0xf1,0xe8,0xb6,0xfe,0xff}};

thread_local char t_text[48];
thread_local bool t_armed = false;

bool enabled() { return cinder_plugin_enabled("CharacterCounter", false); }

u64 __fastcall state_hook(ARGS8) {
    u64 r = g_state_orig(PASS8);
    uint8_t* out = (uint8_t*)a1;
    u64 count = a2, max = a3;
    if (out && count > 0 && count <= max && *(u64*)out == 2 && enabled()) {
        *(u64*)out = 1;
        *(int64_t*)(out + 8) = (int64_t)(max - count);
        out[0x28] = 0xff;
        *(u64*)(out + 0x30) = max;
        *(u64*)(out + 0x38) = count;
        out[0x40] = 0;
    }
    return r;
}

u64 __fastcall render_hook(ARGS8) {
    const uint8_t* p = (const uint8_t*)a1;
    bool armed = false;
    if (p && *(const u64*)p == 1 && enabled()) {
        snprintf(t_text, sizeof t_text, "%llu/%llu", (unsigned long long)*(const u64*)(p + 0x38),
                 (unsigned long long)*(const u64*)(p + 0x30));
        t_armed = armed = true;
    }
    u64 r = g_render_orig(PASS8);
    if (armed) t_armed = false;
    return r;
}

// SmolStr::new(out, ptr, len): the counter's number while counter_render runs.
u64 __fastcall smol_hook(ARGS8) {
    if (t_armed) {
        t_armed = false;
        return g_smol_orig(a1, (u64)t_text, strlen(t_text), a4, a5, a6, a7, a8);
    }
    return g_smol_orig(PASS8);
}

uint8_t* find(uint8_t* exe, const Fn& f) {
    uint8_t* p = cinder_symbol_opt(f.sym);
    if (!p && memcmp(exe + f.rva, f.head, 32) == 0) p = exe + f.rva;
    return p;
}

bool hook(uint8_t* target, void* detour, void** orig) {
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    return st == MH_OK;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* state = find(exe, kState);
    uint8_t* render = find(exe, kRender);
    uint8_t* smol = find(exe, kSmolNew);
    if (!state || !render || !smol) { vp_log("CharacterCounter: composer counter not found on this build"); return; }
    bool ok = hook(state, (void*)&state_hook, (void**)&g_state_orig);
    // The text swap needs both hooks; without them the counter still shows Phoenix's own number.
    if (ok && hook(smol, (void*)&smol_hook, (void**)&g_smol_orig)) hook(render, (void*)&render_hook, (void**)&g_render_orig);
    vp_log("CharacterCounter: hooks %s%s", ok ? "on" : "failed", g_render_orig ? "" : " (no count/max text)");
}

}  // namespace

const PluginDef& plugin_characterCounter() {
    static const PluginDef def = {
        .name = "CharacterCounter",
        .description = "Adds a character counter to the chat input",
        .authors = {"thororen", "creations"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
