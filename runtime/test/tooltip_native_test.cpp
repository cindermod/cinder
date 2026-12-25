// The hover tooltips' course on Linux (ui/tooltip.cpp) without Phoenix: the mouse rests on an icon, the icon
// is checked by a redraw, the bubble comes, and what takes it away again. The page, the listeners and the
// frame hook are stubbed below; frames are run by hand.
//   sh test/tooltip_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include "json.hpp"
#include "ui/native_page.h"
#include "ui/tooltip.h"
#include "ui/ui_inject.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

using MoveFn = void (*)(const uint8_t* ev, const uint8_t* hitbox, int hovered, void* window, void* app);
static MoveFn g_move = nullptr;
static void (*g_press)() = nullptr;
static ULONGLONG g_now = 100000;   // the clock, moved by hand
extern "C" ULONGLONG __wrap__Z14GetTickCount64v() { return g_now; }   // (GetTickCount64: test/tooltip_native_test.sh)
static int g_refreshes = 0, g_wakes = 0;
static bool g_focused = false;
static std::string g_bubble;

static void refresh_windows(void*) { g_refreshes++; }
void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_opt(const char* name) { return std::string(name) == "app_refresh_windows" ? (uint8_t*)&refresh_windows : nullptr; }
bool ui_inject_tip_host() { return true; }
bool native_page_ready() { return true; }
bool native_page_layers() { return true; }
void native_page_request_redraw() {}
bool native_tree_build(const nlohmann::json& node, void*, void (*)(uint8_t*, uint64_t)) { g_bubble = node["c"][0]["c"][0]["c"][0]["s"]; return false; }
bool native_div_append(void*, void*) { return true; }
int native_page_wrap_marker(void* div, float, void (*with)(uint8_t*, void*), void* ctx) { with((uint8_t*)div, ctx); return 1; }
bool click_actions_add_move(uint8_t*, MoveFn f) { g_move = f; return true; }
bool click_actions_add_any_press(uint8_t*, void (*f)()) { g_press = f; return true; }
void modal_wake_in(unsigned) { g_wakes++; }
bool modal_frames() { return true; }
bool os_app_focused() { return g_focused; }

static int g_window, g_app;
struct Icon { float b[4]; const char* tip; };
static const Icon kDesktop = {{100, 50, 16, 16}, "Desktop"}, kWeb = {{100, 90, 16, 16}, "Web"};

static void move_to(float x, float y) {
    float ev[2] = {x, y}, hitbox[6] = {0, 0, 4, 4, 4, 4};   // the marker's bounds are at +8: 4,4, 4 square
    g_move((const uint8_t*)ev, (const uint8_t*)hitbox, 0, &g_window, &g_app);
}
// One frame: the timers, then (when one asked for a redraw, or `scrolled` did) what is on screen is drawn again.
static void frame(std::initializer_list<const Icon*> shown, bool scrolled = false) {
    static int drawn = 0;
    tooltip_frame();
    if (g_refreshes == drawn && !scrolled) return;
    for (int again = 0; again < 3; again++) {   // (drawing may ask for one more)
        const int n = g_refreshes;
        g_bubble.clear();
        uint8_t div[16] = {};
        for (const Icon* i : shown) cinder_tooltip_region(i->b, i->tip, &g_window, &g_app);
        tooltip_host(div);
        drawn = n;
        if (g_refreshes == n) break;
    }
}
static void frames(int ms, std::initializer_list<const Icon*> shown) {
    for (int t = 0; t < ms; t += 20) {
        g_now += 20;
        frame(shown);
    }
}

int main() {
    uint8_t div[16] = {};
    CHECK(!tooltip_host(div));   // no icon with a text was drawn yet: the button is left alone
    cinder_tooltip_region(kDesktop.b, "", &g_window, &g_app);
    CHECK(!tooltip_host(div));

    frame({&kDesktop, &kWeb}, true);
    CHECK(tooltip_host(div) && g_move && g_press);
    move_to(300, 300);
    frames(300, {&kDesktop, &kWeb});
    CHECK(g_bubble.empty());

    g_wakes = 0;
    move_to(108, 58);
    CHECK(g_wakes > 0 && g_bubble.empty());   // not before the mouse rested, which needs a frame of its own
    frames(150, {&kDesktop, &kWeb});
    CHECK(g_bubble.empty());
    frames(350, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");
    frames(500, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");             // stays, focus known or not
    move_to(109, 58);
    frames(9500, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");
    frames(1000, {&kDesktop, &kWeb});
    CHECK(g_bubble.empty());                  // no move for ten seconds: the mouse may have left the window
    move_to(300, 300);
    move_to(108, 58);
    frames(500, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");

    move_to(108, 98);                         // straight onto the next one
    frames(200, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Web");
    move_to(300, 300);
    frames(400, {&kDesktop, &kWeb});
    CHECK(g_bubble.empty());

    move_to(108, 58);
    frames(500, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");
    g_press();                                // a click may have moved it
    frames(400, {&kDesktop, &kWeb});
    CHECK(g_bubble.empty());

    move_to(300, 300);
    move_to(108, 58);
    frames(500, {&kDesktop, &kWeb});
    CHECK(g_bubble == "Desktop");
    g_now += 80;
    frame({&kWeb}, true);                     // scrolled: its list is drawn without it
    frames(400, {&kWeb});
    CHECK(g_bubble.empty());

    g_now += 700;
    move_to(300, 300);
    move_to(108, 58);                         // where it was: the check finds nothing there
    frames(900, {&kWeb});
    CHECK(g_bubble.empty());
    int asked = g_refreshes;
    move_to(300, 300);
    move_to(108, 58);                         // and it is forgotten
    frames(500, {&kWeb});
    CHECK(g_bubble.empty() && g_refreshes == asked);

    move_to(300, 300);
    tooltip_note_menu();
    move_to(108, 98);
    frames(500, {&kWeb});
    CHECK(g_bubble.empty());                  // under a context menu
    g_press();
    move_to(300, 300);
    g_focused = true;
    move_to(108, 98);
    frames(500, {&kWeb});
    CHECK(g_bubble == "Web");
    g_focused = false;                        // another program came in front
    frames(400, {&kWeb});
    CHECK(g_bubble.empty());

    printf("tooltip_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
