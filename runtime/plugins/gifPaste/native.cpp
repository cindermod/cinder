// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// GifPaste: picking a GIF in the GIF picker puts its link in the message box instead of sending it.
//
// Phoenix (2.0.101989): the chat pane's handler for a picked GIF (0x615c592, the symbol
// gif_picker_chat_pick) is handler(self, url, _, _, insert: bool, window, cx). pick_gif passes
// Shift as `insert` (bit 16 of the click's modifiers). With it clear, the handler calls
// chat_send_gif_link, which sends the link as a message. With it set, the handler inserts the link
// into the composer instead: a space first if the text doesn't already end in one, then the link,
// and it focuses the composer. Nothing is sent. Both paths first run the same common code.
// Vencord's GifPaste does the same on the web client: it makes the GIF picker's `shiftKey` test
// always true.
//
// The hook passes `insert` = 1 while the plugin is on, so every pick in the chat box takes
// Phoenix's own Shift path. The patcher checked the handler: one load and one test of the flag,
// chat_send_gif_link only on its 0 branch, the insert closure on the other, and no stack argument
// read after the 7th.
//
// The flag has a third use. The handler's common code takes the picker state at self+0xa38
// (setting it to none) before it reads `insert`; when that state holds a callback, the handler
// calls it with (url, insert, window, cx) and returns without sending or inserting. With the
// plugin on, that callback gets insert = 1 too, as it would for a Shift+click. The patcher
// accepts exactly that one forward and refuses any other use of the flag before its test.
//
// pick_gif itself decides nothing on Shift: it only copies the bit into the picked-GIF event. So
// whether the picker closes doesn't depend on the flag. Taking the state at self+0xa38 is
// probably the close, but that isn't checked live yet.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/hook_batch.h"


namespace {

using u64 = uint64_t;
using pick_t = u64(__fastcall*)(u64 self, u64 url, u64 a3, u64 a4, u64 insert, u64 window, u64 cx);
pick_t g_orig = nullptr;

u64 __fastcall pick_hook(u64 self, u64 url, u64 a3, u64 a4, u64 insert, u64 window, u64 cx) {
    // `insert` is a bool in the low byte of its stack slot; the handler reads that byte only.
    if (cinder_plugin_enabled("GifPaste", false) && !(insert & 0xFF)) {
        insert = (insert & ~(u64)0xFF) | 1;
        static bool logged = false;   // the UI thread only
        if (!logged) { logged = true; vp_log("GifPaste: a GIF pick takes the insert path"); }
    }
    return g_orig(self, url, a3, a4, insert, window, cx);
}

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* fn = cinder_symbol_opt("gif_picker_chat_pick");
    if (!fn) { vp_log("GifPaste: GIF pick handler not found on this build"); return false; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&pick_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("GifPaste: GIF pick hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
static NativePatch reg{"GifPaste", start, true};
