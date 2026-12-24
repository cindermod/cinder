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
#include "core/symbols.h"

#include "core/log.h"
bool cinder_js_sticker_to_draft(uint64_t channel_id);   // core/js.cpp

namespace {

using u64 = uint64_t;
using Decide = u64(__fastcall*)(u64 core, u64 channel, u64 source, u64 text, u64 len);
Decide g_orig = nullptr;

constexpr uint8_t kPicker = 0;

// All five are passed on whole. The answer is a bool: only its low byte counts.
u64 __fastcall decide_hook(u64 core, u64 channel, u64 source, u64 text, u64 len) {
    u64 r = g_orig(core, channel, source, text, len);
    if ((uint8_t)r || (uint8_t)source != kPicker || !cinder_js_sticker_to_draft(channel)) return r;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 5) vp_log("composer: a picked sticker goes in the message box (a plugin asked)");
    return 1;
}

#if defined(__linux__) && !defined(CINDER_TEST_CHECKED_BUILDS)   // (the test makes the other way too)
// cinder-scan reads what the hook relies on from the code itself (scanner/src/finders/composer.rs): the
// five arguments, that the answer ends in the rule above, and that the sticker picker passes 0. It has
// no symbol for a build where one of them is different.
bool checked_build(const char*) { return true; }
#else
// The builds the check was compared on (phxpatch._composer_sticker_draft, test_build_scans.py).
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}
#endif

}  // namespace

bool composer_sticker_install() {
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("composer: picked stickers left alone, not compared on %s", *build ? build : "this build"); return false; }
    uint8_t* fn = cinder_symbol_opt("composer_sticker_draft");
    if (!fn) { vp_log("composer: the check for picked stickers was not found on this build"); return false; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&decide_hook, (void**)&g_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = MH_EnableHook(fn);
    if (st != MH_OK && made) MH_RemoveHook(fn);
    vp_log("composer: picked stickers hook: %s", MH_StatusToString(st));
    return st == MH_OK;
}
