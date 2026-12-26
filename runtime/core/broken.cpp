#include "core/broken.h"

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <vector>
#include "json.hpp"
#include "core/log.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

using json = nlohmann::json;

namespace {
constexpr size_t kMaxBytes = 64 * 1024, kMaxEntries = 200, kMaxNames = 100, kMaxName = 64, kMaxWhy = 200;

bool starts(const std::string& s, const char* prefix) { return s.rfind(prefix, 0) == 0; }

template <size_t N> bool one_of(const std::string& s, const char* const (&list)[N]) {
    return std::any_of(std::begin(list), std::end(list), [&](const char* x) { return s == x; });
}

const std::string* text_of(const json& e, const char* key) {
    auto it = e.find(key);
    return it != e.end() && it->is_string() ? it->get_ptr<const std::string*>() : nullptr;
}

bool plain(const std::string& s, size_t max) {
    return s.size() <= max && std::all_of(s.begin(), s.end(), [](unsigned char c) { return c >= 0x20 && c < 0x7f; });
}

// A list of names, absent = none. false: not a list of names, and then the whole entry is ignored.
bool names_of(const json& e, const char* key, std::vector<std::string>& out) {
    auto it = e.find(key);
    if (it == e.end()) return true;
    if (!it->is_array() || it->size() > kMaxNames) return false;
    for (const json& n : *it) {
        if (!n.is_string()) return false;
        const std::string& s = n.get_ref<const std::string&>();
        if (s.empty() || !plain(s, kMaxName)) return false;
        out.push_back(s);
    }
    return true;
}

std::string version_of(const std::string& build) { return starts(build, "phoenix-") ? build.substr(8) : build; }

BrokenList& current() { static BrokenList list; return list; }

const char* platform_name() {
#if defined(_WIN32)
    return "windows";
#elif defined(__APPLE__)
    return "macos";
#elif defined(__linux__)
    return "linux";
#else
    return "unknown";
#endif
}
}  // namespace

bool cinder_broken_needed_plugin(const std::string& name) {
    static const char* const kNames[] = {"Settings", "Updater", "NoTrack"};
    return one_of(name, kNames);
}

bool cinder_broken_needed_feature(const std::string& name) {
    static const char* const kNames[] = {"core", "wait", "fetch", "rest", "links", "notice", "notify", "toast", "updater",
                                         "gateway.events", "gateway.rewrite", "slot.settingsFooter"};
    return starts(name, "settings.") || starts(name, "http.") || one_of(name, kNames);
}

// By prefix where the names belong together or are put together at run time ("ui_" + widget,
// "crash_reports_gate_branch_" + n). test/broken_needed_test.mjs compares this with the groups in
// patcher/cinder_symbols.py.
bool cinder_broken_needed_symbol(const std::string& name) {
    if (name == "ui_site_settings_footer") return true;                        // the Settings plugin's text
    if (starts(name, "ui_site_") || starts(name, "ui_node_")) return false;   // plugins' elements
    static const char* const kPrefixes[] = {"crash_reports_", "gateway_", "rest_", "tokio_", "rust_", "settings_", "ui_", "shown_notice_"};
    static const char* const kNames[] = {"bytes_static_clone", "message_notice_new", "global_banner_new", "string_clone", "scroll_handle_new", "smolstr_new",
                                         "toast_show", "theme_current"};   // (toasts are shown from the hook on theme_current)
    return std::any_of(std::begin(kPrefixes), std::end(kPrefixes), [&](const char* p) { return starts(name, p); }) || one_of(name, kNames);
}

BrokenList cinder_broken_parse(const std::string& text, const std::string& platform, const std::string& build) {
    BrokenList out;
    if (text.size() > kMaxBytes || build.empty()) return out;
    const json j = json::parse(text, nullptr, false);
    if (!j.is_object()) return out;
    auto format = j.find("format"), entries = j.find("entries");
    if (format == j.end() || !format->is_number_integer() || *format != 1) return out;
    if (entries == j.end() || !entries->is_array() || entries->size() > kMaxEntries) return out;
    for (const json& e : *entries) {
        if (!e.is_object()) continue;
        if (e.contains("type") && (!text_of(e, "type") || *text_of(e, "type") != "off")) continue;
        const std::string *on = text_of(e, "platform"), *version = text_of(e, "build"), *why = text_of(e, "why");
        if (!on || *on != platform || !version || version_of(*version) != version_of(build)) continue;
        std::vector<std::string> plugins, features, symbols;
        if (!names_of(e, "plugins", plugins) || !names_of(e, "features", features) || !names_of(e, "symbols", symbols)) continue;
        const std::string reason = why && plain(*why, kMaxWhy) ? *why : std::string();
        for (const std::string& n : plugins) {
            if (cinder_broken_needed_plugin(n)) out.refused++;
            else out.plugins.emplace(n, reason);
        }
        for (const std::string& n : features) {
            if (cinder_broken_needed_feature(n)) out.refused++;
            else out.features.emplace(n, reason);
        }
        for (const std::string& n : symbols) {
            if (cinder_broken_needed_symbol(n)) out.refused++;
            else out.symbols.insert(n);
        }
    }
    return out;
}

const BrokenList& cinder_broken() { return current(); }

void cinder_broken_apply(const std::filesystem::path& dir) {
    try {
        if (dir.empty()) return;
        // (Linux reads this before Discord's main(): a pipe with nobody at its other end would hold it there for ever)
        std::error_code ec;
        if (!std::filesystem::is_regular_file(dir / "blocked.json", ec)) return;
        std::ifstream f(dir / "blocked.json", std::ios::binary);
        if (!f) return;
        std::string text(kMaxBytes + 1, '\0');
        f.read(text.data(), (std::streamsize)text.size());
        text.resize((size_t)f.gcount());
        BrokenList list = cinder_broken_parse(text, platform_name(), *cinder_release() ? cinder_release() : cinder_build());
        for (const auto& p : list.plugins) cinder_plugin_block(p.first);
        for (const std::string& s : list.symbols) cinder_symbol_block(s);
        cinder_native_patches_skip(cinder_plugin_blocked);
        if (!list.plugins.empty() || !list.features.empty() || !list.symbols.empty() || list.refused)
            vp_log("off in this version of Discord until Cinder is updated: %zu plugin(s), %zu feature(s), %zu symbol(s); %d refused",
                   list.plugins.size(), list.features.size(), list.symbols.size(), list.refused);
        current() = std::move(list);
    } catch (...) {
        vp_log("blocked.json could not be used");
    }
}
