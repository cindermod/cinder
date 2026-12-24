// A sticker picked in the sticker picker: put in the message box, or sent at once? Plugins answer
// with stickerToDraft(channelId) (js/cinder.js); StickerPaste always says the box.
//
// Phoenix (2.0.101989) decides in composer_sticker_draft (0x79b2ccc), found by
// phxpatch._composer_sticker_draft:
//   bool f(core, u64 channel, u8 source, const char* text, size_t len)
// source is where the sticker was picked: 0 the sticker picker (goes in the box only when there is
// text or an attachment already), 1 the message box's autocomplete, 2 the suggestions while typing.
// Its one caller answers "send" by itself where a sticker can't go in the box, and never asks.
// The hook asks Phoenix first and only turns a picker's "send" into "the box"; Phoenix then does
// what it does for a sticker picked with text there. Nothing is sent or saved.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
bool cinder_js_sticker_to_draft(uint64_t channel_id);   // core/js.cpp

namespace {

using u64 = uint64_t;
using Decide = u64(__fastcall*)(u64 core, u64 channel, u64 source, u64 text, u64 len, u64 a6, u64 a7);
Decide g_orig = nullptr;

constexpr uint8_t kPicker = 0;

// All five are passed on whole, and a6 and a7 in case a new Discord adds some. The answer is a bool: only its low byte counts.
u64 __fastcall decide_hook(u64 core, u64 channel, u64 source, u64 text, u64 len, u64 a6, u64 a7) {
    u64 r = g_orig(core, channel, source, text, len, a6, a7);
    if ((uint8_t)r || (uint8_t)source != kPicker || !cinder_js_sticker_to_draft(channel)) return r;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 5) vp_log("composer: a picked sticker goes in the message box (a plugin asked)");
    return 1;
}

}  // namespace

bool composer_sticker_install() {
    const char* build = cinder_build();
    // Linux: cinder-scan reads what the hook relies on from the code itself (scanner/src/finders/composer.rs):
    // the five arguments, that the answer ends in the rule above, and that the sticker picker passes 0. It has
    // no symbol for a build where one of them is different.
    if (!cinder_build_compared()) { vp_log("composer: picked stickers left alone, not compared on %s", *build ? build : "this build"); return false; }
    uint8_t* fn = cinder_symbol_opt("composer_sticker_draft");
    if (!fn) { vp_log("composer: the check for picked stickers was not found on this build"); return false; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&decide_hook, (void**)&g_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = cinder_enable_hook(fn);
    if (st != MH_OK && made) MH_RemoveHook(fn);
    vp_log("composer: picked stickers hook: %s", MH_StatusToString(st));
    return st == MH_OK;
}
