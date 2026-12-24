// Clicks on a channel in a server's channel list, for plugins' onChannelClick(channel, event)
// (js/cinder.js): VoiceChatDoubleClick.
//
// Phoenix (2.0.101989) runs channel_list_click (0x3c14e66, found by phxpatch._channel_list_click) once
// for each click on a row, whatever the channel's type:
//   void f(Window*, App*, const Row* row, const ClickEvent* event)
//   row:   the channel's id, u64 at +0x20
//   event: u8 at +0x2e is 2 for a click that is not the mouse's (Enter, Space, a screen reader's
//          click action), else the mouse's, with its click count, u64 at +0x08
// Linux: the same function and row, found by the closure that calls it (scanner/src/finders/lists.rs), so
// no build has to be listed. What it gets as its fourth argument is not the event there (seen live): the
// one being handled comes from Phoenix's own getter, click_event_now, as an Option (0xff at +0x2e: none).
// +0x2e is 0 or 1 for the mouse's click, 2 for a key's, 3 for a screen reader's.
// Only voice and stage channels' rows run this: a text channel's is opened by its list's own view.
// It only borrows both, so when a plugin prevents the click it is simply not run: the channel is not
// opened or joined and nothing is left over. Buttons in the row (chat, invite, settings), links,
// notifications and search do not come through here.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/symbols.h"

#include "core/log.h"
bool cinder_js_channel_click(uint64_t channel_id, int clicks);   // core/js.cpp

namespace {

using Click = void(__fastcall*)(void* window, void* app, const uint8_t* row, const uint8_t* event);
Click g_orig = nullptr;

constexpr size_t kRowChannel = 0x20, kEventCount = 0x08, kEventKind = 0x2e;
constexpr uint8_t kNotMouse = 2;
#ifdef __linux__
void (*g_event_now)(uint8_t* out) = nullptr;
#endif

// clicks: 0 when it was not the mouse, as a web click event's detail.
bool read_click(const uint8_t* row, const uint8_t* event, uint64_t* channel, int* clicks) {
    SEH_TRY {
        memcpy(channel, row + kRowChannel, 8);
        uint64_t count = 0;
        if (event[kEventKind] < kNotMouse) {
            memcpy(&count, event + kEventCount, 8);
            if (count < 1) count = 1;
            if (count > 100) count = 100;
        }
        *clicks = (int)count;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void __fastcall click_hook(void* window, void* app, const uint8_t* row, const uint8_t* event) {
    uint64_t channel = 0;
    int clicks = 0;
#ifdef __linux__
    alignas(16) uint8_t now[0x30];
    now[kEventKind] = 0xff;
    g_event_now(now);
    if (now[kEventKind] == 0xff) { g_orig(window, app, row, event); return; }   // no click Phoenix knows of
    const uint8_t* const click = now;
#else
    const uint8_t* const click = event;
#endif
    if (row && event && read_click(row, click, &channel, &clicks) && channel && cinder_js_channel_click(channel, clicks)) {
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 5) vp_log("channel click: prevented by a plugin (click %d)", clicks);
        return;
    }
    g_orig(window, app, row, event);
}

#ifndef __linux__
// The builds the click was compared on (phxpatch._channel_list_click, test_build_scans.py).
constexpr const char* kCheckedBuilds[] = {"phoenix-2.0.101989"};

bool checked_build(const char* build) {
    for (const char* b : kCheckedBuilds)
        if (strcmp(build, b) == 0) return true;
    return false;
}
#endif

}  // namespace

bool channel_click_install() {
#ifndef __linux__
    const char* build = cinder_build();
    if (!checked_build(build)) { vp_log("channel click: off, not compared on %s", *build ? build : "this build"); return false; }
#endif
    uint8_t* fn = cinder_symbol_opt("channel_list_click");
    if (!fn) { vp_log("channel click: not found on this build"); return false; }
#ifdef __linux__
    g_event_now = (void (*)(uint8_t*))cinder_symbol_opt("click_event_now");
    if (!g_event_now) { vp_log("channel click: off, click_event_now not found on this build"); return false; }
#endif
    MH_STATUS st = MH_CreateHook(fn, (void*)&click_hook, (void**)&g_orig);
    bool made = st == MH_OK;
    if (st == MH_OK) st = MH_EnableHook(fn);
    if (st != MH_OK && made) MH_RemoveHook(fn);
    vp_log("channel click: hook %s", MH_StatusToString(st));
    return st == MH_OK;
}
