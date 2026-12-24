#pragma once
// Which plugin elements change colour under the mouse ("hbg" in a slot's description, js/cinder/ui.js),
// and in which slot each one is, so the UI thread can redraw that slot by itself. Asking JS instead
// would wait for its queue, which chat events share, and a render: seconds on a busy machine.
#include <cstdint>
#include <string>
#include <unordered_map>
#include "json.hpp"

class HoverColors {
public:
    // The slot's new description, nullptr when it was removed.
    void set_slot(const std::string& name, const nlohmann::json* node) {
        std::erase_if(slot_of_, [&](const auto& e) { return e.second == name; });
        if (node) add(name, *node, 0);
    }
    // The slot of the element with this click id, nullptr when it keeps its colour under the mouse.
    const std::string* slot(uint64_t id) const {
        auto it = slot_of_.find(id);
        return it == slot_of_.end() ? nullptr : &it->second;
    }

private:
    void add(const std::string& name, const nlohmann::json& n, int depth) {
        if (!n.is_object() || depth > 26) return;   // native_page.cpp's build_tree stops at 24
        if (auto h = n.find("hbg"); h != n.end())
            if (auto c = n.find("click"); c != n.end() && c->is_number_unsigned()) slot_of_[c->get<uint64_t>()] = name;
        if (auto c = n.find("c"); c != n.end() && c->is_array())
            for (const auto& k : *c) add(name, k, depth + 1);
    }
    std::unordered_map<uint64_t, std::string> slot_of_;
};
