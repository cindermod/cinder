// ImageLink: a message whose text is only the link to its image or gif keeps that link shown, as
// Vencord's makes Discord's `SimpleEmbedTypes.has(embed.type) && isEmbedInline(embed)` false.
//
// Phoenix: the check is one small function (msg_image_link_hide: 0xf2cf090 on 2.0.101321,
// 0xbf9d150 on 2.0.101652, 0xe83e700 on 2.0.101989),
//     hide(content, content_len, embeds, embeds_len, a5, a6) -> bool (al)
// true when there is exactly one embed, its type is "image" or "gifv", it is drawn inline, and the
// text is a single node of a link kind. Two of its three callers then draw no text (they store
// None, -2, as the content); the third, the reply preview's, shows its stand-in for a message
// without text. The patcher (phxpatch.sym_msg_image_link_hide) finds it by that shape. While the
// plugin is on, the hook answers false for all three, so the link is drawn as any other text, in
// the message and in replies to it.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"

namespace {

#ifdef _WIN32
using hide_t = bool(__fastcall*)(void*, uintptr_t, void*, uintptr_t, uintptr_t, uintptr_t);
hide_t g_orig = nullptr;

bool __fastcall hide_hook(void* content, uintptr_t content_len, void* embeds, uintptr_t embeds_len, uintptr_t a5,
                          uintptr_t a6) {
    if (cinder_plugin_enabled("ImageLink", false)) return false;
    return g_orig(content, content_len, embeds, embeds_len, a5, a6);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("msg_image_link_hide");
    if (!fn) { vp_log("ImageLink: the image link check is not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&hide_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("ImageLink: hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
}
#else
void start() { vp_log("ImageLink: Windows only for now, off on this platform"); }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the check's arguments and bool result. Compared on 2.0.101321, 2.0.101652 and
// 2.0.101989: the same code, but for the link kinds' bit mask (0xb00000 on 2.0.101321, 0x1600000
// later), which the hook does not read.
static NativePatch reg{"ImageLink", start, true};
