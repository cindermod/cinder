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
// Only this handler sees the flag set. pick_gif keeps the click's Shift bit for the picked-GIF
// event alone (it decides nothing else on it), so the picker itself and any other listener get the
// click as it was, and the picker does what a plain click does, closing included.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"


namespace {

using u64 = uint64_t;
using pick_t = u64(__fastcall*)(u64 self, u64 url, u64 a3, u64 a4, u64 insert, u64 window, u64 cx);
pick_t g_orig = nullptr;

u64 __fastcall pick_hook(u64 self, u64 url, u64 a3, u64 a4, u64 insert, u64 window, u64 cx) {
    // `insert` is a bool in the low byte of its stack slot; the handler reads that byte only.
    if (cinder_plugin_enabled("GifPaste", false) && !(insert & 0xFF)) {
        insert = (insert & ~(u64)0xFF) | 1;
        static bool logged = false;   // the UI thread only
        if (!logged) { logged = true; vp_log("GifPaste: GIF link put in the message box"); }
    }
    return g_orig(self, url, a3, a4, insert, window, cx);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("gif_picker_chat_pick");
    if (!fn) { vp_log("GifPaste: GIF pick handler not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&pick_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("GifPaste: GIF pick hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
static NativePatch reg{"GifPaste", start, true};
