// Plugin elements in Phoenix's UI on macOS: the part of ui/ui_inject.cpp that is ported so far.
// js/cinder/ui.js sends each slot's elements as a JSON description (ui_inject_set); a site is a
// Phoenix function returning an element through x8, hooked so its result is wrapped in a column
// with the slot's elements (native_tree_wrap, ui/native_page.cpp).
//
// Sites on the mac: the User Settings sidebar footer (nav/settings/user/footer.rs), whose
// "settings-footer" slot holds the Settings plugin's "Cinder <hash>". Its text is drawn like
// Phoenix's build line just above it: the font size and theme colour the footer gives that line
// (fields footer_text_size / footer_text_colour, read out of the footer's code by
// patcher/mac_ui_symbols.py) replace the slot's own. Clicks and hovers on plugin elements are not
// wired yet (ui_inject_add_press / _hover do nothing).
#include "core/symbols.h"
#include "json.hpp"
#include "platform/mac/guard_mac.h"
#include "platform/mac/native_page_mac.h"
#include "ui/native_page.h"
#include "ui/ui_inject.h"
#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <string>

void vp_log(const char* fmt, ...);
void* toast_theme_current_orig();   // platform/mac/toast_mac.cpp

namespace {
std::mutex g_mu;
std::map<std::string, std::shared_ptr<const nlohmann::json>> g_slots;
void (*g_click)(uint64_t, int) = nullptr;
std::atomic<bool> g_failed{false};

std::shared_ptr<const nlohmann::json> slot(const std::string& name) {
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_slots.find(name);
    return it == g_slots.end() ? nullptr : it->second;
}

// The footer: footer(out = x8, x0, x1, x2) -> AnyElement. Entered through mac_sret_entry, so the
// out pointer comes first; the original is called through a call thunk (out first again).
using Site = void* (*)(void* out, void* a, void* b, void* c, void* d, void* e, void* f);
Site g_footer = nullptr;

// The build line's colour in the current theme: the u32 0xRRGGBBAA at palette + footer_text_colour,
// palette = theme_current(app)->[+0x18], moved by +0x10 when [+0x10] is 2 and by +0x70 unless it
// is 0 (as both the footer and the design system's Text render pick it). 0 if unreadable.
uint32_t footer_colour(void* app) {
    // toast_mac.cpp's trampoline when it hooked theme_current (the hooked entry no longer passes
    // the first-bytes check), else the checked symbol; neither: no colour, the override stays off.
    void* t = toast_theme_current_orig();
    auto current = (uint8_t* (*)(void*))(t ? t : (void*)cinder_symbol_opt("theme_current"));
    int64_t off = cinder_field("footer_text_colour", kNoField);
    if (!current || !app || off < 0 || off > 0x10000) return 0;
    uint8_t* theme = current(app);
    uint64_t tag = 0, base = 0;
    uint32_t rgba = 0;
    if (!theme || !mac_safe_read(&tag, theme + 0x10, 8) || !mac_safe_read(&base, theme + 0x18, 8) || !base) return 0;
    base += tag == 0 ? 0 : tag == 2 ? 0x10 : 0x70;
    return mac_safe_read(&rgba, (uint8_t*)base + off, 4) ? rgba : 0;
}

// The slot's tree with every text style set to the build line's size and colour.
void restyle(nlohmann::json& n, float size, uint32_t colour, bool root) {
    if (!n.is_object()) return;
    auto st = n.find("st");
    bool styled = st != n.end() && st->is_object() && (st->contains("size") || st->contains("color"));
    if (styled || root) {
        nlohmann::json& s = n["st"];
        if (!s.is_object()) s = nlohmann::json::object();
        s["size"] = size;
        s["color"] = colour;
    }
    for (auto& [k, v] : n.items())
        if (v.is_array()) for (auto& c : v) restyle(c, size, colour, false);
        else if (v.is_object() && k != "st") restyle(v, size, colour, false);
}

void* hook_footer(void* out, void* a, void* b, void* c, void* d, void* e, void* f) {
    void* r = g_footer(out, a, b, c, d, e, f);
    if (g_failed || !native_page_ready()) return r;
    auto node = slot("settings-footer");
    if (!node || !node->is_object()) return r;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    // footer(x0, x1 = Window*, x2 = App*): the theme comes from the App, as in the footer.
    const nlohmann::json* tree = node.get();
    nlohmann::json styled;
    int64_t size = cinder_field("footer_text_size", kNoField);
    uint32_t colour = 0;
    if (size > 0 && size < 40 && !mac_guarded([&] { colour = footer_colour(c); })) colour = 0;
    if (colour) {
        styled = *node;
        restyle(styled, (float)size, colour, true);
        tree = &styled;
    }
    static std::atomic<bool> logged{false};
    if (!logged.exchange(true)) vp_log("ui: settings footer text %lld px, colour %08x", (long long)size, colour);
    bool ok = false;
    if (!mac_guarded([&] { ok = native_tree_wrap(out, *tree, true, nullptr); }) || !ok) {
        g_failed = true;
        vp_log("ui: building slot settings-footer failed, plugin elements off");
    }
    return r;
}
}  // namespace

void ui_inject_set(const std::string& name, const std::string& json) {
    std::shared_ptr<const nlohmann::json> node;
    if (!json.empty()) {
        nlohmann::json j = nlohmann::json::parse(json, nullptr, false);
        if (j.is_object()) node = std::make_shared<const nlohmann::json>(std::move(j));
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (node) g_slots[name] = node; else g_slots.erase(name);
    }
    native_page_request_redraw();
}

void ui_inject_set_click_listener(void (*fn)(uint64_t, int)) { g_click = fn; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { return slot(name); }
void ui_inject_add_press(uint8_t*, uint64_t) {}
void ui_inject_add_hover(uint8_t*, uint64_t) {}

// After native_page_init (the element trees need the native page functions).
void ui_inject_mac_install() {
    if (!cinder_symbol_opt("ui_site_settings_footer")) {
        vp_log("ui: settings footer not found on this build, no settings-footer slot");
        return;
    }
    void* entry = mac_sret_entry((void*)&hook_footer);
    void* tramp = nullptr;
    if (!entry || !cinder_hook("ui_site_settings_footer", entry, &tramp)) return;
    g_footer = (Site)mac_sret_thunk(tramp);
    if (!g_footer) vp_log("ui: out of call thunks for the settings footer");
}
