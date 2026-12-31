// NoSystemBadge's native side (plugins/noSystemBadge/native.cpp) on Linux, without Phoenix.
//   sh test/nosystembadge_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

static uint64_t g_state = 99, g_a4 = 0;
static void* load(void* out, uint64_t state, uint64_t, uint64_t a4) { g_state = state; g_a4 = a4; return out; }
struct Badge { uint64_t kind, count; };
static Badge g_badge{2, 7};
static int g_sums = 0;
static Badge sum(void*) { g_sums++; return g_badge; }

int main() {
    g_plugin = "NoSystemBadge";
    start({{"tray_icon_load", (void*)&load}, {"app_badge_sum", (void*)&sum}});
    auto* l = hooked(&load);
    auto* s = hooked(&sum);
    CHECK(l && s);
    if (!l || !s) return finish();   // off on this platform
    int out = 0;
    // The tray: unread becomes plain, whatever is above the byte; every other icon stays.
    CHECK(l(&out, 1, 0, 4) == &out && g_state == 0 && g_a4 == 4);
    CHECK(l(&out, 0x700 | 1, 0, 4) == &out && (g_state & 0xff) == 0);
    for (uint64_t state : {0, 2, 3, 4, 5}) CHECK(l(&out, state, 0, 0) == &out && g_state == state);
    // The app's icon: nothing, and Phoenix's sum still runs (it frees its list).
    Badge b = s(nullptr);
    CHECK(b.kind == 0 && b.count == 0 && g_sums == 1);
    g_badge = {1, 0};   // only a dot
    CHECK(s(nullptr).kind == 0 && g_sums == 2);
    g_enabled = false;
    g_badge = {2, 7};
    b = s(nullptr);
    CHECK(b.kind == 2 && b.count == 7);
    CHECK(l(&out, 1, 0, 0) == &out && g_state == 1);
    // Each alone.
    start({{"app_badge_sum", (void*)&sum}});
    CHECK(hooked(&sum) && !hooked(&load) && logged("the tray's unread icon stays"));
    start({{"tray_icon_load", (void*)&load}});
    CHECK(!hooked(&sum) && hooked(&load) && logged("the app icon's count not found"));
    return finish();
}
