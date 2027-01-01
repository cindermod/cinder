// When a page's GIF may move, and when it stands still (ui/page_gif_host.cpp): Discord's functions as Cinder's map and its own
// hooks leave them. The player itself: page_gif_test.cpp. Run from runtime/: sh test/page_gif_host_test.sh
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <set>
#include <string>
#include "ui/page_gif.h"

static int g_checks = 0, g_fail = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s failed\n", __LINE__, #c); } } while (0)

static std::set<std::string> g_map, g_hooked, g_fields;   // in the map, and those whose first bytes Cinder's own hook changed
static int g_mismatch = 0;                                // what the health report would say about them
static bool g_setting = false, g_asked_default = true, g_focused = true;
static GifHost g_host;

void vp_log(const char*, ...) {}
uint8_t* cinder_symbol_unchecked(const char* name) { static uint8_t code[16]; return g_map.count(name) ? code : nullptr; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (g_hooked.count(name)) { g_mismatch++; return nullptr; }
    return cinder_symbol_unchecked(name);
}
int64_t cinder_field_opt(const char* name, int64_t absent) { return g_fields.count(name) ? 8 : absent; }
bool cinder_setting_bool(const char* plugin, const char* key, bool def) {
    CHECK(!strcmp(plugin, "Cinder") && !strcmp(key, "playGifs"));
    g_asked_default = def;
    return g_setting;
}
void* inline_image_make(const uint8_t*, int, int) { return nullptr; }
void inline_image_free(void*) {}
static std::string g_order;
void inline_images_wait() { g_order += "wait "; }
uint64_t painting_view(const void*) { return 7; }
bool modal_redraw_view(uint64_t) { return true; }
namespace plat {
bool app_focused() { return g_focused; }
bool reduced_motion() { return false; }
void start_thread(size_t, std::function<void()> fn) { fn(); }
}
std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>&, GifHost host, std::function<void(const std::string&)>, std::string&) {
    g_host = std::move(host);
    return nullptr;
}

static bool moves() {
    std::string why;
    page_source_gif(std::make_shared<const std::string>("GIF89a"), [](const std::string&) {}, why);
    return g_host.moves;
}

int main() {
    g_map = {"ui_app_notify"}, g_fields = {"render_image_shift", "window_view_stack"};
    CHECK(moves() && !g_mismatch);
    // On Linux ui/modal.cpp hooks that function at start: a theme turned on later has its GIF all the same, and nothing says
    // that the function doesn't match this Discord.
    g_hooked = {"ui_app_notify"};
    CHECK(moves() && !g_mismatch);
    g_hooked = {};
    for (const char* gone : {"render_image_shift", "window_view_stack"}) {
        g_fields.erase(gone);
        CHECK(!moves());
        g_fields.insert(gone);
    }
    g_map = {};
    CHECK(!moves());
    // The switch is off until somebody turns it on.
    CHECK(!g_host.may_move() && !g_asked_default);
    g_setting = true;
    CHECK(g_host.may_move());
    g_focused = false;
    CHECK(!g_host.may_move());
    // Its first picture is made only once it is known whether pictures can be drawn: a theme that is on is read before that.
    g_order.clear();
    g_host.start([] { g_order += "first"; });
    CHECK(g_order == "wait first");
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
