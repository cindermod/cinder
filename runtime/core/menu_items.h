// The items JS plugins add to Phoenix's menus, read from the JSON js/cinder.js makes for them
// (navMenu: ui/nav_menus.cpp; messageMenu: core/js.cpp). Some values come from the plugin as it wrote
// them (all of phoenixAction, an icon's cinderIcon), so a value of the wrong type reads as missing
// instead of throwing: these are read while Phoenix builds its menu, where an exception would end in
// the middle of Phoenix's own code.
#pragma once
#include <cstdint>
#include <string>
#include <vector>
#include "json.hpp"

// A string field, "" when it is missing or not a string.
inline std::string menu_json_str(const nlohmann::json& j, const char* key) {
    if (!j.is_object()) return {};
    auto f = j.find(key);
    return f != j.end() && f->is_string() ? f->get<std::string>() : std::string();
}
// A flag, false when it is missing or not true/false.
inline bool menu_json_flag(const nlohmann::json& j, const char* key) {
    if (!j.is_object()) return false;
    auto f = j.find(key);
    return f != j.end() && f->is_boolean() && f->get<bool>();
}
// An id: a string of digits or a whole number above zero; 0 for anything else.
inline uint64_t menu_json_id(const nlohmann::json& j, const char* key) {
    if (!j.is_object()) return 0;
    auto f = j.find(key);
    if (f == j.end()) return 0;
    if (f->is_number_unsigned()) return f->get<uint64_t>();
    if (!f->is_string()) return 0;
    const std::string& s = f->get_ref<const std::string&>();
    if (s.empty() || s.size() > 20) return 0;
    uint64_t v = 0;
    for (char ch : s) {
        if (ch < '0' || ch > '9') return 0;
        uint64_t d = (uint64_t)(ch - '0');
        if (v > (UINT64_MAX - d) / 10) return 0;   // more than fits
        v = v * 10 + d;
    }
    return v;
}

// Whether a phoenixAction asks for something Cinder knows and has everything for it. So far only
// {type: "openUserProfile", userId, guildId, channelId}: Phoenix's profile of a user in a server.
// Whether this Discord build can do it is the caller's to check.
inline bool menu_phoenix_action_wellformed(const nlohmann::json& j) {
    if (menu_json_str(j, "type") != "openUserProfile") return false;
    return menu_json_id(j, "userId") && menu_json_id(j, "guildId") && menu_json_id(j, "channelId");
}

// One item as the JSON gives it (all empty for a value that isn't an object). An item whose
// phoenixAction is there but not well-formed is disabled.
struct MenuJsonItem {
    std::string plugin, id, label, icon, after;
    bool danger = false, disabled = false;
    std::string phoenix;   // the phoenixAction as JSON, "" when there is none
};
inline MenuJsonItem menu_json_item(const nlohmann::json& it) {
    MenuJsonItem item;
    if (!it.is_object()) return item;
    item.plugin = menu_json_str(it, "plugin");
    item.id = menu_json_str(it, "id");
    item.label = menu_json_str(it, "label");
    item.icon = menu_json_str(it, "icon");
    item.after = menu_json_str(it, "after");
    item.danger = menu_json_flag(it, "danger");
    item.disabled = menu_json_flag(it, "disabled");
    auto f = it.find("phoenixAction");
    if (f != it.end() && !f->is_null()) {
        if (f->is_object()) item.phoenix = f->dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
        if (!menu_phoenix_action_wellformed(*f)) item.disabled = true;   // can't do anything: greyed out
    }
    return item;
}

// The items of a menu Phoenix builds natively (navMenu's answer, [{plugin, id, label, ...}]), in their
// order: anything that isn't an item with a plugin and an id is left out, and no text throws.
inline std::vector<MenuJsonItem> menu_json_nav_items(const std::string& text) {
    std::vector<MenuJsonItem> out;
    nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
    if (!j.is_array()) return out;
    for (const auto& it : j) {
        MenuJsonItem item = menu_json_item(it);
        if (!item.plugin.empty() && !item.id.empty()) out.push_back(std::move(item));
    }
    return out;
}
