// Plugin elements in Phoenix's UI on macOS: the part of ui/ui_inject.cpp that is ported so far.
// js/cinder/ui.js sends each slot's elements as a JSON description (ui_inject_set); a site is a
// Phoenix function returning an element through x8, hooked so its result is wrapped in a column
// with the slot's elements (native_tree_wrap, ui/native_page.cpp).
//
// Sites on the mac: the User Settings sidebar footer (nav/settings/user/footer.rs), whose
// "settings-footer" slot holds the Settings plugin's "Cinder <version> (<hash>)". Clicks and
// hovers on plugin elements are not wired yet (ui_inject_add_press / _hover do nothing).
#include "core/symbols.h"
#include "json.hpp"
#include "platform/mac/native_page_mac.h"
#include "ui/native_page.h"
#include "ui/ui_inject.h"
#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <string>

void vp_log(const char* fmt, ...);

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

void* hook_footer(void* out, void* a, void* b, void* c, void* d, void* e, void* f) {
    void* r = g_footer(out, a, b, c, d, e, f);
    if (g_failed || !native_page_ready()) return r;
    auto node = slot("settings-footer");
    if (!node || !node->is_object()) return r;
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool ok = false;
    if (!mac_guarded([&] { ok = native_tree_wrap(out, *node, true, nullptr); }) || !ok) {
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
