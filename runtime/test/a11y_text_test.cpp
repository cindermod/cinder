// platform/linux/a11y_text.cpp with the real marks of core/inline_icons.cpp and core/word_mark.h: what a screen reader
// gets of a text with icons, an icon's tooltip, MessageLogger's marks or NUL in it. Run from runtime/: sh test/a11y_text_test.sh
#include "core/inline_icons.cpp"
#include "platform/linux/a11y_text.cpp"

#include <cstdio>

// ---- what they call
static int64_t g_role_field = 0x7c;
static bool g_hook_ok = true;
static std::string g_log;
void vp_log(const char* f, ...) { g_log = f; }
int64_t cinder_field(const char*, int64_t absent) { return absent; }
int64_t cinder_field_opt(const char* name, int64_t absent) { return strcmp(name, "a11y_node_role") ? absent : g_role_field; }
static uint8_t g_fn_byte;
uint8_t* cinder_symbol(const char*) { return &g_fn_byte; }
uint8_t* cinder_symbol_opt(const char*) { return &g_fn_byte; }
static int g_sets = 0;
static std::string g_got;
static uint8_t g_got_kind = 0;
static void real_set(uint8_t*, uint8_t, uint8_t* value) {
    g_sets++;
    g_got_kind = value[0];
    g_got.clear();
    if (value[0] == 3) { char* p; size_t n; memcpy(&p, value + 0x10, 8); memcpy(&n, value + 0x18, 8); g_got.assign(p, n); }
}
bool cinder_hook(const char* name, void*, void** orig) {
    if (!g_hook_ok || strcmp(name, "a11y_node_set")) return false;
    *orig = (void*)&real_set;
    return true;
}
MH_STATUS WINAPI MH_CreateHook(void*, void*, void**) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
void native_page_request_redraw() {}
static uint32_t g_muted = 0;   // the theme's text-muted, 0: the theme can't be read
bool themes_colour(const std::string& name, uint32_t* rgba) {
    if (!g_muted || name != "text-muted") return false;
    *rgba = g_muted;
    return true;
}
void themes_on_colours(void (*)()) {}
void* modal_app() { return nullptr; }
void cinder_tooltip_region(const float*, const std::string&, const void*, void*) {}
void cinder_fetch_no_redirect(std::string, std::string, std::vector<std::pair<std::string, std::string>>, std::string, std::function<void(FetchResult)>) {}
uint8_t* os_decode_bgra(const std::string&, int, int, int&, int&) { return nullptr; }   // (platform/linux/image.cpp: no picture is loaded here)
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
const uint8_t* render_line_runs(const uint8_t*, size_t, const uint8_t* runs, size_t, const float*, float) { return runs; }

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s: \"%s\"\n", what, g_got.c_str()); }
}

// One property of a node with this role, as accesskit passes it; the role after it.
static uint8_t set(uint8_t role, const std::string& text, uint8_t kind = 3) {
    std::vector<uint8_t> node(0x80);
    node[0x7c] = role;
    std::string buf = text;   // the String's own memory
    alignas(8) uint8_t value[0x28] = {};
    char* p = buf.data();
    size_t cap = buf.size(), n = buf.size();
    value[0] = kind;
    memcpy(value + 8, &cap, 8); memcpy(value + 0x10, &p, 8); memcpy(value + 0x18, &n, 8);
    hook_node_set(node.data(), 0xf, value);
    size_t cap_after;
    memcpy(&cap_after, value + 8, 8);
    check(cap_after == cap, "the String keeps its memory");
    return node[0x7c];
}

