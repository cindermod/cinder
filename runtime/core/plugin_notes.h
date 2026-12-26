#pragma once
// What the Plugins page says about a plugin before somebody turns it on: its privacy and security notes, and that
// nobody at Cinder checked a plugin of the user's own. js/cinder.js (describe()) prepares the notes, but a user plugin
// runs in the same JavaScript and can change that, so what the page needs to hold is decided here.
// No Phoenix and no JS in here: test/user_plugins_test.cpp runs it.
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "json.hpp"
#include "core/utf8_text.h"

namespace plugin_notes {

// js/cinder.js has the same two (USER_SECURITY, USER_PRIVACY).
inline constexpr const char* kUnchecked = "Not checked by Cinder. It can read your messages and act as you.";
inline constexpr const char* kSilent = "Doesn't say what it does with your data.";
// What every plugin of the user's can do: the question says the same (js/cinder/userplugins.js, POWERS).
inline constexpr const char* kPowers[] = {"Read your messages and what you type", "Write, change and delete things in your name", "Send what it sees to anybody on the internet", "Open links, change your clipboard and keep files of its own"};
constexpr size_t kNotes = 5, kNoteLength = 140;   // as in js/cinder.js and tools/plugin_notes.mjs

enum class CharKind {
    Plain,
    Space,    // white space, line breaks and control characters: one space, however many there are
    Gone,     // can't be seen, or changes the direction of the text around it
    Joiner,   // can't be seen either, but emojis and some scripts need it between two characters: one after such a character
    Mark,     // drawn over or under the character before it, and piled up over other lines: a few on each
    Burmese,  // a mark too, but there more than three on a letter are ordinary writing
};
constexpr CharKind char_kind(uint32_t c) {
    auto in = [c](uint32_t from, uint32_t to) { return c >= from && c <= to; };
    if (c <= 0x20 || in(0x7f, 0xa0) || c == 0x1680 || in(0x2000, 0x200a) || in(0x2028, 0x2029) || c == 0x202f || c == 0x205f || c == 0x2800 || c == 0x3000) return CharKind::Space;
    if (in(0x200c, 0x200d) || c == 0xfe0f) return CharKind::Joiner;
    if (c == 0xad || c == 0x34f || c == 0x61c || in(0x115f, 0x1160) || in(0x17b4, 0x17b5) || in(0x180b, 0x180f) || c == 0x200b || in(0x200e, 0x200f) || in(0x202a, 0x202e) ||
        in(0x2060, 0x206f) || c == 0x3164 || in(0xfe00, 0xfe0e) || c == 0xfeff || c == 0xffa0 || in(0xfff0, 0xfffc) || in(0x1d173, 0x1d17a) || in(0xe0000, 0xe0fff)) return CharKind::Gone;
    if (in(0x300, 0x36f) || in(0x483, 0x489) || in(0x591, 0x5bd) || in(0x610, 0x61a) || in(0x64b, 0x65f) || c == 0x670 || in(0x730, 0x74a) || in(0x7eb, 0x7f3) || c == 0x7fd ||
        in(0x816, 0x819) || in(0x81b, 0x823) || in(0x825, 0x827) || in(0x829, 0x82d) || in(0x859, 0x85b) || in(0x898, 0x89f) || in(0x8ca, 0x8e1) || in(0x8e3, 0x8ff) || in(0x951, 0x954) || in(0x6d6, 0x6dc) || in(0x6df, 0x6e4) || in(0x6e7, 0x6e8) ||
        in(0x6ea, 0x6ed) || c == 0xe31 || in(0xe34, 0xe3a) || in(0xe47, 0xe4e) || c == 0xeb1 || in(0xeb4, 0xebc) || in(0xec8, 0xece) || in(0xf71, 0xf84) || in(0xf8d, 0xf97) || in(0xf99, 0xfbc) || in(0x1ab0, 0x1aff) || in(0x1cd0, 0x1cd2) || in(0x1cd4, 0x1ce0) || in(0x1ce2, 0x1ce8) ||
        c == 0x1ced || c == 0x1cf4 || in(0x1cf8, 0x1cf9) || in(0x1dc0, 0x1dff) || in(0x20d0, 0x20ff) || in(0x2cef, 0x2cf1) || in(0x2de0, 0x2dff) || in(0x302a, 0x302f) || in(0x3099, 0x309a) || c == 0xa66f || in(0xa674, 0xa67d) ||
        in(0xa69e, 0xa69f) || in(0xa8e0, 0xa8f1) || in(0xfe20, 0xfe2f)) return CharKind::Mark;
    if (in(0x102b, 0x103e) || in(0x1056, 0x1059) || in(0x105e, 0x1060) || in(0x1062, 0x1064) || in(0x1067, 0x106d) || in(0x1071, 0x1074) || in(0x1082, 0x108d) || c == 0x108f ||
        in(0x109a, 0x109d) || c == 0xa9e5 || in(0xaa7b, 0xaa7d)) return CharKind::Burmese;
    return CharKind::Plain;
}

// Text without what can't be seen, what turns the text around it, and towers of accents: a plugin's own words stand next
// to Cinder's. Only '\n' is left of the signs that start a line. one_line: that is a space too, and spaces don't pile up.
inline std::string visible_text(const std::string& text, bool one_line) {
    const std::string s = utf8_repair(text);
    std::string out;
    size_t accents = 0, marks = 0;   // on the character before: at most 3, and 8 with the Burmese signs
    enum { No, Any, ZeroWidth, Selector } joins = No;   // which joiner may follow the character before
    for (size_t i = 0; i < s.size();) {
        const unsigned char b = (unsigned char)s[i];
        const size_t at = i, len = b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
        uint32_t c = len == 1 ? b : b & (0x7f >> len);
        for (size_t k = 1; k < len; k++) c = c << 6 | ((unsigned char)s[i + k] & 0x3f);
        i += len;
        const CharKind kind = char_kind(c);
        if (kind == CharKind::Gone) continue;
        if (kind == CharKind::Joiner && (joins == No || (joins == ZeroWidth && c == 0xfe0f) || (joins == Selector && c != 0xfe0f))) continue;
        if (kind == CharKind::Mark && ++accents > 3) continue;
        if ((kind == CharKind::Mark || kind == CharKind::Burmese) && ++marks > 8) continue;
        if (kind == CharKind::Plain) accents = marks = 0;
        // (Latin, Greek, Cyrillic and Hebrew letters need no joiner; an emoji can have its selector and then one)
        // The signs for copyright and registered, and what a keycap begins with, are only an emoji with the selector.
        const bool sign = (c >= '0' && c <= '9') || c == '#' || c == '*' || c == 0xa9 || c == 0xae;
        joins = kind == CharKind::Joiner ? (c == 0xfe0f && joins == Any ? ZeroWidth : No) : sign ? Selector : kind != CharKind::Space && c >= 0x600 ? Any : No;
        if (kind != CharKind::Space) out.append(s, at, len);
        else if (c == '\n' && !one_line) out += '\n';
        else if (!one_line || (!out.empty() && out.back() != ' ')) out += ' ';
    }
    if (one_line && !out.empty() && out.back() == ' ') out.pop_back();
    return out;
}

// At most `chars` characters on at most `lines` lines, with "..." where something was left out. Every other sign that
// can start a line, and the rest of the control characters, becomes a space. lines 0: one line, whose line breaks are spaces.
inline std::string short_text(const std::string& text, size_t chars, size_t lines) {
    const std::string s = visible_text(text, lines == 0);
    std::string out;
    size_t n = 0, line = 1;
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        size_t len = c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
        std::string one = s.substr(i, len);
        i += len;
        bool breaks = one == "\n";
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

// The name of a plugin or of one of its authors, where it stands on a page.
inline std::string short_name(const std::string& name) {
    std::string s = short_text(name, 60, 0);
    return s.empty() ? "?" : s;
}

// A plugin's list `field` (privacy, security) in what describe() said, or remembered: only texts, on one line, no
// empty ones, none that says what the core says itself, and not too much of it.
inline std::vector<std::string> notes_of(const nlohmann::json& plugin, const char* field, size_t most = kNotes) {
    std::vector<std::string> out;
    if (!plugin.is_object() || !plugin.contains(field) || !plugin[field].is_array()) return out;
    for (const nlohmann::json& note : plugin[field]) {
        if (out.size() >= most) break;
        if (!note.is_string()) continue;
        // (cleaned first: a text of invisible signs is none, and kUnchecked with one in it is still kUnchecked)
        std::string text = short_text(note.get_ref<const std::string&>(), kNoteLength, 0);
        if (!text.empty() && text != kUnchecked) out.push_back(std::move(text));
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
