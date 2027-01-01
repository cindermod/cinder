// The author name's colour (ui/message_header.cpp, ui/name_contrast.h) without Phoenix: what the
// producer gets as its colour argument, that every other argument and Phoenix's own colour stay as
// they were, when plugins are asked, and the 3:1 contrast. Symbols, MinHook and JS are stubbed.
//   sh test/authorcolor_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once), before min and max: it has <chrono>
#define min(a, b) ((a) < (b) ? (a) : (b))   // as windows.h on Windows
#define max(a, b) ((a) > (b) ? (a) : (b))
#include "ui/name_contrast.h"
#undef min
#undef max

bool message_header_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

using u64 = uint64_t;
static std::string g_build, g_rename;
static uint8_t g_time_fn[16], g_name_fn[0xc00];
static void dealloc(void*, size_t, size_t) {}
static uint32_t g_background = 0x323339ff, g_gen = 1;
static bool g_js_free = true, g_js_colored = false;
static int32_t g_js_rgb = -1;
static std::string g_badge;            // a plugin's decoration
static bool g_texts_free = true;       // JS, when it is asked for a name or a decoration
static int g_js_calls = 0;
alignas(16) static uint8_t g_arc[64];

void vp_log(const char*, ...) {}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_exe_base() { return g_time_fn; }
uint8_t* cinder_symbol_opt(const char* n) {
    std::string s = n;
    return s == "header_time_build" ? g_time_fn : s == "header_author_name" ? g_name_fn : s == "rust_dealloc" ? (uint8_t*)&dealloc : nullptr;
}
void* native_alloc(size_t, size_t) { return g_arc; }
bool cinder_smolstr_make(void*, const char*, size_t) { return false; }
void cinder_smolstr_drop(void*) {}
uint32_t cinder_deco_gen() { return g_gen; }
void* modal_app() { return nullptr; }
static int g_redraws = 0;
void native_page_request_redraw() { g_redraws++; }
uint32_t themes_token(void*, const char*, uint32_t) { return g_background; }
bool cinder_js_message_decoration(uint64_t, std::string& out) { if (g_texts_free) out = g_badge; return g_texts_free; }
bool cinder_js_message_author_name(uint64_t, const std::string&, std::string& out) { if (g_texts_free) out = g_rename; return g_texts_free; }
bool cinder_js_author_color(uint64_t, const std::string& name, bool colored, int32_t* rgb) {
    g_js_calls++;
    if (!g_js_free) return false;
    CHECK(name == "alice");
    g_js_colored = colored;
    *rgb = g_js_rgb;
    return true;
}

struct Color { uint8_t set, pad[3]; float h, s, l, a; };
static u64 g_seen[16];
static Color g_color;
static u64 __fastcall producer(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8,
                               u64 a9, u64 a10, u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16) {
    u64 in[16] = {a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16};
    memcpy(g_seen, in, sizeof in);
    if (a4 >= 0x10000) memcpy(&g_color, (const void*)a4, sizeof g_color);
    return 0x0123456789abcdefull;
}
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = (void*)&producer; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

using name_t = u64(__fastcall*)(u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64);
static u64 g_id = 1000000000000000000ull;

