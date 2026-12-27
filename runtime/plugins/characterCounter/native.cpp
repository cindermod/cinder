// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// CharacterCounter: Vencord's character counter for the chat input ("123/2000" while the draft is
// not empty). Native, because it runs on every keystroke.
//
// Phoenix (2.0.101321) has its own counter in the composer, shown only in the last 10% of the limit
// or past it (docs/research-text-injection.md, section 2):
//   - counter_state (0xbdc9d4d)(out, count, max) fills the counter's props: +0 kind (1 = show the
//     number, 0 = only the Nitro flair, 2 = no counter), +8 remaining, +0x28 upsell state, +0x30 max,
//     +0x38 count, +0x40 flair.
//     After it, the counter is made visible whenever the draft is not empty.
//   - counter_render (0x670234f)(props) formats the number inline and makes it a SmolStr with
//     SmolStr::new (0xaefc9a9): its first SmolStr::new call is the number. While it runs, that one
//     call gets "count/max" instead.
// Colours stay Phoenix's (red past the limit).
//
// 2.0.101652 inlines counter_state into its caller, counter_props (0x1147b275; 0xbdc9bd1 on
// 2.0.101321)(out, text ptr, text len, max), which counts the draft's UTF-16 units itself and
// writes only kind 2 when there is no counter. There the props hook fills the counter after it,
// counting the units the same way. The props' offsets come from fields.py (char_counter_*: where
// counter_render reads them, the upsell byte where counter_props writes it; the same on both builds).
// 2.0.101989: counter_props 0x11f5ea03 is unchanged; counter_render 0x11f3ca32 is one of six copies
// (the composer's) and takes (props, ..., cx), still with the number as its first SmolStr::new.
//
// Linux (2.0.101989 to 2.0.102204): props and render as above. SmolStr::new is inlined there, so the
// map has char_counter_number(String* out, const i64* left) instead, the render's first call, which
// writes the number's text into a String {capacity, pointer, length} with 19 bytes of room or 20.
// While the render runs, "count/max" is written over it in place.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_state_orig = nullptr, g_render_orig = nullptr, g_props_orig = nullptr;

// fields: char_counter_remaining, _max, _count, _flair, _upsell (offsets into the counter's props)
int64_t g_remaining = 8, g_max = 0x30, g_count = 0x38, g_flair = 0x40, g_upsell = 0x28;


thread_local char t_text[48];
thread_local bool t_armed = false;
thread_local int64_t t_left = 0;   // what is left, as counter_render formats it

bool enabled() { return cinder_plugin_enabled("CharacterCounter", false); }

// Show the number for a draft Phoenix shows no counter for (kind 2), as the near-the-limit
// counter does. With Nitro's limit of 4000 it shows its flair alone (kind 0) from 2001 characters
// to the last tenth: the number comes beside it, the flair and everything else stay.
void fill(uint8_t* out, u64 count, u64 max) {
    if (!out || count == 0 || count > max || *(u64*)out == 1 || *(u64*)out > 2 || !enabled()) return;
    const bool flair = *(u64*)out == 0;
    *(u64*)out = 1;
    *(int64_t*)(out + g_remaining) = (int64_t)(max - count);
    *(u64*)(out + g_max) = max;
    *(u64*)(out + g_count) = count;
    if (flair) return;
    out[g_upsell] = 0xff;   // no Nitro upsell
    out[g_flair] = 0;
}

u64 __fastcall state_hook(ARGS8) {
    u64 r = g_state_orig(PASS8);
    fill((uint8_t*)a1, a2, a3);
    return r;
}

