#pragma once
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

// The JS thread publishes hidden() and disabled() results. Both settings pages
// measure and draw from one snapshot, then recheck the option on activation.
namespace option_states {
struct Options {
    std::unordered_set<std::string> hidden, disabled;
    bool editable(const std::string& key) const { return !hidden.count(key) && !disabled.count(key); }
};

struct Store {
    std::mutex mu;
    std::unordered_map<std::string, Options> plugins;
    uint64_t generation = 0;
};
inline Store& store() {
    static Store s;
    return s;
}
inline uint64_t generation() {
    auto& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    return s.generation;
}
inline Options read(const std::string& plugin) {
    auto& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    const auto it = s.plugins.find(plugin);
    return it == s.plugins.end() ? Options{} : it->second;
}
inline bool editable(const std::string& plugin, const std::string& key) {
    auto& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    const auto it = s.plugins.find(plugin);
    return it == s.plugins.end() || it->second.editable(key);
}
inline bool update(const std::string& plugin, const std::vector<std::string>& hidden, const std::vector<std::string>& disabled) {
    Options next{{hidden.begin(), hidden.end()}, {disabled.begin(), disabled.end()}};
    auto& s = store();
    std::lock_guard<std::mutex> lk(s.mu);
    if (hidden.empty() && disabled.empty()) {
        if (!s.plugins.erase(plugin)) return false;
    } else {
        const auto it = s.plugins.find(plugin);
        if (it != s.plugins.end() && it->second.hidden == next.hidden && it->second.disabled == next.disabled) return false;
        s.plugins.insert_or_assign(plugin, std::move(next));
    }
    ++s.generation;
    return true;
}

// The registry can reuse a slot after a file disappears. Keep the three flags
// together so closing a page also drops its modal and pending refresh.
class OpenPages {
    struct Page { bool modal = false, refresh = true; };
    std::unordered_map<size_t, Page> pages;
public:
    bool open(size_t i) { return pages.try_emplace(i).second; }
    bool close(size_t i) {
        const auto it = pages.find(i);
        if (it == pages.end()) return false;
        const bool modal = it->second.modal;
        pages.erase(it);
        return modal;
    }
    bool show_modal(size_t i) {
        const auto it = pages.find(i);
        if (it == pages.end()) return false;
        it->second.modal = true;
        return true;
    }
    bool dismiss_modal(size_t i) {
        const auto it = pages.find(i);
        if (it == pages.end() || !it->second.modal) return false;
        pages.erase(it);
        return true;
    }
    bool inline_open(size_t i) const {
        const auto it = pages.find(i);
        return it != pages.end() && !it->second.modal;
    }
    bool take_refresh(size_t i) {
        const auto it = pages.find(i);
        return it != pages.end() && std::exchange(it->second.refresh, false);
    }
};
}   // namespace option_states
