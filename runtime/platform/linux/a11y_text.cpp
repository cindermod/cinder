// What a screen reader gets of the text Cinder has put marks in: MessageLogger's behind each word of deleted and old
// text (core/word_mark.h) and those of icons and images (core/inline_icons.cpp). Nobody sees them, but in an element's
// name they are read out as nothing, or stand between its letters.
//
// Every property of an accessibility node (accesskit's) goes through one function, a11y_node_set(node, property,
// &value): its texts lose the marks there. Phoenix only makes these nodes while a screen reader (or another client of
// the accessibility bus) listens, so without one this costs nothing.
//
// Checked by the scan (scanner/src/finders/access.rs): value is {u8 kind, String at +8}, kind 3 a String {capacity,
// pointer, length}; the node keeps its role in the byte a11y_node_role.
#include <cstdint>
#include <cstring>
#include <string>
#include "MinHook.h"
#include "core/hook_batch.h"
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/symbols.h"
#include "core/word_mark.h"

namespace {

using NodeSet = void (*)(uint8_t* node, uint8_t property, uint8_t* value);
NodeSet g_set = nullptr;
size_t g_role = 0;
constexpr uint8_t kString = 3;
// accesskit's roles: a run of a text field says how long each of its letters is, so its text has to stay as it is. A
// container without a name of its own is one that screen readers step over.
constexpr uint8_t kTextRun = 1, kLabel = 3, kGenericContainer = 14;

void hook_node_set(uint8_t* node, uint8_t property, uint8_t* value) {
    if (value[0] == kString) {
        char* text;
        size_t n;
        memcpy(&text, value + 0x10, 8);
        memcpy(&n, value + 0x18, 8);
        // every mark holds a character of plane 14 (F3 A0 ..)
        if (n >= 4 && n < 1u << 20 && node[g_role] != kTextRun && memchr(text, 0xF3, n)) {
            std::string s(text, n);
            const bool icons = inline_icons_spoken(s), words = word_mark::strip(s);
            if ((icons || words) && s.size() <= n) {
                if (s.find_first_not_of(' ') == std::string::npos) s.clear();
                memcpy(text, s.data(), s.size());
                n = s.size();
                memcpy(value + 0x18, &n, 8);
                if (!n && node[g_role] == kLabel) node[g_role] = kGenericContainer;   // only an icon: nothing to say
            }
        }
    }
    g_set(node, property, value);
}

}  // namespace

void a11y_text_install() {
    const int64_t role = cinder_field_opt("a11y_node_role", 0);
    if (!cinder_symbol_opt("a11y_node_set") || role < 0x70 || role > 0x100) {
        vp_log("screen reader text: a11y_node_set not found on this build, names keep Cinder's marks");
        return;
    }
    g_role = (size_t)role;
    if (!cinder_hook("a11y_node_set", (void*)&hook_node_set, (void**)&g_set)) vp_log("screen reader text: hook failed, names keep Cinder's marks");
}
