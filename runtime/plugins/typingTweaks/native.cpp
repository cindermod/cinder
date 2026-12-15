// TypingTweaks' alternativeFormatting: with more than three people typing, Phoenix's typing bar says
// "**Several people** are typing...". Vencord shows "A, B, and N others are typing..." instead;
// Cinder swaps the text through a SmolStr filter (core/smolstr.h), the plugin's typingSeveralText()
// giving the replacement (JS: the selected channel's typing users). The names and "and N others"
// stay in Phoenix's bold run, without role colours or avatars.
#include <cstdint>
#include <cstring>
#include <string>
#include "core/plugins.h"
#include "core/settings.h"
#include "core/smolstr.h"

extern void vp_log(const char* fmt, ...);
bool cinder_js_typing_several(std::string& out);   // core/js.cpp

namespace {

// Phoenix builds the bar from the intl string "**Several people** are typing...": a bold run
// "Several people", then " are typing...", and the whole text once more (seen live: all three
// through SmolStr::new on the UI thread, every time the bar is drawn).
const char kRun[] = "Several people";
const char kWhole[] = "Several people are typing...";
const char kTail[] = " are typing...";

template <size_t N> bool is(const char* p, size_t len, const char (&s)[N]) { return len == N - 1 && memcmp(p, s, len) == 0; }

bool filter(const char* ptr, size_t len, std::string& out) {
    bool run = is(ptr, len, kRun), whole = !run && is(ptr, len, kWhole);
    if (!run && !whole) return false;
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
    vp_log("TypingTweaks: several-users text %s", ok ? "on" : "off (SmolStr::new not found)");
}

}  // namespace

static NativePatch reg{"TypingTweaks", start};