int main() {
    a11y_text_install();
    check(g_set == &real_set && g_role == 0x7c, "installed");
    g_paint = (PaintSvg)&real_set;   // icons can be drawn
    const std::string plain = inline_icon_marker("icons/Fire.svg", "", 0, 16);
    const std::string tip = inline_icon_marker_tip("icons/Screen.svg", "", 0, 16, "Desktop: online");
    const std::string longer = inline_icon_marker_tip("icons/Screen.svg", "", 0, 16, std::string(97, 'a') + "\xC3\xA4\xC3\xA4");
    check(plain.size() > 90 && tip.size() > plain.size(), "the markers are made");

    // An icon with one of the theme's colours: its mark in the texts stays the same, its colour follows (docs/writing-plugins.md).
    auto muted = [] { return inline_icon_marker_tip("icons/Fire.svg", "", 0x00ff00ff, 16, "", "text-muted"); };
    const std::string themed = muted();
    const Slot* slot = g_slots[g_count - 1];
    auto grey = [&](float l) { return slot->hsla[1] == 0 && slot->hsla[2] > l - 0.01f && slot->hsla[2] < l + 0.01f && slot->hsla[3] == 1; };
    follow_theme();
    check(slot->theme == "text-muted" && slot->hsla[1] == 1, "no theme known: the colour that came with it");
    const int slots = g_count;
    for (uint32_t c : {0x333333ffu, 0xccccccffu, 0x333333ffu}) {
        g_muted = c;
        follow_theme();
        check(grey(c == 0x333333ff ? 0.2f : 0.8f), "the theme's, and after a change the new one");
        check(muted() == themed && g_count == slots, "the same mark in every theme: no slot is used up");
    }
    inline_icon_marker_tip("icons/Star.svg", "", 0x00ff00ff, 16, "", "text-muted");
    slot = g_slots[g_count - 1];
    check(grey(0.2f), "one made later has the theme's at once");
    inline_icon_marker_tip("icons/Star.svg", "", 0x00ff00ff, 16, "", "no-such-colour");
    slot = g_slots[g_count - 1];
    follow_theme();
    check(slot->hsla[1] == 1, "a name the theme doesn't have: the colour that came with it");

    set(3, "Alice");
    check(g_got == "Alice", "a plain text stays");
    set(3, "Alice " + plain);
    check(g_got == "Alice ", "an icon after a name is gone");
    set(3, plain + "Alice" + plain + "!");
    check(g_got == "Alice!", "icons before and in a text are gone");
    set(3, "Alice" + tip);
    check(g_got == "Alice Desktop: online", "an icon's tooltip is said in its place");
    set(3, "Alice" + tip + "today");
    check(g_got == "Alice Desktop: online today", "with a space to what follows");
    set(3, longer);
    check(g_got.size() <= longer.size() && g_got.substr(0, 97) == std::string(97, 'a') && (g_got.size() - 97) % 2 == 0, "a long tooltip ends with a whole character");
    const std::string full = inline_icon_marker_tip("icons/Screen.svg", "", 0, 16, std::string(200, 'b'));
    set(3, "Alice" + full + "today");   // as long as before: two spaces and as much of the tooltip as fits
    check(g_got == "Alice " + std::string(full.size() - 2, 'b') + " today", "a tooltip that fills the icon's place is said too");

    check(set(3, plain) == 14 && g_got.empty(), "a label that is only an icon is one that screen readers step over");
    check(set(3, " " + plain + " ") == 14 && g_got.empty(), "with spaces around it too");
    check(set(3, tip) == 3 && g_got == "Desktop: online", "unless the icon has a tooltip");
    check(set(18, plain) == 18 && g_got.empty(), "a button stays one");
    set(1, "Alice " + plain);
    check(g_got == "Alice " + plain, "a run of a text field stays as long as its letters are said to be");

    const std::string word = word_mark::marked("gone", word_mark::Deleted), old = word_mark::marked("before", word_mark::Edited);
    set(3, "It is " + word + " " + old + " now " + tip);
    check(g_got == "It is gone before now Desktop: online", "MessageLogger's marks behind words are gone");
    const std::string foreign = "\xE8\x91\x9B\xF3\xA0\x84\x80";   // a Han character with a selector that picks its form
    set(3, foreign);
    check(g_got == foreign, "a selector that somebody wrote stays");

    // NUL would end the connection to screen readers
    using namespace std::string_literals;
    set(3, "It\0 is said\0"s);
    check(g_got == "It is said", "a NUL is left out, the rest stays");
    set(18, "\0"s);
    check(g_got.empty(), "a text of nothing else is empty");
    set(1, "a\0b"s);
    check(g_got == "a b", "a run of a text field keeps its length");
    set(3, "a\0"s + plain + "\0b"s);
    check(g_got == "ab", "next to an icon too");
    set(3, "Alice" + inline_icon_marker_tip("icons/Screen.svg", "", 0, 16, "On\0line"s));
    check(g_got == "Alice Online", "and in an icon's tooltip");
    set(3, std::string(2u << 20, 'x') + "\0y"s);
    check(g_got.size() == (2u << 20) + 1 && g_got.back() == 'y', "at the end of a very long text as well");

    set(3, plain, 5);
    check(g_got_kind == 5, "another kind of value is passed on");
    const int before = g_sets;
    set(3, "");
    check(g_sets == before + 1, "every property arrives");

    g_set = nullptr;
    g_role_field = 0;
    a11y_text_install();
    check(!g_set && g_log.find("not found") != std::string::npos, "no role field: off, and the log says so");
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
