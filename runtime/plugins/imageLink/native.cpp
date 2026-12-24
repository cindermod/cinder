// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ImageLink: a message whose text is only the link to its image or gif keeps that link shown, as
// Vencord's makes Discord's `SimpleEmbedTypes.has(embed.type) && isEmbedInline(embed)` false.
//
// Phoenix asks the question in two places, and the plugin answers false in both:
// - msg_image_link_hide (0xf2cf090 on 2.0.101321, 0xbf9d150 on 2.0.101652, 0xe83e700 on 2.0.101989),
//     hide(content, content_len, embeds, embeds_len, a5, a6) -> bool (al)
//   true when there is exactly one embed, its type is "image" or "gifv", it is drawn inline, and
//   the text is a single node of a link kind. Three callers: the message body and a second message
//   view (not identified yet) then store None (-2) as the text and draw none; the message requests
//   row (MessageRenderedContent) shows its stand-in for a message without text.
// - msg_image_link_reply (0xf2cf1c0 / 0xbf9d280 / 0xe83e830), the reply quote's inlined copy of the
//   same test, check(message) -> bool (al): it picks the message's (or forward snapshot's) content
//   and embeds itself. When true, the quote shows its stand-in instead of the link. One of its two
//   callers is also reached from a surface not identified yet (0xe83a070 on 2.0.101989), which the
//   hook changes the same way.
// The patcher (phxpatch.sym_msg_image_link_hide / sym_msg_image_link_reply) finds both by shape;
// each is optional, and a build without one keeps Phoenix's behaviour there. While the plugin is
// on, the link is drawn as any other text in the message, in replies to it and in message requests.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"
#include "core/hook_batch.h"

namespace {

#if defined(_WIN32) || defined(__linux__)
using hide_t = bool(__fastcall*)(void*, uintptr_t, void*, uintptr_t, uintptr_t, uintptr_t);
using reply_t = bool(__fastcall*)(void*);
hide_t g_orig = nullptr;
reply_t g_orig_reply = nullptr;

bool __fastcall hide_hook(void* content, uintptr_t content_len, void* embeds, uintptr_t embeds_len, uintptr_t a5,
                          uintptr_t a6) {
    // Phoenix's own first test (`cmp r9, 1; jne -> false`), ahead of the settings lookup.
    if (embeds_len != 1) return false;
    if (cinder_plugin_enabled("ImageLink", false)) return false;
    return g_orig(content, content_len, embeds, embeds_len, a5, a6);
}

bool __fastcall reply_hook(void* message) {
    if (cinder_plugin_enabled("ImageLink", false)) return false;
    return g_orig_reply(message);
}

void hook(uint8_t* exe, const char* sym, const char* what, void* detour, void** orig) {
    uint8_t* fn = cinder_symbol_opt(sym);
    if (!fn) { vp_log("ImageLink: %s is not found on this build", what); return; }
    MH_STATUS st = MH_CreateHook(fn, detour, orig);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("ImageLink: %s hook @ +%#llx: %s", what, (unsigned long long)(fn - exe), MH_StatusToString(st));
}

bool start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    hook(exe, "msg_image_link_hide", "the image link check", (void*)&hide_hook, (void**)&g_orig);
    hook(exe, "msg_image_link_reply", "the reply quote's image link check", (void*)&reply_hook, (void**)&g_orig_reply);
    return g_orig || g_orig_reply;
}
#else
bool start() { vp_log("ImageLink: off on this platform"); return false; }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Linux: scanner/src/finders/links.rs finds the same checks (seen on 2.0.101989 and 2.0.102170).
// Portable: the checks' arguments and bool results. Compared on 2.0.101321, 2.0.101652 and
// 2.0.101989: the same code, but for the link kinds' bit mask and its bound (0xb00000 and 0x17 on
// 2.0.101321 and 2.0.101652, 0x1600000 and 0x18 on 2.0.101989), which the hooks do not read.
static NativePatch reg{"ImageLink", start, true};
