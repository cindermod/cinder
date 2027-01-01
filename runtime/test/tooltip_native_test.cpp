// ui/tooltip.cpp on Linux: hover tooltips against stand-ins for Phoenix, with a clock the test sets. Phoenix is
// idle all the time here and draws no frame, so the timers run only at the wakes they ask for (wait()), as
// ui/modal.cpp does them; a full redraw paints the icons again and builds the host.
//   tooltip_native_test hover | input | none | lists | keys | frames
// Run from runtime/: sh test/tooltip_native_test.sh
#include <windows.h>
static ULONGLONG g_now = 10000;
#define GetTickCount64() g_now
#include "ui/tooltip.cpp"
#undef GetTickCount64

#include <cstdarg>
#include <cstdio>
#include <utility>

static int g_checks = 0, g_bad = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_bad++; printf("FAIL %s\n", what); }
}

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char line[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    g_log += std::string(line) + "\n";
}

// ---- Phoenix and the rest of Cinder
static std::string g_mode;
static char g_test_app;
static uint8_t g_window[0x5000];
constexpr int64_t kKeyInput = 0x43f2;
static int g_refreshes = 0, g_wakes = 0;   // full redraws asked for, and updates asked for from a timer
static void* g_refresh_with = nullptr;
static void phoenix_refresh(void* app) { g_refreshes++; g_refresh_with = app; }

uint8_t* cinder_symbol_opt(const char* name) { return !strcmp(name, "app_refresh_windows") && g_mode != "none" ? (uint8_t*)&phoenix_refresh : nullptr; }
int64_t cinder_field_opt(const char* name, int64_t absent) { return !strcmp(name, "window_key_input") && g_mode != "keys" ? kKeyInput : absent; }
bool ui_inject_tip_host() { return true; }
bool modal_has_frames() { return g_mode != "frames"; }
void modal_redraw_any() { g_wakes++; }
static ULONGLONG g_wake_at = 0;   // ui/frame_wake.h keeps the earliest
void modal_wake_at(uint64_t at) { if (!g_wake_at || at < g_wake_at) g_wake_at = at; }
bool themes_colour(const std::string&, uint32_t*) { return false; }
void* modal_app() { return &g_test_app; }
static bool g_closed = false;
bool modal_window_closed() { return g_closed; }
bool native_page_ready() { return true; }
bool native_page_layers() { return true; }
static float g_window_width = 0;   // 0: unknown
float native_page_window_width(const void* window) { return window == g_window ? g_window_width : 0; }

static void (*g_move)(const uint8_t*, const uint8_t*, int, void*, void*) = nullptr;
static void (*g_input)(TipInput, void*) = nullptr;
bool click_actions_add_move(uint8_t*, void (*h)(const uint8_t*, const uint8_t*, int, void*, void*)) { g_move = h; return true; }
bool click_actions_add_input(uint8_t*, void (*h)(TipInput, void*)) { if (g_mode == "lists") return false; g_input = h; return true; }

static nlohmann::json g_bubble;   // what the last build of the host has in it
bool native_tree_build(const nlohmann::json& node, void*, void (*)(uint8_t*, uint64_t)) { g_bubble = node; return true; }
bool native_div_append(void*, void*) { return true; }
int native_page_wrap_marker(void*, float, void (*decorate)(uint8_t*, void*), void* ctx) {
    uint8_t div[16] = {};
    decorate(div, ctx);
    return 1;
}

// ---- What happens
struct Icon { float b[4]; const char* tip; bool drawn; };
static Icon g_icons[] = {{{100, 200, 16, 16}, "Desktop", true}, {{120, 200, 16, 16}, "Web", true}, {{100, 244, 16, 16}, "Mobile", true}};

