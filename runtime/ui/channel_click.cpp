// Clicks on a channel in a server's channel list, for plugins' onChannelClick(channel, event)
// (js/cinder.js): VoiceChatDoubleClick.
//
// Phoenix (2.0.101989) runs channel_list_click (0x3c14e66, found by phxpatch._channel_list_click) once
// for each click on a row, whatever the channel's type:
//   void f(Window*, App*, const Row* row, const ClickEvent* event)
//   row:   the channel's id, u64 at +0x20
//   event: u8 at +0x2e is 2 for a click that is not the mouse's (Enter, Space, a screen reader's
//          click action), else the mouse's, with its click count, u64 at +0x08
// It only borrows both, so when a plugin prevents the click it is simply not run: the channel is not
// opened or joined and nothing is left over. Buttons in the row (chat, invite, settings), links,
// notifications and search do not come through here.
//
// On Linux the same function (0xdaf7084 on 2.0.101989, scanner/src/finders/channels.rs) takes the same arguments,
// but the last one is the row's action and not the event (seen on 2.0.102204). The event goes to the function that runs
// the action, click_dispatch (0x14ca9e90):
//   void f(const Props* props, const ClickEvent* event, u8, Window*, App*)
// It runs for every click on one of Discord's clickable parts. The hook there only remembers the event while the
// click is handled. The scan reads the three places from the code of each build, so no list of builds is needed there.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/compared_builds.h"
#include "core/symbols.h"

#include "core/log.h"
#include "core/hook_batch.h"
bool cinder_js_channel_click(uint64_t channel_id, int clicks);   // core/js.cpp

namespace {

using Click = void(__fastcall*)(void* window, void* app, const uint8_t* row, const uint8_t* event);
Click g_orig = nullptr;

#ifdef __linux__
using Dispatch = void (*)(const void* props, const uint8_t* event, uint64_t pressed, void* window, void* app);
Dispatch g_dispatch = nullptr;
thread_local const uint8_t* t_event = nullptr;   // the click being handled; null outside of one

void dispatch_hook(const void* props, const uint8_t* event, uint64_t pressed, void* window, void* app) {
    struct Scope {
        const uint8_t* before = t_event;
        ~Scope() { t_event = before; }
    } scope;
    t_event = event;
    g_dispatch(props, event, pressed, window, app);
}
#endif

size_t g_row_channel = 0x20, g_event_count = 0x08, g_event_kind = 0x2e;   // set per build on Linux
constexpr uint8_t kNotMouse = 2;

// clicks: 0 when it was not the mouse, as a web click event's detail.
bool read_click(const uint8_t* row, const uint8_t* event, uint64_t* channel, int* clicks) {
    SEH_TRY {
        memcpy(channel, row + g_row_channel, 8);
        uint64_t count = 0;
        if (event[g_event_kind] != kNotMouse) {
            memcpy(&count, event + g_event_count, 8);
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
    const uint8_t* click = t_event;
#else
    const uint8_t* click = event;
#endif
    if (row && click && read_click(row, click, &channel, &clicks) && channel && cinder_js_channel_click(channel, clicks)) {
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 5) vp_log("channel click: prevented by a plugin (click %d)", clicks);
        return;
    }
    g_orig(window, app, row, event);
}

// Whether the places read above are known on this build.
bool click_layout() {
#ifdef __linux__
    const int64_t id = cinder_field("channel_click_id", kNoField), count = cinder_field("click_event_count", kNoField),
                  kind = cinder_field("click_event_kind", kNoField);
    const auto at = [](int64_t v, int64_t bytes) { return v >= 0 && v <= 0x100 && v % bytes == 0; };
    if (!at(id, 8) || !at(count, 8) || !at(kind, 1)) {
        vp_log("channel click: off, where a click has its channel, count or kind is unknown on this build");
        return false;
    }
    g_row_channel = (size_t)id;
    g_event_count = (size_t)count;
    g_event_kind = (size_t)kind;
    return true;
#else
    if (cinder_build_compared()) return true;
    const char* build = cinder_build();
    vp_log("channel click: off, not compared on %s", *build ? build : "this build");
    return false;
#endif
}

}  // namespace

// Hooks fn, named after the map's symbol; on failure nothing of it stays.
static MH_STATUS click_hook_in(uint8_t* fn, void* hook, void** orig, const char* symbol) {
    MH_STATUS st = MH_CreateHook(fn, hook, orig);
    if (st != MH_OK) return st;
    st = cinder_enable_hook(fn, symbol);
    if (st != MH_OK) MH_RemoveHook(fn);
    return st;
}

bool channel_click_install() {
    if (!click_layout()) return false;
    uint8_t* fn = cinder_symbol_opt("channel_list_click");
    if (!fn) { vp_log("channel click: not found on this build"); return false; }
    MH_STATUS st;
#ifdef __linux__
    uint8_t* dispatch = cinder_symbol_opt("click_dispatch");
    if (!dispatch) { vp_log("channel click: off, what tells a click of the mouse from Enter was not found on this build"); return false; }
    // First: with this one alone nothing changes.
    st = click_hook_in(dispatch, (void*)&dispatch_hook, (void**)&g_dispatch, "click_dispatch");
    vp_log("channel click: event hook %s", MH_StatusToString(st));
    if (st != MH_OK) return false;
#endif
    st = click_hook_in(fn, (void*)&click_hook, (void**)&g_orig, "channel_list_click");
    vp_log("channel click: hook %s", MH_StatusToString(st));
    return st == MH_OK;
}
