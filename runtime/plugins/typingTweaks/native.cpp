// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// TypingTweaks. On Windows through a SmolStr filter (core/smolstr.h) on the strings Phoenix makes for its
// typing bar; on Linux, where the bar's text never goes through SmolStr::new, in the function that makes
// the text's parts (typing_segments, core/typing_segments.h):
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
#include "core/features.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"
#include "core/typing_runs.h"
#include "core/typing_segments.h"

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

#ifndef __linux__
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

void start() {
    bool ok = cinder_smolstr_filter(filter);
    if (!ok) cinder_symbol_unchecked("smolstr_new");   // (looked up once, maybe before: said again for core/features.h)
    cinder_feature_says(ok);
    vp_log("TypingTweaks: several-users text %s", ok ? "on" : "off (SmolStr::new not found)");
}
#else
// Phoenix asks for the parts when who is typing changed, and keeps them until it does again: so an answer that JS is too
// busy for is asked for again, for a few milliseconds.
template <class Ask> bool ask(Ask&& a) {
    for (int i = 0; i < 4; i++) {
        if (a()) return true;
        Sleep(1);
    }
    return false;
}

// parts(out: Vec<{String, bool bold}>*, u8 kind, &[Arc<str>] who is typing, how many) -> out
using parts_t = typing_segments::Vec* (*)(typing_segments::Vec* out, uint64_t kind, const void* names, size_t count);
parts_t g_parts = nullptr;

typing_segments::Vec* parts_hook(typing_segments::Vec* out, uint64_t kind, const void* names, size_t count) {
    typing_segments::Vec* r = g_parts(out, kind, names, count);
    // Another view asks for this text too: only the bar under the message box is changed.
    const char* site = ui_inject_current_site();
    if (!site || strcmp(site, "typing") != 0 || !cinder_plugin_enabled("TypingTweaks", false) || !typing_segments::usable(*out)) return r;
    static const auto alloc = (void* (*)(size_t, size_t))cinder_symbol_opt("rust_alloc");
    static const auto dealloc = (void (*)(void*, size_t, size_t))cinder_symbol_opt("rust_dealloc");
    if (typing_segments::is_several(*out)) {
        std::string text;
        if (!cinder_setting_bool("TypingTweaks", "alternativeFormatting", true) || !ask([&] { return cinder_js_typing_several(text); }) || text.empty()) return r;
        typing_runs::Names who;
        std::string a;
        const bool known = ask([&] { return cinder_js_typing_several_names(text, a); }) && typing_runs::read_names(a, &who);
        if (typing_segments::put_several(*out, text, known ? &who : nullptr, alloc, dealloc)) {
            static bool logged = false;
            if (!logged) logged = true, vp_log("TypingTweaks: several people typing are named");
        }
        return r;
    }
    if (!cinder_setting_bool("TypingTweaks", "showAvatars", true)) return r;
    for (size_t i = 0; i < out->len; i++) {   // the names are the bold parts
        typing_segments::Part& p = out->ptr[i];
        std::string d;
        if (!p.bold || p.len == 0 || p.len > 400) continue;
        if (!ask([&] { return cinder_js_typing_decorate(std::string(p.ptr, p.len), d); }) || d.empty()) continue;
        static int logged = 0;
        if (logged++ < 3) vp_log("TypingTweaks: avatars in the typing bar (%zu -> %zu bytes)", p.len, d.size());
        typing_segments::set_text(p, d, alloc, dealloc);
    }
    return r;
}

void start() {
    const bool ok = cinder_hook("typing_segments", (void*)&parts_hook, (void**)&g_parts);
    vp_log("TypingTweaks: the typing bar's text %s", ok ? "on" : "off (not found on this version of Discord)");
}
#endif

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
// and ui_inject's site name; no struct offsets. Linux: the parts' layout, which the finder reads from the code.
static NativePatch reg{"TypingTweaks", start, true, "text.typing"};
