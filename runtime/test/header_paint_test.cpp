// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// plugins/messageLogger/render.cpp: from which painted texts the colour of the role headers in the member list is learned.
// The texts go through the paint hooks' own entry, laid out in memory as Phoenix has them, and through the one of Linux.
// Run from runtime/: test\mention_color_test.cmd, or sh test/mention_color_test.sh
#define CINDER_PAINT_LINES
#include "plugins/messageLogger/render.cpp"

#include <cstdarg>
#include <string>

// ---- what render.cpp calls
bool cinder_plugin_enabled(const char*, bool) { return false; }
bool role_colors_names() { return true; }
static int g_asked = 0;
int32_t role_colors_name(const char* kind, const char* name, size_t n) {
    g_asked++;
    return !strcmp(kind, "roleHeader") && std::string(name, n) == "Admins" ? 0x00ff00 : -1;
}
bool msglog_overlay() { return false; }
void* grey_images_painting_all() { return nullptr; }   // no deleted message is drawn here
uint32_t themes_token(void*, const char*, uint32_t fallback) { return fallback; }
bool themes_colour(const std::string&, uint32_t*) { return false; }
void themes_on_colours(void (*)()) {}
bool shiki_active() { return false; }
bool shiki_code_color(const float*, float*) { return false; }
static int g_themes_told = 0;
std::string themes_header_color(uint32_t) { g_themes_told++; return {}; }
static int g_redraws = 0;
void native_page_request_redraw() { g_redraws++; }
void inline_icons_paint(uint8_t*, uint8_t, void*, void*) {}
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }   // no allocator: no typing text is split here
bool cinder_setting_bool(const char*, const char*, bool def) { return def; }
void* native_alloc(size_t, size_t) { return nullptr; }
bool typing_several_names(std::string_view, typing_runs::Names*) { return false; }
bool cinder_js_after_fault() { return false; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
void* make_prehook_stub(void*, uintptr_t, void**) { return nullptr; }
void vp_log(const char*, ...) {}
#ifdef _WIN32
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_ERROR_NOT_INITIALIZED; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
#else   // instead of platform/linux/win32.cpp, which doesn't build on macOS: no text here faults
CinderFaultGuard::CinderFaultGuard() : prev(nullptr) {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
void Sleep(DWORD) {}
HANDLE CreateThread(void*, size_t, DWORD (*)(void*), void*, DWORD, DWORD*) { return nullptr; }
#endif

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

struct Hsl { float c[4]; };
static const Hsl kChat = {{0.6667f, 0.0400f, 0.9500f, 1}};      // an ordinary message in a dark theme
static const Hsl kHeader = {{0.6667f, 0.1626f, 0.6020f, 1}};    // #8989aa: a tinted theme's headers
static const Hsl kViolet = {{0.7456f, 0.4935f, 0.6980f, 1}};    // #b08cd8: no grey at all

// One text with one colour. True if it was painted in another colour than it was laid out with.
struct Text {
    alignas(8) uint8_t state[0xa0] = {}, run[kRunSize] = {};
    Text(const std::string& t, const Hsl& c) {
        uint32_t len = (uint32_t)t.size();
        memcpy(run + kRunLen, &len, 4);
        memcpy(run + kRunColor, c.c, 16);
        uint8_t* line = state + 0x38;   // the only line, inline
        uint8_t* runs = run;
        size_t one = 1;
        memcpy(state + 0x30, &one, 8);
        memcpy(line + kLineRuns, &runs, 8);
        memcpy(line + kLineRunsLen, &one, 8);
        line[kLineText] = (uint8_t)t.size();   // a SmolStr of at most 23 bytes
        memcpy(line + kLineText + 1, t.data(), t.size());
    }
    bool green() const { float h; memcpy(&h, run + kRunColor, 4); return h > 0.33f && h < 0.34f; }
};
static const std::string kCount = " \xE2\x80\x94 3", kBareCount = "\xE2\x80\x94 3", kHardCount = "\xC2\xA0\xE2\x80\x94 3";   // (U+00A0 before the dash)

// A text of the user interface (TextLayout) at a place.
static bool ui(const std::string& t, const Hsl& c, float x, float y, bool placed = true) {
    Text p(t, c);
    float box[5] = {x, y, 60, 16, 16};   // x, y, width, height, line height
    p.state[0x7c] = placed;
    memcpy(p.state + 0x80, box, sizeof box);
    on_text_paint_inner(0, (uintptr_t)p.state, 0);
    return p.green();
}
// A line of a message (WrappedLine).
static bool message(const std::string& t, const Hsl& c) {
    Text p(t, c);
    on_text_paint_inner(1, (uintptr_t)(p.state + 0x38), 0);
    return p.green();
}
// A part of a message's line that has a style of its own ("**Admins** and more").
static bool span(const std::string& t, const Hsl& c) {
    Text p(t, c);
    alignas(8) uint8_t self[0x40] = {}, layout[0x20] = {}, stack[0x50] = {};
    uint8_t* arc = layout;
    uint8_t* runs = p.run;
    size_t one = 1;
    memcpy(self + 0x20, &arc, 8);
    memcpy(self + 0x28, p.state + 0x38 + kLineText, 24);
    memcpy(stack + 0x40, &runs, 8);
    memcpy(stack + 0x48, &one, 8);
    on_text_paint_inner(4, (uintptr_t)self, 0);
    on_text_paint_inner(3, (uintptr_t)(layout + 0x10), (uintptr_t)stack);
    return p.green();
}
// Linux: every line, of the interface or of a message, comes the same way and has a place.
static bool line(const std::string& t, const Hsl& c, float x, float y) {
    Text p(t, c);
    const float origin[2] = {x, y};
    const uint8_t* r = render_line_runs((const uint8_t*)t.data(), t.size(), p.run, 1, origin, 16);
    if (!r) return false;
    float h;
    memcpy(&h, r + kRunColor, 4);
    return h > 0.33f && h < 0.34f;
}
static bool header(const Hsl& c, float y = 100) {
    bool yes = ui("Admins", c, 900, y);
    ui(kCount, c, 948, y);
    return yes;
}
static void reset() {
    header_color::theme_changed();
    ui("something else", kChat, 0, 0);
    g_themes_told = 0;
}

// CharacterCounter's number (core/counter_color.h): the colour it is painted in, -1 for the one it was laid out with.
static int32_t counter(const std::string& t, bool in_message = false) {
    Text p(t, kHeader);
    if (in_message) on_text_paint_inner(1, (uintptr_t)(p.state + 0x38), 0);
    else p.state[0x7c] = 1, on_text_paint_inner(0, (uintptr_t)p.state, 0);
    for (int32_t rgb : {counter_color::kYellow, counter_color::kOrange, counter_color::kRed, counter_color::kPlain}) {
        float want[3], got[3];
        rgb_to_hsl(rgb, &want[0], &want[1], &want[2]);
        memcpy(got, p.run + kRunColor, sizeof got);
        if (!memcmp(want, got, sizeof got)) return rgb;
    }
    return -1;
}

int main() {
    using namespace counter_color;
    show(2000, 4000, true);
    check(counter("2000/4000") == kYellow && counter("2001/4000") == -1, "the counter's number has its colour, another one hasn't");
    check(counter("2000/4000", true) == -1, "nor has a message that reads the same");
    show(3000, 4000, true);
    check(counter("3000/4000") == kOrange, "orange from 75 percent");
    show(4100, 4000, true);
    check(counter("4100/4000") == kRed, "red past the limit");
    show(4100, 4000, false);
    check(counter("4100/4000") == kPlain, "one colour when the effects are off");
    show(1, 4000, true);
    check(counter("1/4000") == -1, "a theme that isn't known yet leaves Phoenix's colour");
    hide();
    check(counter("1/4000") == -1 && counter("4100/4000") == -1, "nothing once the counter is gone");
    // Messages teach nothing.
    reset();
    check(!message("Admins", kChat), "a message with a role's name keeps its colour");
    message(kBareCount, kChat);
    check(!message("Admins", kChat), "so does one after a message that looks like a header's count");
    check(!message(kBareCount, kChat) && !message("Admins", kChat), "and one between two of them");
    message("Admins \xE2\x80\x94 12", kChat);
    check(!message("Admins", kChat), "and one after \"Admins - 12\"");
    span("Admins", kChat);
    span(kCount, kChat);
    check(!span("Admins", kChat) && !message("Admins", kChat), "and one after a bold name with a count, on one line");
    check(g_themes_told == 0, "the theme isn't searched for the colour of a message");

    // Nor do texts of the user interface that aren't a header.
    reset();
    ui(kCount, kChat, 900, 100);
    check(!ui("Admins", kChat, 900, 100), "a count alone");
    ui(kBareCount, kChat, 900, 120);
    check(!ui("Admins", kChat, 900, 140), "a count in the row below");
    ui(kCount, kChat, 700, 140);
    check(!ui("Admins", kChat, 900, 140), "a count to the left");
    ui("in between", kChat, 940, 140);
    ui(kCount, kChat, 990, 140);
    check(!ui("Admins", kChat, 900, 140), "another text in between");
    message("a message", kChat);
    ui(kCount, kChat, 990, 140);
    check(!ui("Admins", kChat, 900, 140), "a message in between");
    ui("Admins", kViolet, 900, 140);
    ui(kCount, kHeader, 948, 140);
    check(!header_color::known(kHeader.c) && !header_color::known(kViolet.c), "a count in another colour");
    ui("Friends", kViolet, 900, 140);
    ui(kCount, kViolet, 948, 140);
    check(!ui("Admins", kViolet, 900, 140), "a name that is no role's");
    ui("Admins", kViolet, 900, 140, false);
    ui(kCount, kViolet, 948, 140);
    check(!ui("Admins", kViolet, 900, 140), "a name at no known place");
    check(g_themes_told == 0, "the theme isn't searched for any of these");

    // Phoenix 2.0.102204 has a space that doesn't break before the dash. In a tinted theme only the pair tells the colour.
    for (bool linux : {false, true}) {
        reset();
        header_color::forget_columns();
        auto paint = [&](const std::string& t, float x) { return linux ? line(t, kViolet, x, 100) : ui(t, kViolet, x, 100); };
        paint("Admins", 900);
        paint(kHardCount, 948);
        check(paint("Admins", 900), linux ? "a header whose count begins with U+00A0, on Linux" : "a header whose count begins with U+00A0");
    }

    // A header does, in every kind of colour.
    const Hsl colors[] = {kHeader, kViolet, kChat};
    for (const Hsl& c : colors) {
        reset();
        check(!message("Admins", kHeader), "gray chat stays unchanged");
        check(!span("Admins", kHeader) && !ui("Admins", kHeader, 900, 100, false), "nor a gray part of a message, or a gray text at no known place");
        header(c);
        check(header(c), "a header is coloured once it was painted with its count");
        check(g_themes_told == 1, "and the theme is searched once");
        message(kBareCount, kChat);
        check(!message("Admins", kChat), "a message in any colour stays as it is, also the headers' own");
        check(header(c), "and the headers go on");
        header_color::theme_changed();
        check(!message("Admins", kHeader), "gray chat stays unchanged");
        check(!span("Admins", kHeader) && !ui("Admins", kHeader, 900, 100, false), "nor a gray part of a message, or a gray text at no known place");
        check(!message("Admins", kChat), "a message after a change of theme, before a header was seen");
        check(ui("Admins", c, 900, 100) == (&c == &colors[0]), "a header's colour from before is forgotten, only the greys count");
        header_color::learn(header_color::rgba_of(kChat.c));   // ui/themes.cpp: the new theme's headers have this one
        check(!message("Admins", kChat), "nor is a message coloured if the new theme's headers have its colour");
        check(ui("Admins", kChat, 900, 100), "but a header is, at once");
        header_color::theme_changed();
        const Hsl other = {{0.6f, 0.05f, 0.5f, 1}};
        header(other);
        check(header(other), "after a change of theme too");
        check(!message("Admins", kChat) && !message("Admins", c), "and messages stay as they are, also in the old colour");
    }

    // Vencord colours the whole header, so the number of members has the role's colour too.
    for (const Hsl& c : colors) {
        reset();
        header(c);
        check(ui("Admins", c, 900, 100) && ui(kCount, c, 948, 100), "a coloured header's count is coloured");
        check(!ui(kCount, c, 948, 100), "a count alone is not");
        ui("Admins", c, 900, 100);
        check(!ui(kCount, c, 948, 140), "nor one in another row");
        ui("Admins", c, 900, 100);
        ui("in between", c, 920, 100);
        check(!ui(kCount, c, 948, 100), "nor one after another text");
        ui("Friends", c, 900, 100);
        check(!ui(kCount, c, 948, 100), "nor that of a group without a colour");
        ui("Admins", c, 900, 100);
        check(!message(kBareCount, c), "nor a message");
        // The colour stays in a text that is laid out once: both are painted again as they are now.
        const Hsl green = {{1 / 3.0f, 1, 0.5f, 1}};
        g_themes_told = 0;
        ui("Admins", green, 900, 100);
        ui(kCount, green, 948, 100);
        check(!header_color::known(green.c) && g_themes_told == 0, "the role's colour is not learned as the headers'");
        ui("Admins", green, 900, 100);
        check(ui(kCount, c, 948, 100), "a new count next to a name coloured before gets its colour");
        check(header(c), "and the headers go on");
    }

    // Linux: a line of a message can have any colour, and only its place tells it from a header.
    const Hsl gray = {{0.6f, 0.05f, 0.6f, 1}};
    for (const Hsl& c : colors) {
        reset();
        header_color::forget_columns();
        auto header_line = [&](const Hsl& of, float x, float y) {
            bool yes = line("Admins", of, x, y);
            line(kCount, of, x + 48, y);
            return yes;
        };
        check(!line("Admins", c, 300, 100), "whole chat line keeps its color");
        line(kCount, c, 300, 122);
        check(!line("Admins", c, 300, 144), "also after a line that looks like a count");
        g_redraws = 0;
        header_line(c, 900, 100);
        check(g_redraws == 1, "a header at a new place asks for another frame");
        check(header_line(c, 900, 100), "in which it is coloured");
        check(header_line(c, 900, 400) && g_redraws == 1, "and so is one further down, at once");
        check(!line("Admins", c, 300, 100), "whole chat line keeps its color, once a header was seen");
        check(!line("Admins", gray, 300, 100), "a gray one too");
        header_color::theme_changed();
        check(!line("Admins", c, 300, 100), "whole chat line keeps its color, after a change of theme");
        check(!line("Admins", gray, 300, 100), "a gray one too, although no header was seen in the new theme");
        header_color::learn(header_color::rgba_of(c.c));   // ui/themes.cpp
        check(!line("Admins", c, 300, 100), "also if the new theme's headers have it");
        check(line("Admins", c, 900, 100), "and a header is coloured at once");
        header_line(c, 700, 100);
        check(header_line(c, 700, 100) && g_redraws == 2, "a narrower window moves the headers");
    }
    reset();
    header_color::forget_columns();
    check(line("Admins", gray, 900, 100), "a gray header is coloured from the start, as before");
    printf("header_paint_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
