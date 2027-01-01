// ImageLink's native side (plugins/imageLink/native.cpp) on Linux, without Phoenix.
//   sh test/imagelink_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

static int g_calls = 0;
static uintptr_t g_last = 0;
static bool hide(void*, uintptr_t, void*, uintptr_t, uintptr_t, uintptr_t a6) { g_calls++; g_last = a6; return true; }
static bool reply(void*) { g_calls++; return true; }

int main() {
    g_plugin = "ImageLink";
    start({{"msg_image_link_hide", (void*)&hide}, {"msg_image_link_reply", (void*)&reply}});
    auto* h = hooked(&hide);
    auto* r = hooked(&reply);
    CHECK(h && r);
    if (!h || !r) return finish();   // off on this platform
    int message = 0;
    CHECK(!h(&message, 1, &message, 1, 0, 0) && !r(&message) && g_calls == 0);   // the link stays
    g_enabled = false;
    CHECK(h(&message, 1, &message, 1, 2, 6) && g_calls == 1 && g_last == 6);     // Phoenix's answer, every argument passed on
    CHECK(r(&message) && g_calls == 2);
    CHECK(!h(&message, 1, &message, 2, 0, 0) && g_calls == 2);                   // two embeds: Phoenix's first test
    // Each alone.
    start({{"msg_image_link_hide", (void*)&hide}});
    CHECK(hooked(&hide) && !hooked(&reply) && logged("the reply quote's image link check is not found"));
    return finish();
}