static void paint() { for (Icon& i : g_icons) if (i.drawn) cinder_tooltip_region(i.b, i.tip, g_window, &g_test_app); }
static bool g_hosted = false;
static std::string host() {   // builds the Home button; the bubble's text
    char any[0x40];
    g_bubble = nullptr;
    g_hosted = tooltip_host(any);
    return g_bubble.is_null() ? "" : g_bubble["c"][0]["c"][0]["c"][0]["c"][0]["s"].get<std::string>();
}
static std::string redraw() { paint(); return host(); }
static void frame(ULONGLONG ms) { g_now += ms; tooltip_tick(); }
static void wait(ULONGLONG ms) {
    for (const ULONGLONG end = g_now + ms; g_now < end; g_now++) {
        if (!g_wake_at || g_now < g_wake_at) continue;
        g_wake_at = 0;
        if (tooltip_waits()) tooltip_tick();
    }
}
static void move(float x, float y) {
    float ev[2] = {x, y};
    struct { uint64_t id; float b[4]; } hitbox = {7, {8, 40, 4, 4}};
    g_window[kKeyInput] = 0;   // as dispatch_event does, before the listeners
    g_move((const uint8_t*)ev, (const uint8_t*)&hitbox, 0, g_window, &g_test_app);
}
static void input(TipInput what) { g_window[kKeyInput] = 0; g_input(what, &g_test_app); }
static int took(int& n) { int v = n; n = 0; return v; }
static bool logged(const char* s) { return g_log.find(s) != std::string::npos; }

static void start() {
    check(host() == "" && !g_hosted, "no icon with a tooltip drawn yet: the Home button is left alone");
    paint();
    check(took(g_refreshes) == 1, "the first icon asks for one redraw, which builds the host");
    check(redraw() == "" && g_hosted && g_move && g_input, "the host listens, without a bubble");
    wait(1000);
    check(took(g_refreshes) == 0 && !tooltip_waits() && !g_wake_at, "nothing runs and nothing wakes Phoenix while the mouse is elsewhere");
}
static void show(int icon = 0) {
    move(g_icons[icon].b[0] + 5, g_icons[icon].b[1] + 5);
    wait(300);
    took(g_refreshes);
    took(g_wakes);
}

