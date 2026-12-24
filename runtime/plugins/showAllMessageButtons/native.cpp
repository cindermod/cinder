// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ShowAllMessageButtons: always show the message hover bar's extra buttons, as if Shift were held.
//
// Phoenix (2.0.101321): HoverBar::render (0xa11fd35)(props, window, ...) draws the bar. Its extra
// buttons come from a Vec<u8> of kinds in the props (cap +0x18, ptr +0x20, len +0x28; 0 Copy ID,
// 1 Copy Link, 2 Configure, 3 Mark Unread, 4 Bookmark, 5 Pin, 6 Thread, 7 Reply), see
// docs/research-buttons-reactions-emoji.md section 1. props+0x4c != 0 is the delete-only bar.
// Both offsets come from fields.py (hover_bar_extra_kinds: the Vec's pointer, hover_bar_delete_only),
// the same on 2.0.101652 (HoverBar::render 0x7fe0969 there).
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
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
bool cinder_js_message_extra_kinds(std::string& out);   // core/js.cpp

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn8_t = u64(__fastcall*)(ARGS8);
fn8_t g_orig = nullptr;


bool enabled() { return cinder_plugin_enabled("ShowAllMessageButtons", false); }

int64_t g_vec = -1, g_delete_only = -1;   // fields: hover_bar_extra_kinds - 8, hover_bar_delete_only

// Kinds that need no permission: Copy ID, Copy Link, Mark Unread, Reply. Bookmark, Pin and Thread
// come from JS (C.messageExtraKinds: the selected channel's permissions, as the web client decides
// its Shift extras); this list is used while JS has not answered yet.
const uint8_t kSafe[] = {0, 1, 3, 7};

// The kinds JS gave, asked again after 2 s (permissions and the selected channel change). UI thread.
uint8_t g_kinds[8];
size_t g_nkinds = 0;
ULONGLONG g_asked = 0;
std::string g_last;   // the last answer, logged when it changes
const uint8_t* kinds(size_t* n) {
    ULONGLONG now = GetTickCount64();
    if (!g_asked || now - g_asked > 2000) {
        std::string r;
        if (cinder_js_message_extra_kinds(r)) {
            g_asked = now;
            size_t k = 0;
            for (const char* p = r.c_str(); *p && k < 8;) {
                char* end;
                long v = strtol(p, &end, 10);
                if (end == p) break;
                if (v >= 0 && v <= 7) g_kinds[k++] = (uint8_t)v;
                p = *end == ',' ? end + 1 : end;
            }
            if (r != g_last) { g_last = r; vp_log("ShowAllMessageButtons: extra buttons %s", r.c_str()); }
            g_nkinds = k;
        }
    }
    if (g_nkinds) { *n = g_nkinds; return g_kinds; }
    *n = sizeof kSafe;
    return kSafe;
}

bool read_vec(uint8_t* props, u64 v[3]) {
    SEH_TRY { memcpy(v, props + g_vec, 24); return props[g_delete_only] == 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall render_hook(ARGS8) {
    uint8_t* props = (uint8_t*)a1;
    u64 v[3];
    // Only an empty, unallocated list (cap 0) is replaced: the static buffer also has cap 0, so
    // whoever drops the props frees nothing. Phoenix's own list (Shift held) is left as it is.
    if (!props || !enabled() || !read_vec(props, v) || v[0] != 0 || v[2] != 0) return g_orig(PASS8);
    size_t n = 0;
    const uint8_t* list = kinds(&n);
    u64 mine[3] = {0, (u64)list, n};
    memcpy(props + g_vec, mine, 24);
    u64 r = g_orig(PASS8);
    memcpy(props + g_vec, v, 24);
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) vp_log("ShowAllMessageButtons: extra buttons added to the hover bar");
    return r;
}

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* p = cinder_symbol_opt("hover_bar_render");
    if (!p) { vp_log("ShowAllMessageButtons: hover bar not found on this build"); return false; }
    int64_t ptr = cinder_field("hover_bar_extra_kinds", 0x20), del = cinder_field("hover_bar_delete_only", 0x4c);
    if (ptr == kNoField || del == kNoField || ptr < 8 || del < 0) {
        vp_log("ShowAllMessageButtons: hover bar fields not found on this build");
        return false;
    }
    g_vec = ptr - 8;   // RawVec: cap, then the pointer and the length
    g_delete_only = del;
    MH_STATUS st = MH_CreateHook(p, (void*)&render_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(p);
    vp_log("ShowAllMessageButtons: hover bar hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
static NativePatch reg{"ShowAllMessageButtons", start, true};
