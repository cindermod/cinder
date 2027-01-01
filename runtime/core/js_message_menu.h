// What the JS plugins do to the message menu that is open. Phoenix builds that menu again and again while it is open
// (core/context_menu.cpp asks at most every 250 ms). Asking the plugins takes the JS lock on Phoenix's UI thread, so it
// is done once for all of them, and again only when something may have changed their answer: another message, a change
// of that one, of a setting, or any JS that ran meanwhile (timers, events, clicks: a plugin's state changes in no other
// way). An answer is used for kMaxAge at most: a label can also depend on the time.
#pragma once
#include <cstdint>
#include <set>
#include <string>
#include <utility>
#include <vector>
#include "core/menu_items.h"
#include "core/utf8_text.h"

struct JsMenuPlugin {
    std::string plugin;
    std::vector<std::string> hide;    // built-in items to leave out
    std::vector<MenuJsonItem> add;
};

// messageMenus' answer (js/cinder.js), [{plugin, hide, add}]. A value of the wrong type reads as missing: this runs while
// Phoenix builds the menu.
inline std::vector<JsMenuPlugin> js_menu_plugins(const std::string& text) {
    std::vector<JsMenuPlugin> out;
    const nlohmann::json list = nlohmann::json::parse(text, nullptr, false);
    if (!list.is_array()) return out;
    for (const auto& one : list) {
        JsMenuPlugin p;
        p.plugin = menu_json_str(one, "plugin");
        if (p.plugin.empty()) continue;
        if (auto hide = one.find("hide"); hide != one.end() && hide->is_array())
            for (const auto& id : *hide) if (id.is_string()) p.hide.push_back(id.get<std::string>());
        if (auto add = one.find("add"); add != one.end() && add->is_array())
            for (const auto& item : *add) if (item.is_object()) p.add.push_back(menu_json_item(item));
        if (!p.hide.empty() || !p.add.empty()) out.push_back(std::move(p));
    }
    // Two entries of one plugin or of two can have the same id. Phoenix gets a different one for each, the same every time.
    std::set<std::string> taken;
    for (JsMenuPlugin& p : out) for (MenuJsonItem& item : p.add) {
        const std::string own = item.shown;
        for (int n = 2; !taken.insert(item.shown).second; n++) item.shown = utf8_cut("~" + std::to_string(n) + own, 23);
    }
    return out;
}

class JsMenuCache {
public:
    static constexpr uint64_t kMaxAge = 2000;   // ms

    // message: its JSON as the plugins get it. js_runs: how often JS ran so far, settings: the settings' generation.
    // ask(message, &runs) gives messageMenus' answer and js_runs as it was then, its own run counted.
    template <class Ask>
    const std::vector<JsMenuPlugin>& get(const std::string& message, uint64_t js_runs, unsigned settings, uint64_t now, Ask&& ask) {
        if (!asked_ || message != message_ || js_runs != js_runs_ || settings != settings_ || now - at_ >= kMaxAge) {
            asked_ = true;
            message_ = message;
            settings_ = settings;
            at_ = now;
            js_runs_ = js_runs;
            plugins_ = js_menu_plugins(ask(message, js_runs_));
        }
        return plugins_;
    }

private:
    bool asked_ = false;
    std::string message_;
    uint64_t js_runs_ = 0, at_ = 0;
    unsigned settings_ = 0;
    std::vector<JsMenuPlugin> plugins_;
};
