// The server list measures an item once and keeps its height, until Discord itself changes something about the list. A
// plugin's part below the Home button (the slot serverlist-above, ui/ui_inject.cpp) changes that item's height behind its
// back: when it came, went or grew after the list was first drawn, the item kept the old height, and the part lay over
// the first server's icon, or left a gap.
//
// So the first render of the server list with another part has the list forget its heights, as Discord does when the
// density setting changes (Linux: scanner/src/finders/rail.rs, Windows: patcher/phxpatch.py _rail):
// rail_render(out, RailView, window, cx) runs before the list measures, and rail_remeasure(&RailView.list) forgets them. Since
// canary 2.0.102307 it is (RailView, window, cx) and returns what it made: rail_render_direct in the map. The list is an Rc<RefCell<..>>, its borrow flag at +0x10.
// cx is the RailView's Context, which says which view a changed part has to be drawn in. The App is the first thing in it.
//
// The server list is also the first thing drawn after the sign-in on every page. Cinder's own windows need the Window and
// the App from a render: without this one they waited for the first chat, and what opens by itself at the start (the
// welcome) gave up on the Friends page.
#ifndef __APPLE__   // (not looked for there yet)
#include <cstdint>
#include <memory>
#include <string>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "json.hpp"
#include "ui/ui_scale.h"

std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void modal_redraw_note_rail(const void* cx);                                      // ui/modal.cpp
void modal_capture(void* window, void* app);                                      // ui/modal.cpp

namespace {

using RailRender = void* (*)(void* out, uint8_t* rail, void* window, void* cx);
using ListRemeasure = void (*)(void* list);
using RailRenderDirect = void* (*)(uint8_t* rail, void* window, void* cx);
RailRender g_render = nullptr;
RailRenderDirect g_render_direct = nullptr;
ListRemeasure g_remeasure = nullptr;
size_t g_list = 0;
std::shared_ptr<const nlohmann::json> g_measured;   // the part the heights are from (UI thread)
float g_measured_scale = 1;   // ... and the zoom: the part is as high as that makes it
bool g_failed = false;

bool forget_heights(uint8_t* list) {
    SEH_TRY {
        const uint8_t* rc = *(uint8_t* const*)list;
        if (*(const int64_t*)(rc + 0x10) != 0) return false;   // in use: at the next render
        g_remeasure(list);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        g_failed = true;
        return false;
    }
}

void before_render(uint8_t* rail, void* window, void* cx) {
    modal_redraw_note_rail(cx);
    modal_capture(window, *(void**)cx);
    if (!g_failed) {
        auto part = ui_inject_slot("serverlist-above");
        const float scale = ui_scale();
        if ((part != g_measured || (part && scale != g_measured_scale)) && forget_heights(rail + g_list)) {
            g_measured = std::move(part);
            g_measured_scale = scale;
        }
        if (g_failed) vp_log("server list: its list isn't where it was found, plugins' parts there may lie over an icon");
    }
}

void* hook_rail_render(void* out, uint8_t* rail, void* window, void* cx) {
    before_render(rail, window, cx);
    return g_render(out, rail, window, cx);
}

void* hook_rail_render_direct(uint8_t* rail, void* window, void* cx) {
    before_render(rail, window, cx);
    return g_render_direct(rail, window, cx);
}

}  // namespace

void rail_heights_install() {
    const int64_t list = cinder_field_opt("rail_list", 0);
    g_remeasure = (ListRemeasure)cinder_symbol_opt("rail_remeasure");
    const bool direct = cinder_symbol_opt("rail_render_direct") != nullptr;
    if (!g_remeasure || (!direct && !cinder_symbol_opt("rail_render")) || list <= 0 || list > 0x4000) {
        vp_log("server list: its heights are not found on this build, plugins' parts there may lie over an icon");
        return;
    }
    g_list = (size_t)list;
    if (!(direct ? cinder_hook("rail_render_direct", (void*)&hook_rail_render_direct, (void**)&g_render_direct)
                 : cinder_hook("rail_render", (void*)&hook_rail_render, (void**)&g_render)))
        vp_log("server list: hook failed, plugins' parts there may lie over an icon");
}
#endif