static void hover() {
    start();
    move(105, 205);
    wait(200);
    check(took(g_refreshes) == 0, "the mouse has to rest first");
    wait(80);
    check(took(g_refreshes) == 1 && g_refresh_with == &g_test_app && took(g_wakes) == 1, "after 250 ms one redraw, and an update that applies it");
    check(redraw() == "Desktop", "the redraw has the bubble");
    // The marker is at 8, 40; the icon's middle at 108, its top at 200. The row is 600 wide.
    check(g_bubble["st"]["inset"][3] == 108.f - 8 - 300 && g_bubble["st"]["inset"][0] == 160.f, "centred over the icon");
    // A bubble is as wide as its row lets it (left, width, 2 left, 3 right, 4 centred).
    const auto row = [](float width, const char* tip) {
        const char* was = std::exchange(g_icons[0].tip, tip);
        g_window_width = width;
        move(300, 300);
        wait(1000);
        redraw();
        show();
        redraw();
        const nlohmann::json st = g_bubble["st"], layer = g_bubble["c"][0]["st"];
        g_icons[0].tip = was;
        return std::vector<float>{st["inset"][3].get<float>() + 8, st["w"].get<float>(), layer["w"].get<float>(), layer["justify"].get<float>()};
    };
    using Row = std::vector<float>;
    const char* const longer = "In voice chat: a room with a long name (a server with a long name) with somebody and somebody else";   // 98 letters
    check(row(1000, "Desktop") == Row{108 - 300, 600, 600, 4}, "a short one is centred, also in a window of a known width");
    check(row(1000, longer) == Row{8, 98 * 8 + 24, 98 * 8 + 24, 2}, "a long one that would go past the window's left begins there");
    check(row(400, longer) == Row{8, 384, 384, 2}, "one wider than the window shows its beginning");
    g_ui_spacing = [](uint8_t n) { return n * 2.0f; };   // (the row adds 8 for the host at 100%, 4 of them here)
    check(row(800, longer) == Row{8 - 4 + 8, 384, 384, 2}, "the same with Discord zoomed: the tree's lengths are at 100%");
    check(row(2000, "Desktop") == Row{54 - 300 - 4 + 8, 600, 600, 4} && g_bubble["st"]["inset"][0] == 80.f, "and a short one over the icon's middle");
    g_ui_spacing = nullptr;
    check(row(180, "Desktop, Mobile") == Row{180 - 8 - 164, 164, 164, 3}, "one that would go past the right ends there");
    g_window_width = 0;
    move(300, 300);
    wait(1000);
    redraw();
    show();
    check(redraw() == "Desktop", "and back");
    wait(2000);
    check(took(g_refreshes) == 0, "a shown bubble asks for no redraws");
    check(redraw() == "Desktop", "and stays while the icon is drawn");

    move(125, 205);
    check(took(g_refreshes) == 1 && redraw() == "Web", "straight to the next icon: one redraw");
    move(300, 205);
    check(took(g_refreshes) == 0, "off the icon: not at once");
    wait(120);
    check(took(g_refreshes) == 1 && redraw() == "", "then one redraw without it");
    took(g_wakes);
    wait(1000);
    check(!tooltip_waits() && !g_wake_at, "and nothing runs any more");

    for (int i = 0; i < 20; i++) { move(105, 205); frame(16); move(125, 205); frame(16); move(300, 205); frame(16); }
    wait(400);
    check(took(g_refreshes) == 0, "a sweep over icons costs no redraw");

    show();
    g_icons[0].drawn = false;
    redraw();
    wait(700);
    check(took(g_refreshes) == 1 && host() == "", "gone when its row is drawn without its icon");
    g_icons[0].drawn = true;

    // A plugin that is switched off: nothing is drawn any more, and nobody clicked.
    for (Icon& i : g_icons) i.drawn = true;
    move(300, 300);
    wait(1000);
    redraw();
    show();
    check(redraw() == "Desktop", "shown once more");
    for (Icon& i : g_icons) i.drawn = false;
    tooltip_note_change();
    g_now += 16;
    redraw();
    wait(1300);
    check(took(g_refreshes) == 1 && host() == "", "gone when plugins' icons changed and it isn't drawn again");
    move(300, 300);
    wait(1000);
    show();
    redraw();
    wait(700);
    check(host() == "", "and its place is only looked at again, not shown");
    move(300, 300);
    wait(1000);
    for (Icon& i : g_icons) i.drawn = true;
    redraw();
    show();
    check(redraw() == "Desktop", "shown again when it is drawn");
    tooltip_note_change();
    g_now += 16;
    redraw();
    wait(1300);
    check(host() == "Desktop", "a change that leaves it there leaves the tooltip there");
}