// UTF-16 units of the UTF-8 draft, as Phoenix counts them: a lead byte from 0xf0 is 2, a
// continuation byte 0, any other byte 1.
bool utf16_units(const uint8_t* p, u64 n, u64* out) {
    if (!p || n > (64u << 20)) return false;
    // The count lives inside the guard (core/seh.h): it is not valid after a fault.
    SEH_TRY {
        u64 units = 0;
        for (u64 i = 0; i < n; i++) {
            uint8_t b = p[i];
            units += b < 0x80 ? 1 : b < 0xc0 ? 0 : b < 0xf0 ? 1 : 2;
        }
        *out = units;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall props_hook(ARGS8) {
    u64 r = g_props_orig(PASS8);
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) vp_log("CharacterCounter: counter props (draft %llu bytes, limit %llu, kind %llu)",
                                       (unsigned long long)a3, (unsigned long long)a4, a1 ? (unsigned long long)*(u64*)a1 : 0ull);
    u64 count = 0;
    if (a1 && *(u64*)a1 != 1 && enabled() && utf16_units((const uint8_t*)a2, a3, &count)) fill((uint8_t*)a1, count, a4);
    return r;
}

u64 __fastcall render_hook(ARGS8) {
    const uint8_t* p = (const uint8_t*)a1;
    bool armed = false;
    if (p && *(const u64*)p == 1 && enabled()) {
        snprintf(t_text, sizeof t_text, "%llu/%llu", (unsigned long long)*(const u64*)(p + g_count),
                 (unsigned long long)*(const u64*)(p + g_max));
        t_left = *(const int64_t*)(p + g_remaining);
        t_armed = armed = true;
    }
    u64 r = g_render_orig(PASS8);
    if (armed) t_armed = false;
    return r;
}

// SmolStr::new filter (core/smolstr.h): the counter's number while counter_render runs.
bool smol_filter(const char*, size_t, std::string& out) {
    if (!t_armed) return false;
    t_armed = false;
    out = t_text;
    return true;
}

// char_counter_number(out, left): the counter's number while counter_render runs.
using number_t = u64(__fastcall*)(u64*, const int64_t*);
number_t g_number_orig = nullptr;

u64 __fastcall number_hook(u64* out, const int64_t* left) {
    if (!t_armed) return g_number_orig(out, left);
    t_armed = false;
    const bool counter = left && *left == t_left;
    u64 r = g_number_orig(out, left);
    const size_t n = strlen(t_text);
    // no room (a count and a limit of 10 digits each): Phoenix's own number stays
    if (counter && out && n <= out[0] && out[1]) {
        memcpy((void*)out[1], t_text, n);
        out[2] = n;
    }
    return r;
}

bool hook(const char* name, uint8_t* target, void* detour, void** orig) {
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = cinder_enable_hook(target, name);
    return st == MH_OK;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* state = cinder_symbol_opt("char_counter_state");
    uint8_t* props = state ? nullptr : cinder_symbol_opt("char_counter_props");
    uint8_t* render = cinder_symbol_opt("char_counter_render");
    if ((!state && !props) || !render) { vp_log("CharacterCounter: composer counter not found on this build"); return; }
    int64_t rem = cinder_field("char_counter_remaining", 8), max = cinder_field("char_counter_max", 0x30),
            count = cinder_field("char_counter_count", 0x38), flair = cinder_field("char_counter_flair", 0x40),
            upsell = cinder_field("char_counter_upsell", 0x28);
    if (rem == kNoField || max == kNoField || count == kNoField || flair == kNoField || upsell == kNoField) {
        vp_log("CharacterCounter: composer counter fields not found on this build");
        return;
    }
    g_remaining = rem, g_max = max, g_count = count, g_flair = flair, g_upsell = upsell;
    bool ok = state ? hook("char_counter_state", state, (void*)&state_hook, (void**)&g_state_orig)
                    : hook("char_counter_props", props, (void*)&props_hook, (void**)&g_props_orig);
    // The text swap needs both hooks; without them the counter still shows Phoenix's own number.
    uint8_t* number = cinder_symbol_opt("char_counter_number");
    const bool text = ok && (number ? hook("char_counter_number", number, (void*)&number_hook, (void**)&g_number_orig) : cinder_smolstr_filter(smol_filter));
    if (text) hook("char_counter_render", render, (void*)&render_hook, (void**)&g_render_orig);
    vp_log("CharacterCounter: hooks %s%s", ok ? "on" : "failed", g_render_orig ? "" : " (no count/max text)");
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativePatch reg{"CharacterCounter", start, true};
