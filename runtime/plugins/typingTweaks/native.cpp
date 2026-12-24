// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// TypingTweaks, through a SmolStr filter (core/smolstr.h) on the strings Phoenix makes for its
// typing bar:
// - alternativeFormatting: with more than three people typing, Phoenix's bar says "**Several
//   people** are typing...". Vencord shows "A, B, and N others are typing..." instead; the plugin's
//   typingSeveralText() gives the replacement (JS: the selected channel's typing users). Phoenix
//   draws the names and "and N others" as one bold run; it is cut into names when it is painted, for
//   their role colours (core/typing_runs.h). The avatars are in the text already.
// - showAvatars: while Phoenix builds the typing bar (ui_inject's "typing" site is running on this
//   thread), each name's own string gets an avatar marker before it (typingDecorate in JS;
//   core/inline_icons.cpp draws it, fitted into the line). Phoenix builds the bar's whole text from
//   those strings, so the marker reaches it once (decorating the whole text too drew two avatars).
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/typing_runs.h"

#include "core/log.h"
bool cinder_js_typing_several(std::string& out);   // core/js.cpp
bool cinder_js_typing_several_names(const std::string& text, std::string& out);   // core/js.cpp
bool cinder_js_typing_decorate(const std::string& text, std::string& out);   // core/js.cpp
const char* ui_inject_current_site();               // ui/ui_inject.cpp

namespace {

// Phoenix builds the bar from the intl string "**Several people** are typing...": a bold run
// "Several people", then " are typing...", and the whole text once more (seen live: all three
// through SmolStr::new on the UI thread, every time the bar is drawn).
const char kRun[] = "Several people";
const char kWhole[] = "Several people are typing...";
const char kTail[] = " are typing...";

template <size_t N> bool is(const char* p, size_t len, const char (&s)[N]) { return len == N - 1 && memcmp(p, s, len) == 0; }

// Avatars: only inside the typing bar's build, for short strings.
bool avatars(const char* ptr, size_t len, std::string& out) {
    if (len == 0 || len > 400) return false;
    const char* site = ui_inject_current_site();
    if (!site || strcmp(site, "typing") != 0) return false;
    if (!cinder_plugin_enabled("TypingTweaks", false) || !cinder_setting_bool("TypingTweaks", "showAvatars", true)) return false;
    std::string d;
    if (!cinder_js_typing_decorate(std::string(ptr, len), d) || d.empty()) return false;
    static int logged = 0;
    if (logged++ < 3) vp_log("TypingTweaks: avatars in the typing bar (%zu -> %zu bytes)", len, d.size());
    out = std::move(d);
    return true;
}

bool filter(const char* ptr, size_t len, std::string& out) {
    bool run = is(ptr, len, kRun), whole = !run && is(ptr, len, kWhole);
    if (!run && !whole) return avatars(ptr, len, out);
    if (!cinder_plugin_enabled("TypingTweaks", false) || !cinder_setting_bool("TypingTweaks", "alternativeFormatting", true)) return false;
    std::string text;   // "A, B, and N others are typing..."
    if (!cinder_js_typing_several(text) || text.empty()) return false;
    if (whole) { out = text; return true; }
    size_t t = sizeof kTail - 1;
    if (text.size() <= t || text.compare(text.size() - t, t, kTail) != 0) return false;
    out = text.substr(0, text.size() - t);   // the bold run: names and "and N others"
    return true;
}

bool hook() {
    static const bool ok = [] {
        const bool ok = cinder_smolstr_filter(filter);
        vp_log("TypingTweaks: several-users text %s", ok ? "on" : "off (SmolStr::new not found)");
        return ok;
    }();
    return ok;
}

bool start() {
#ifdef __linux__
    // There the function makes every text Phoenix shows, so it is hooked only once the plugin is on.
    if (!cinder_plugin_enabled("TypingTweaks", false)) return cinder_smolstr_can_make();
#endif
    return hook();
}

// index.ts's start(): switched on while Discord runs.
NativeHelper switched_on{"TypingTweaks", "switchedOn", [](const nlohmann::json&) -> nlohmann::json { return hook(); }, true};

}  // namespace

// Who the two names in a painted "A, B, and N others are typing..." are. From the text's paint, on the UI
// thread, so the last answer is kept for a second. False while JS is busy, and where it isn't clear.
bool typing_several_names(std::string_view text, typing_runs::Names* out) {
    static std::string last, answer;
    static unsigned long long at = 0;
    const unsigned long long now = GetTickCount64();
    if (last != text || now - at >= 1000) {
        std::string a;
        if (!cinder_js_typing_several_names(std::string(text), a)) return false;
        last = text;
        answer = std::move(a);
        at = now;
    }
    return typing_runs::read_names(answer, out);
}

// Portable: only Phoenix's own strings through SmolStr::new (identical on 2.0.101321 and 2.0.101652)
// and ui_inject's site name; no struct offsets.
static NativePatch reg{"TypingTweaks", start, true, "text.typing"};
