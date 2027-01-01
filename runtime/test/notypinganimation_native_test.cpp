// NoTypingAnimation's native side (plugins/noTypingAnimation/native.cpp) on Linux, without Phoenix: which
// calls of gpui's animation driver get a spec that doesn't animate, and that both registers of its answer
// come back.
//   sh test/notypinganimation_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

struct Spec { uint64_t secs; uint32_t nanos, a; uint64_t b; uint32_t state, c; uint64_t rest[6]; };
static_assert(sizeof(Spec) == 0x50);
struct Pulse { uint64_t running; double progress; };
static Spec g_got;
static const void* g_got_at = nullptr;
static uint64_t g_got_cx = 0;

// The driver, as the finder checks it: out without an animation for a zero duration or the state 1e9.
static Pulse anim(void*, const void* spec, uint64_t, uint64_t cx) {
    g_got_at = spec, g_got_cx = cx;
    memcpy(&g_got, spec, sizeof g_got);
    if ((g_got.secs == 0 && g_got.nanos == 0) || g_got.state == 1000000000) return {0, 0};
    return {1, 0.25};
}

int main() {
    g_plugin = "NoTypingAnimation";
    void *dots = site_ret<1>(&anim), *leaf = site_ret<2>(&anim);
    std::map<std::string, void*> all = {{"typing_dots_anim", (void*)&anim}, {"typing_dots_anim_ret", dots}, {"typing_dots_leaf_ret", leaf}};
    start(all);
    auto* h = hooked(&anim);
    CHECK(h);
    if (!h) return finish();   // off on this platform
    const Spec phoenix = {1, 200000000, 9, 2, 400000000, 8, {1, 2, 3, 4, 5, 6}};
    Spec spec = phoenix;
    void* id = &spec;
    const void* s = &spec;
    uint64_t w = 3, cx = 4;
    // Both sets of dots: still. Phoenix's own spec is not written to, and the rest of the copy is the same.
    for (int leaf_call = 0; leaf_call < 2; leaf_call++) {
        Pulse p = leaf_call ? from_site<2>(h, id, s, w, cx) : from_site<1>(h, id, s, w, cx);
        CHECK(p.running == 0 && g_got_at != s && g_got_cx == 4 && memcmp(&spec, &phoenix, sizeof spec) == 0);
        Spec want = phoenix;
        want.secs = 0, want.nanos = 0, want.state = 1000000000;
        CHECK(memcmp(&g_got, &want, sizeof want) == 0);
    }
    // Any other animation: its own spec, and both parts of the answer.
    Pulse p = from_site<3>(h, id, s, w, cx);
    CHECK(p.running == 1 && p.progress == 0.25 && g_got_at == s);
    g_enabled = false;
    p = from_site<1>(h, id, s, w, cx);
    CHECK(p.running == 1 && p.progress == 0.25 && g_got_at == s);
    g_enabled = true;
    // Without the second set: the first alone.
    all.erase("typing_dots_leaf_ret");
    start(all);
    CHECK(from_site<1>(hooked(&anim), id, s, w, cx).running == 0 && from_site<2>(hooked(&anim), id, s, w, cx).running == 1);
    CHECK(logged("second set of typing dots not found"));
    all.erase("typing_dots_anim_ret");
    start(all);
    CHECK(g_hooks.empty() && logged("typing dots not found"));
    return finish();
}

// core/prehook.h: only Windows makes a stub.
void* make_prehook_stub(void*, uintptr_t, void**) { return nullptr; }
