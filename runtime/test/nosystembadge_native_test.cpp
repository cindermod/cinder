// NoSystemBadge's native side (plugins/noSystemBadge/native.cpp) on Linux, without Phoenix.
//   sh test/nosystembadge_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"
#include "core/features.h"

// The tray's pictures have one hook, the themes' (platform/linux/theme_tray.cpp; test/theme_tray_test.cpp runs it).
static void load() {}
static bool g_tray_hooked = true;
static int (*g_shows)(int) = nullptr;
bool theme_icons_tray_shows(int (*shows)(int state)) { if (g_tray_hooked) g_shows = shows; return g_tray_hooked; }
static bool works() { return cinder_features::states()["hook.NoSystemBadge"].state == "yes"; }
struct Badge { uint64_t kind, count; };
static Badge g_badge{2, 7};
static int g_sums = 0;
static Badge sum(void*) { g_sums++; return g_badge; }

int main() {
    g_plugin = "NoSystemBadge";
    g_rewritten = {"tray_icon_load"};
    start({{"tray_icon_load", (void*)&load}, {"app_badge_sum", (void*)&sum}});
    auto* s = hooked(&sum);
    CHECK(s && g_shows && !hooked(&load) && works());
    if (!s || !g_shows) return finish();   // off on this platform
    // The tray: unread becomes plain; every other icon stays.
    CHECK(g_shows(1) == 0);
    for (int state : {0, 2, 3, 4, 5, 255}) CHECK(g_shows(state) == state);
    // The app's icon: nothing, and Phoenix's sum still runs (it frees its list).
    Badge b = s(nullptr);
    CHECK(b.kind == 0 && b.count == 0 && g_sums == 1);
    g_badge = {1, 0};   // only a dot
    CHECK(s(nullptr).kind == 0 && g_sums == 2);
    g_enabled = false;
    g_badge = {2, 7};
    b = s(nullptr);
    CHECK(b.kind == 2 && b.count == 7);
    CHECK(g_shows(1) == 1);
    // Each alone, and none.
    g_shows = nullptr;
    start({{"app_badge_sum", (void*)&sum}});
    CHECK(hooked(&sum) && !g_shows && logged("the tray's unread icon stays"));
    start({{"tray_icon_load", (void*)&load}});
    CHECK(!hooked(&sum) && g_shows && works() && logged("the app icon's count not found"));
    g_tray_hooked = false;
    start({{"tray_icon_load", (void*)&load}});
    CHECK(!works() && logged("the tray's unread icon stays"));
    return finish();
}