static void inputs() {
    start();
    show();
    check(redraw() == "Desktop", "shown");
    wait(64);   // redraws are 50 ms apart at least
    input(TipInput::Leave);
    check(took(g_refreshes) == 1 && redraw() == "", "gone when the mouse leaves the window");

    show();
    check(redraw() == "Desktop", "shown again");
    wait(64);
    input(TipInput::Wheel);
    check(took(g_refreshes) == 1 && host() == "", "gone on the wheel");
    move(105, 205);
    wait(300);
    check(took(g_refreshes) == 0, "and the places from before it are forgotten");
    move(300, 300);
    paint();

    show();
    check(redraw() == "Desktop", "shown after the list was drawn again");
    frame(16);
    input(TipInput::Press);
    check(redraw() == "", "a click: Phoenix's own next redraw has no bubble");
    move(300, 300);
    show();
    check(redraw() == "Desktop", "shown");
    wait(64);
    took(g_refreshes);
    input(TipInput::Press);
    wait(250);
    check(took(g_refreshes) == 1 && host() == "", "a click that draws nothing: gone soon after");
    move(106, 206);
    paint();
    wait(1000);
    check(took(g_refreshes) == 0 && host() == "", "and not shown again while the mouse stays on the icon");

    move(300, 300);
    input(TipInput::Release);
    frame(16);
    move(105, 205);
    wait(300);
    check(took(g_refreshes) == 1 && host() == "", "after a release the icon is looked for first");
    paint();
    wait(60);
    check(took(g_refreshes) == 1 && host() == "Desktop", "and shown once it was drawn there again");

    frame(16);
    g_window[kKeyInput] = 1;   // a key: Phoenix draws everything again
    took(g_refreshes);
    check(redraw() == "", "a key hides it");
    wait(60);
    check(took(g_refreshes) == 1, "with a redraw of its own, too");
    move(300, 300);
    redraw();

    show();
    check(redraw() == "Desktop", "shown");
    wait(64);
    took(g_refreshes);
    g_window[kKeyInput] = 1;
    wait(250);
    check(took(g_refreshes) == 1 && host() == "", "a key for which Phoenix doesn't draw the host: gone soon after");
    wait(1000);
    check(!tooltip_waits(), "and it waits for the mouse to move");
    move(300, 300);
    wait(1000);
    move(105, 205);
    wait(100);
    g_window[kKeyInput] = 1;
    wait(400);
    check(took(g_refreshes) == 0, "a key while the mouse rests: none is shown");
    move(300, 300);
    paint();

    tooltip_note_menu();
    show();
    check(redraw() == "", "not while a context menu is open");
    move(300, 300);
    g_window[kKeyInput] = 1;   // Escape
    redraw();
    paint();
    show();
    check(redraw() == "Desktop", "again after a key closed the menu");
    move(300, 300);
    wait(1000);

    tooltip_note_menu();
    wait(1000);
    check(tooltip_waits(), "while a menu is open Cinder looks for a key");
    g_window[kKeyInput] = 1;   // Escape, for which Phoenix doesn't draw the host
    wait(250);
    check(!tooltip_waits(), "until it is closed");
    paint();
    show();
    check(redraw() == "Desktop", "and then tooltips show again");
    move(300, 300);
    wait(1000);
    tooltip_note_menu();
    wait(61000);
    check(!tooltip_waits(), "or for a minute");
    input(TipInput::Press);

    // Alt+F4 with the mouse on an icon, and Discord stays in the tray: no leave, no key that Phoenix sees, no frame.
    for (bool menu : {false, true}) {
        move(300, 300);
        wait(1000);
        paint();
        show();
        check(redraw() == "Desktop", "shown before the window is closed");
        if (menu) tooltip_note_menu();
        g_closed = true;
        wait(500);
        check(!tooltip_waits(), "nothing runs in the tray");
        g_closed = false;
        took(g_refreshes);
        wait(1000);
        check(redraw() == "" && took(g_refreshes) == 0, "and the next window begins without the tooltip");
        show();
        check(redraw() == "Desktop", "which shows there when the mouse comes back");
    }
    move(300, 300);
    wait(1000);

    g_window[kKeyInput] = 1;   // a menu that a key opened
    tooltip_note_menu();
    wait(500);
    show();
    check(redraw() == "", "a key that opened the menu didn't close it");
    input(TipInput::Press);
}

int main(int argc, char** argv) {
    g_mode = argc > 1 ? argv[1] : "hover";
    if (g_mode == "hover") hover();
    else if (g_mode == "input") inputs();
    else {   // something is missing on this build
        paint();
        redraw();
        redraw();
        wait(1000);
        check(logged("hover tooltips are off"), "says that they are off");
        check(!g_hosted, "the Home button is left alone");
        check(g_timers_on == 0 && g_refreshes <= 1, "and nothing runs");
    }
    printf("%s: %d checks, %d failed\n", g_mode.c_str(), g_checks, g_bad);
    if (g_bad) printf("%s", g_log.c_str());
    return g_bad != 0;
}
