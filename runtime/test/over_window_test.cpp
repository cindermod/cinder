// platform/linux/over_window.cpp: what is drawn over Discord's window, and the mouse in it. Build and run
// test/over_window_test.sh from runtime/.
#include <cstdio>
#include <string>
#include <utility>
#include "platform/linux/over_window.cpp"

static std::string g_missing;   // a symbol or field this build doesn't have
static void *g_draw_detour = nullptr, *g_dispatch_detour = nullptr, *g_main = nullptr;
static int g_logs = 0, g_redraws = 0, g_views = 0;
static uint8_t g_byte;

alignas(8) static uint8_t g_window[0x5000], g_popout[0x5000];
static void place(uint8_t* window, size_t at, float x, float y) { memcpy(window + at, &x, 4); memcpy(window + at + 4, &y, 4); }

// Phoenix's side.
static void phoenix_draw(void*, void* app) { if (app == (void*)3) g_views++; }
static EventResult phoenix_dispatch(void* window, const void* input, void* app) {
    if (input && app == (void*)3) place((uint8_t*)window, 0x4300, ((const float*)input)[0], ((const float*)input)[1]);
    return {0xab01, 0xcd00};
}

void vp_log(const char*, ...) { g_logs++; }
int64_t cinder_field_opt(const char* name, int64_t absent) { return g_missing == name ? absent : strcmp(name, "window_mouse") ? 0x3c40 : 0x4300; }
uint8_t* cinder_symbol_opt(const char* name) { return g_missing == name ? nullptr : &g_byte; }
bool cinder_hook(const char* name, void* detour, void** original) {
    const bool draw = !strcmp(name, "window_draw_roots");
    (draw ? g_draw_detour : g_dispatch_detour) = detour;
    *original = draw ? (void*)&phoenix_draw : (void*)&phoenix_dispatch;
    return true;
}
void modal_redraw_once() { g_redraws++; }
void* modal_window() { return g_main; }

static int g_bad = 0, g_checks = 0;
static void check(const char* name, bool ok) { g_checks++; if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

static std::string g_said;
static void paint(void* window, float w, float h) { g_said += (window == g_window ? "paint " : "popout ") + std::to_string((int)w) + "x" + std::to_string((int)h) + "@" + std::to_string(g_views) + ";"; }
static void mouse(float x, float y) { g_said += "mouse " + std::to_string((int)x) + "," + std::to_string((int)y) + ";"; }
static void gone() { g_said += "gone;"; }
static constexpr OverWindow kOver{&paint, &mouse, &gone};
static std::string said() { return std::exchange(g_said, ""); }

int main() {
    for (const char* name : {"window_draw_roots", "window_dispatch_event", "ui_window_viewport", "window_mouse"}) {
        g_missing = name;
        const int before = g_logs;
        check(name, !over_window_install() && g_logs == before + 1 && !g_draw_detour && !g_dispatch_detour);
    }
    g_missing.clear();
    check("hooked", over_window_install() && g_draw_detour && g_dispatch_detour);
    place(g_window, 0x3c40, 1280, 720);
    place(g_popout, 0x3c40, 300, 200);
    const auto draw = [&](void* window = g_window) { ((DrawRoots)g_draw_detour)(window, (void*)3); };
    const auto event = [&](float x, float y, void* window = g_window) { float at[2] = {x, y}; return ((DispatchEvent)g_dispatch_detour)(window, at, (void*)3); };

    draw();
    EventResult r = event(5, 6);
    check("nothing over the window: Discord's own work, both halves of the answer", g_views == 1 && r.a == 0xab01 && r.d == 0xcd00 && said().empty());

    over_window_set(&kOver);
    check("a frame is asked for", g_redraws == 1);
    over_window_set(&kOver);
    check("... once", g_redraws == 1);
    draw();
    check("painted after Discord's views, with the window's size", said() == "paint 1280x720@2;mouse 5,6;");
    r = event(40, 50);
    check("the mouse, and the answer as it was", said() == "mouse 40,50;" && r.a == 0xab01 && r.d == 0xcd00);
    ((DispatchEvent)g_dispatch_detour)(g_window, nullptr, (void*)3);
    check("a key: where it was", said() == "mouse 40,50;");

    g_main = g_window;
    draw(g_popout);
    event(1, 2, g_popout);
    check("a popped out window has none", said().empty());
    draw();
    check("the main one still has it", said() == "paint 1280x720@4;mouse 40,50;");
    place(g_window, 0x3c40, 0, 720);
    draw();
    check("a window without a size: nothing", said().empty());
    place(g_window, 0x3c40, 1280, 720);

    over_window_set(nullptr);
    check("one more frame takes it away", g_redraws == 2 && said().empty());
    draw();
    check("... and what it kept can go", said() == "gone;");
    draw();
    event(7, 8);
    check("then nothing any more", said().empty());
    over_window_redraw();
    check("a redraw is one frame", g_redraws == 3);
    printf("%d of %d checks passed\n", g_checks - g_bad, g_checks);
    return g_bad ? 1 : 0;
}
