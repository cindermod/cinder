// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// NoMaskedUrlPaste: pasting a link over selected text pastes the link, not `[selection](link)`, as
// Vencord's skips the masked-link branch of Discord's paste handler (`if(false)`).
//
// Phoenix: the rich text editors (the composer, message edit and the other rich text fields)
// install a paste-a-link hook as a trait object. Its method masked(out, selection, pasted) ->
// Option<String> (masked_link_paste: 0xaed23c0 on 2.0.101321, 0xe2e4320 on 2.0.101652, 0x115e20a0
// on 2.0.101989) parses the pasted text as a link and answers None when it is not one, and the
// editor then pastes the text as it is; when the selection is a link too it answers the pasted
// link; otherwise it answers format!("[{}]({})", selection, link). The patcher
// (phxpatch._masked_link_paste) finds it by that format's template and checks its shape: out
// from rcx, the None written as -1 in out's first word (the String's capacity niche), out
// returned. Linux has the same function (0x19613c10 on 2.0.102204; scanner/src/finders/masked.rs).
// While the plugin is on it answers None, as for a paste that is not a link, so the editor pastes the
// link over the selection.
#include <windows.h>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"

namespace {

// It takes 5 arguments; a6 and a7 are passed on in case a new Discord adds some.
using masked_t = void*(__fastcall*)(void* out, const char* sel, size_t sel_len, const char* pasted, size_t pasted_len, uint64_t a6, uint64_t a7);
masked_t g_masked = nullptr;

void* __fastcall masked_hook(void* out, const char* sel, size_t sel_len, const char* pasted, size_t pasted_len, uint64_t a6, uint64_t a7) {
    if (cinder_plugin_enabled("NoMaskedUrlPaste", false)) {
        *(int64_t*)out = -1;   // None: "not a link", the editor pastes the text as it is
        return out;
    }
    return g_masked(out, sel, sel_len, pasted, pasted_len, a6, a7);
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("masked_link_paste");
    if (!fn) { vp_log("NoMaskedUrlPaste: the paste-a-link hook not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&masked_hook, (void**)&g_masked);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("NoMaskedUrlPaste: hook @ +%#llx: %s", (unsigned long long)(fn - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Portable: the patcher checks the function's shape on each build; the hook only writes the
// Option's None, which the function itself writes the same way. Compared on 2.0.101321,
// 2.0.101652 and 2.0.101989.
static NativePatch reg{"NoMaskedUrlPaste", start, true};
