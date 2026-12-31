// NoUnblockToJump's native side (plugins/noUnblockToJump/native.cpp) on Linux, without Phoenix.
// (nounblocktojump_check_test.cpp has the answer itself.)
//   sh test/nounblocktojump_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

static void* check(void* out, void*, void*) { *(uint64_t*)out = 0x8000000000000001ull; return out; }   // blocked

int main() {
    g_plugin = "NoUnblockToJump";
    start({{"jump_rejection_for_message", (void*)&check}});
    auto* h = hooked(&check);
    CHECK(h);
    if (!h) return finish();   // off on this platform
    uint64_t out[4] = {1, 2, 3, 4};
    CHECK(h(out, nullptr, nullptr) == out && out[0] == 0x8000000000000000ull);
    g_enabled = false, g_gen++;
    CHECK(h(out, nullptr, nullptr) == out && out[0] == 0x8000000000000001ull);
    start({});
    CHECK(g_hooks.empty() && logged("not found on this build"));
    return finish();
}
