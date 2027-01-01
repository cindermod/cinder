// The items JS plugins add to Phoenix's menus, read from the JSON js/cinder.js makes for them
// (navMenu: ui/nav_menus.cpp; messageMenu: core/js.cpp). Some values come from the plugin as it wrote
// them (all of phoenixAction, an icon's cinderIcon), so a value of the wrong type reads as missing
// instead of throwing: these are read while Phoenix builds its menu, where an exception would end in
// the middle of Phoenix's own code.
#pragma once
#include <cstdint>
#include <cstring>
#include <set>
#include <string>
#include <vector>
#include "core/utf8_text.h"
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
    std::string shown;     // the id Phoenix gets: the same each time the menu is built, where `id` is new (a message action)
    bool danger = false, disabled = false;
    std::string phoenix;   // the phoenixAction as JSON, "" when there is none
};
inline MenuJsonItem menu_json_item(const nlohmann::json& it) {
    MenuJsonItem item;
    if (!it.is_object()) return item;
    item.plugin = menu_json_str(it, "plugin");
    item.id = menu_json_str(it, "id");
    item.shown = menu_json_str(it, "shown");
    if (item.shown.empty()) item.shown = item.id;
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

// Makes item.shown one that isn't in `taken` yet, and as long as Phoenix takes it (23 bytes).
inline void menu_own_shown(MenuJsonItem& item, std::set<std::string>& taken) {
    const std::string own = item.shown;
    item.shown = utf8_cut(own, 23);
    for (int n = 2; !taken.insert(item.shown).second; n++) item.shown = utf8_cut("~" + std::to_string(n) + own, 23);
}

// The items of a menu Phoenix builds natively (navMenu's answer, [{plugin, id, label, ...}]), in their
// order: anything that isn't an item with a plugin and an id is left out, and no text throws. Two entries can
// have the same id. Phoenix gets a different one for each (shown), the same every time the menu is built.
inline std::vector<MenuJsonItem> menu_json_nav_items(const std::string& text) {
    std::vector<MenuJsonItem> out;
    nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
    if (!j.is_array()) return out;
    std::set<std::string> taken;
    for (const auto& it : j) {
        MenuJsonItem item = menu_json_item(it);
        if (item.plugin.empty() || item.id.empty()) continue;
        menu_own_shown(item, taken);
        out.push_back(std::move(item));
    }
    return out;
}

// The custom emoji whose image URL ("https://cdn.discordapp.com/emojis/<id>.webp?size=32", or .gif) is the Rust
// Option<String> at `at`: {capacity, bytes, length}. false for a standard emoji, which has no URL. Then only the
// first word is set (u64::MAX, more than any capacity) and the other two can be left over from another emoji.
// read(from, to, size) copies memory that may not be readable, and says whether it could.
template <class Read> bool menu_emoji_from_url(uint64_t at, Read read, uint64_t& id, bool& animated) {
    uint64_t str[3] = {};
    if (!at || !read((const void*)at, str, sizeof str) || str[0] > INT64_MAX || str[2] == 0 || str[2] > 512 || str[2] > str[0]) return false;
    char url[513] = {};
    if (!read((const void*)str[1], url, (size_t)str[2])) return false;
    const char* p = strstr(url, "/emojis/");
    if (!p) return false;
    p += 8;
    id = 0;
    while (*p >= '0' && *p <= '9') id = id * 10 + (uint64_t)(*p++ - '0');
    animated = strncmp(p, ".gif", 4) == 0 || strstr(p, "animated=true") != nullptr;
    return id != 0;
}

// Whether a menu builder's argument can be a Discord id: a time since 2015 in the upper bits, so not a
// pointer, a count or a tag.
inline bool menu_is_id(uint64_t v) { return v > (1ull << 50) && v < (1ull << 62); }
// The arguments (user, Option<server>) of the user and the profile menu: the server's id counts when
// the tag's low byte says there is one.
inline bool menu_ids_ok(uint64_t user, uint64_t has_guild, uint64_t guild) {
    return menu_is_id(user) && (!(has_guild & 0xff) || menu_is_id(guild));
}
