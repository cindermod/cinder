#pragma once
// What the Plugins page says about a plugin before somebody turns it on: its privacy and security notes, and that
// nobody at Cinder checked a plugin of the user's own. js/cinder.js (describe()) prepares the notes, but a user plugin
// runs in the same JavaScript and can change that, so what the page needs to hold is decided here.
// No Phoenix and no JS in here: test/user_plugins_test.cpp runs it.
#include <cstddef>
#include <string>
#include <vector>
#include "json.hpp"

namespace plugin_notes {

// js/cinder.js has the same two (USER_SECURITY, USER_PRIVACY).
inline constexpr const char* kUnchecked = "Not checked by Cinder. It can read your messages and act as you.";
inline constexpr const char* kSilent = "Doesn't say what it does with your data.";
constexpr size_t kNotes = 5, kNoteLength = 140;   // as in js/cinder.js and tools/plugin_notes.mjs

// At most `chars` characters on at most `lines` lines, with "..." where something was left out. Every other sign that
// can start a line, and the rest of the control characters, becomes a space.
inline std::string short_text(const std::string& s, size_t chars, size_t lines) {
    std::string out;
    size_t n = 0, line = 1;
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        size_t len = c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
        std::string one = s.substr(i, len);
        i += len;
        bool breaks = one == "\n";
        if (!breaks && (c < 0x20 || c == 0x7f || one == "\xc2\x85" || one == "\xe2\x80\xa8" || one == "\xe2\x80\xa9")) one = " ";
        if (n == chars || (breaks && line == lines)) {
            while (!out.empty() && (out.back() == ' ' || out.back() == '\n')) out.pop_back();
            // (white space at the end is nothing that was left out)
            if (s.find_first_not_of(" \t\r\n", i - one.size()) == std::string::npos) return out;
            return out + "...";
        }
        if (breaks) line++;
        out += one;
        n++;
    }
    return out;
}

// A plugin's list `field` (privacy, security) in what describe() said, or remembered: only texts, on one line, no
// empty ones, none that says what the core says itself, and not too much of it.
inline std::vector<std::string> notes_of(const nlohmann::json& plugin, const char* field, size_t most = kNotes) {
    std::vector<std::string> out;
    if (!plugin.is_object() || !plugin.contains(field) || !plugin[field].is_array()) return out;
    for (const nlohmann::json& note : plugin[field]) {
        if (out.size() >= most) break;
        if (!note.is_string()) continue;
        const std::string& text = note.get_ref<const std::string&>();
        if (text.find_first_not_of(" \t\r\n") == std::string::npos || text == kUnchecked) continue;
        out.push_back(short_text(text, kNoteLength, 1));
    }
    return out;
}

struct Notes {
    bool unchecked = false;   // the page says kUnchecked, above everything the plugin says itself
    std::vector<std::string> privacy, security;
};

// user: it is one of the user's own files, whatever it says.
inline Notes read(const nlohmann::json& plugin, bool user) {
    Notes n{user, notes_of(plugin, "privacy"), notes_of(plugin, "security", user ? kNotes - 1 : kNotes)};
    // An empty list says that there is nothing to say. Anything else without a text says nothing.
    bool said = plugin.is_object() && plugin.contains("privacy") && plugin["privacy"].is_array() && plugin["privacy"].empty();
    if (user && n.privacy.empty() && !said) n.privacy.push_back(kSilent);
    return n;
}

}  // namespace plugin_notes