// Draws one author name with Phoenix's colour; true when the producer got that very colour.
static bool draw(Color theirs, bool new_message = true) {
    alignas(16) static uint8_t arc[32];
    u64 strong = 5;
    memcpy(arc, &strong, 8);
    memcpy(arc + 8, &strong, 8);
    memcpy(arc + 16, "alice", 5);
    if (new_message) g_id++;
    Color before = theirs;
    memset(&g_color, 0, sizeof g_color);
    u64 r = ((name_t)g_hooks.at(g_name_fn))(g_id, (u64)arc, 5, (u64)&theirs, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
    CHECK(r == 0x0123456789abcdefull);
    CHECK(memcmp(&theirs, &before, sizeof theirs) == 0);   // Phoenix's own is never written
    CHECK(g_seen[0] == g_id);
    CHECK(g_rename.empty() ? g_seen[1] == (u64)arc && g_seen[2] == 5 : g_seen[1] == (u64)g_arc && g_seen[2] == g_rename.size());
    for (u64 i = 4; i < 16; i++) CHECK(g_seen[i] == i + 1);
    return g_seen[3] == (u64)&theirs;
}
// Draws the time of a message: what the producer got in its place ("" for Phoenix's own).
static std::string draw_time(u64 id) {
    struct { u64 cap; const char* ptr; u64 len; } time{7, "2:41 PM", 7};
    using body_t = u64(__fastcall*)(u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64);
    ((body_t)g_hooks.at(g_time_fn))(id, 2, 3, 0, 5, 6, 7, 8, 9, (u64)&time, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20);
    return time.len == 7 ? "" : std::string(time.ptr + 7, time.len - 7);
}
static bool near(float a, float b) { return std::fabs(a - b) < 0.01f; }

int main() {
    const Color none{0, {}, 9.0f, NAN, -3.0f, 7.0f};   // set 0: the rest is whatever was there
    const Color role{1, {}, 0.5f, 0.4f, 0.6f, 0.5f};

    g_build = "phoenix-2.0.101321";                     // not compared there
    g_js_rgb = 0xff6666;
    CHECK(message_header_install());
    CHECK(draw(none) && g_js_calls == 0);
    g_build = "phoenix-2.0.101989";
    // Only where the producer still reads its argument 4 as a colour.
    const uint8_t keep[] = {0x4d, 0x89, 0xce}, use[] = {0x49, 0x8d, 0x46, 0x04, 0x41, 0x80, 0x3e, 0x00, 0x4c, 0x0f, 0x45, 0xe8, 0x41, 0x0f, 0x10, 0x45, 0x00};
    CHECK(message_header_install() && draw(none) && g_js_calls == 0);
    memcpy(g_name_fn + 0x34, keep, sizeof keep);
    CHECK(message_header_install() && draw(none) && g_js_calls == 0);
    memcpy(g_name_fn + 0xc00 - sizeof use, use, sizeof use);         // the last place looked at
    g_name_fn[0x34] = 0x4c;
    CHECK(message_header_install() && draw(none) && g_js_calls == 0);
    g_name_fn[0x34] = 0x4d;
    for (const char* b : {"phoenix-2.0.102335", "phoenix-2.0.102344"}) {   // compared, and argument 4 is no colour there
        g_build = b;
        CHECK(message_header_install() && draw(none) && g_js_calls == 0);
    }
    g_build = "phoenix-2.0.102170";                     // compared as well
    CHECK(message_header_install() && !draw(none) && g_js_calls == 1);
    g_js_calls = 0;
    g_gen++;
    g_build = "phoenix-2.0.101989";
    CHECK(message_header_install());

    CHECK(!draw(none) && g_js_calls == 1 && !g_js_colored);
    CHECK(g_color.set == 1 && near(g_color.h, 0) && near(g_color.s, 1) && near(g_color.l, 0.7f) && g_color.a == 1.0f);
    CHECK(!draw(none, false) && g_js_calls == 1);       // kept for a few seconds
    g_gen++;
    CHECK(!draw(none, false) && g_js_calls == 2);       // until something changed
    CHECK(!draw(role, false) && g_js_calls == 3 && g_js_colored && g_color.a == 0.5f);
    g_rename = "bob";                                   // with ShowMeYourName
    CHECK(!draw(none) && g_color.set == 1);
    g_rename.clear();

    g_js_rgb = -1;                                      // no plugin wants it
    CHECK(draw(role));
    g_js_rgb = -2;                                      // author not known yet: not kept
    CHECK(draw(role));
    g_js_rgb = 0x66ff66;
    CHECK(!draw(role, false));
    g_js_free = false;                                  // JS busy: the last answer, or Phoenix's
    CHECK(draw(role));
    g_js_free = true;
    CHECK(!draw(role, false));
    g_js_free = false;
    g_gen++;
    g_redraws = 0;
    CHECK(!draw(role, false) && near(g_color.h, 1 / 3.0f));
    CHECK(g_redraws == 1);                              // ... and drawn again, as it may be another one now
    g_js_free = true;
    g_js_rgb = 0xff6666;
    CHECK(!draw(role, false) && near(g_color.h, 0) && g_redraws == 1);
    g_js_free = false;
    CHECK(draw(role) && g_redraws == 2);                // a new message's name
    for (int i = 0; i < 40; i++) { draw(role); Sleep(20); }
    const int redraws = g_redraws;
    draw(role);
    CHECK(redraws > 2 && g_redraws == redraws);         // JS stays busy: not for ever
    g_js_free = true;
    draw(role);
    g_js_free = false;
    draw(role);
    CHECK(g_redraws == redraws + 1);                    // it answered in between
    g_js_free = true;
    g_js_rgb = 0x66ff66;

    // The same for a name and for a decoration: a plugin was switched on, and JS is busy while the messages are drawn.
    g_rename = "bob";
    g_badge = "badge";
    g_gen++;
    for (bool name : {true, false}) {
        auto shown = [&](u64 id) {   // with the plugin's
            if (!name) return draw_time(id) == "  \xc2\xb7  badge";
            alignas(16) uint8_t arc[32] = {5, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 'a', 'l', 'i', 'c', 'e'};
            Color theirs = role;
            ((name_t)g_hooks.at(g_name_fn))(id, (u64)arc, 5, (u64)&theirs, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
            return g_seen[1] == (u64)g_arc && g_seen[2] == 3;
        };
        const u64 id = g_id += 100;
        g_texts_free = false;
        g_redraws = 0;
        CHECK(!shown(id) && g_redraws == 1);
        Sleep(120);
        CHECK(!shown(id) && g_redraws == 2);            // still busy then: asked once more
        g_texts_free = true;
        CHECK(shown(id) && g_redraws == 2);
        g_texts_free = false;
        g_redraws = 0;
        for (int i = 0; i < 40; i++) { shown(id + 1); Sleep(20); }
        const int most = g_redraws;
        shown(id + 1);
        CHECK(most > 2 && g_redraws == most);           // JS stays busy: not for ever
        g_texts_free = true;
        CHECK(shown(id + 1));
        g_texts_free = false;
        g_redraws = 0;
        CHECK(shown(id) && g_redraws == 0);             // an answer from before nothing changed is good enough
        g_texts_free = true;
    }
    g_rename.clear();
    g_badge.clear();
    g_gen++;

    // Every hue, too dark and too light, on dark, light, grey, black and white backgrounds.
    for (uint32_t bg : {0x323339u, 0xfbfbfbu, 0x777777u, 0x000000u, 0xffffffu, 0x1a1a1eu})
        for (uint32_t rgb : {0xff0000u, 0x00ff00u, 0x0000ffu, 0xffff00u, 0x00ffffu, 0xff00ffu, 0x330000u, 0xffeeeeu, 0x010101u, 0xffffffu, 0x808080u}) {
            NameHsl was = name_hsl(rgb), is = name_readable(rgb, bg);
            double back = name_luminance(name_hsl(bg));
            CHECK(name_contrast(name_luminance(is), back) >= 3.0);
            CHECK(is.h == was.h && is.s == was.s && is.l >= 0 && is.l <= 1);
            if (name_contrast(name_luminance(was), back) >= 3.0) CHECK(is.l == was.l);
        }
    CHECK(std::fabs(name_luminance(name_hsl(0xffffff)) - 1.0) < 1e-6 && name_luminance(name_hsl(0)) < 1e-6);
    CHECK(std::fabs(name_contrast(name_luminance(name_hsl(0x777777)), 1.0) - 4.48) < 0.01);   // WCAG's known example
    g_js_rgb = 0x330000;
    CHECK(!draw(none) && g_color.l > 0.2f);

    g_background = 0xfbfbfbff;                          // the theme changed: made readable again
    g_js_rgb = 0xffeeee;
    CHECK(!draw(none) && g_color.l < 0.8f);
    g_background = 0x323339ff;
    CHECK(!draw(none, false) && g_color.l > 0.9f);

    // Rounding in Phoenix's conversion can end just above 1 (#0101ff): still a colour, and the next name's too.
    g_js_rgb = 0x66ff66;
    CHECK(!draw(Color{1, {}, 2 / 3.0f, 1.00000012f, 0.50196081f, 1.00000012f}) && g_color.a == 1.0f);
    CHECK(!draw(role) && g_color.a == 0.5f);

    // Not a colour: Phoenix's argument goes through, and it stays off.
    CHECK(draw(Color{7, {}, 0, 0, 0, 0}) && draw(none));

    printf("authorcolor_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
