// ui/click_actions.cpp on Linux: the listeners the tooltips' marker gets, pushed into a pretend element's
// lists and called as gpui calls them (data, event, phase, hitbox, window, app).
// Run from runtime/: sh test/tooltip_listeners_test.sh
#include "ui/click_actions.cpp"

#include <cmath>
#include <cstdarg>
#include <map>
#include <vector>

static int g_checks = 0, g_bad = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_bad++; printf("FAIL %s\n", what); }
}

static std::map<std::string, int64_t> g_fields = {
    {"listeners_mouse_down", 0x198}, {"listeners_mouse_up", 0x1b0}, {"listeners_mouse_move", 0x1e0},
    {"listeners_mouse_exit", 0x1f8}, {"listeners_scroll", 0x228}, {"app_propagate", 0x5f0}};
static uint8_t hovered_stub(const void*, void*) { return 1; }

void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char* n) { return strcmp(n, "click_hitbox_is_hovered") == 0 ? (uint8_t*)&hovered_stub : nullptr; }
int64_t cinder_field(const char* n, int64_t) { return g_fields.count(n) ? g_fields[n] : kNoField; }
int64_t cinder_field_opt(const char* n, int64_t absent) { return g_fields.count(n) ? g_fields[n] : absent; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
MH_STATUS WINAPI MH_CreateHook(void*, void*, void**) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
short cinder_key_state(int) { return 0; }
bool cinder_plugin_enabled(const char*, bool) { return false; }
bool grey_images_mouse(uint64_t, float, float, bool) { return false; }
bool grey_images_ready() { return false; }
bool grey_images_install() { return false; }
void ui_inject_message(void*, uint64_t) {}
bool native_page_ready() { return true; }
bool native_page_wrap(void*, void (*)(uint8_t*, void*), void*) { return false; }
bool native_page_wrap_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool native_div_overlay_bottom(void*, float, void (*)(uint8_t*, void*), void*) { return false; }
bool native_div_background(uint8_t*, uint32_t) { return false; }
void native_page_request_redraw() {}

struct Vec { size_t cap; void** ptr; size_t len; };
static std::vector<int> g_got;
static void* g_got_app = nullptr;
static void on_input(TipInput what, void* app) { g_got.push_back((int)what); g_got_app = app; }

int main() {
    alignas(16) static uint8_t inter[0x400];
    for (size_t at = 0x198; at < 0x270; at += 0x18) *(Vec*)(inter + at) = {0, (void**)8, 0};   // Rust's empty Vec
    uint8_t* div[2] = {nullptr, inter};
    plugin_clicks_linux();
    check(click_actions_add_input((uint8_t*)div, &on_input), "added");
    int app = 0;
    auto call = [&](size_t at, uint8_t phase) {
        Vec& v = *(Vec*)(inter + at);
        for (size_t i = 0; i < v.len; i++) {
            const void* const* table = (const void* const*)v.ptr[2 * i + 1];
            ((void (*)(void*, uint8_t*, uint8_t, void*, void*, void*))table[5])(v.ptr[2 * i], nullptr, phase, nullptr, nullptr, &app);
        }
        return v.len;
    };
    const std::pair<size_t, TipInput> lists[] = {{0x198, TipInput::Press}, {0x1b0, TipInput::Release}, {0x228, TipInput::Wheel}, {0x1f8, TipInput::Leave}};
    for (auto [at, what] : lists) {
        g_got.clear();
        check(call(at, kPhaseBubble) == 1 && g_got.empty(), "one listener in the list, silent in the bubble phase");
        call(at, kPhaseCapture);
        check(g_got == std::vector<int>{(int)what} && g_got_app == &app, "it says what happened, with the App");
    }
    check(((Vec*)(inter + 0x1c8))->len == 0 && ((Vec*)(inter + 0x1e0))->len == 0 && ((Vec*)(inter + 0x210))->len == 0, "no other list touched");

    // Where a hovered element of a plugin's is in what cuts it off, for the tooltip that JS draws in a window.
    check(click_actions_add_hover((uint8_t*)div, 7, [](uint64_t id, bool on) { g_got = {(int)id, on}; }), "a hover listener");
    struct { uint64_t id; float bounds[4], mask[4]; } hitbox = {1, {120, 50, 40, 20}, {100, 0, 500, 400}};
    float ev[2] = {130, 60}, room[3] = {};
    const Vec& moves = *(Vec*)(inter + 0x1e0);
    auto move = [&](uint64_t id) {
        g_hovered.clear();
        ((void (*)(void*, uint8_t*, uint8_t, void*, void*, void*))((const void* const*)moves.ptr[1])[5])((void*)id, (uint8_t*)ev, kPhaseBubble, &hitbox, nullptr, &app);
    };
    check(!click_actions_hover_room(7, room), "nothing before the mouse was there");
    move(7);
    check(g_got == std::vector<int>{7, 1} && click_actions_hover_room(7, room) && room[0] == 20 && room[1] == 40 && room[2] == 440, "left of it, its width, right of it");
    check(!click_actions_hover_room(8, room), "of no other element");
    g_ui_spacing = [](uint8_t n) { return n * 2.0f; };
    move(7);
    check(click_actions_hover_room(7, room) && room[0] == 10 && room[1] == 20 && room[2] == 220, "in a plugin's lengths when Discord is zoomed");
    g_ui_spacing = nullptr;
    for (float bad : {0.f, -1.f, NAN, 1e9f}) {
        hitbox.mask[2] = bad;
        move(8);
        check(g_got == std::vector<int>{8, 1} && !click_actions_hover_room(8, room), "a mask that isn't one: hovered, and not known where");
    }
    hitbox.mask[2] = 20;   // left of the mouse
    move(8);
    check(!click_actions_hover_room(8, room), "nor one the mouse is outside of");
    printf("tooltip listeners: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad != 0;
}
