// core/features.h: what a part of Cinder counts as, from what its installer found and hooked. Nothing is patched.
//   test\features_test.cmd (MSVC) or sh test/features_test.sh (Linux, macOS)
#include "core/features.h"
#include "plugins/messageLogger/render.h"
#include <cstdio>
#include <stdexcept>
#include <string>

using cinder_features::hooked;
using cinder_features::missed;

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string is(const char* id) {
    const auto all = cinder_features::states();
    const auto it = all.find(id);
    return it == all.end() ? "-" : it->second.state + (it->second.why.empty() ? "" : ": " + it->second.why);
}

int main() {
    static int at[8];
    CHECK(cinder_features::states().empty());
    // outside an installer nothing is noted
    missed("nobody", true);
    hooked(at);
    cinder_feature_says(false);
    cinder_feature_none();
    CHECK(cinder_features::states().empty());

    // an installer that answers
    CHECK(cinder_feature_try("a", [] { hooked(at); return true; }) && is("a") == "yes");
    CHECK(cinder_feature_try("nohooks", [] { return true; }) && is("nohooks") == "yes");
    CHECK(!cinder_feature_try("b", [] { missed("text_paint", true); missed("text_paint", true); missed("theme", false); return false; }));
    CHECK(is("b") == "missing: not found: text_paint");
    CHECK(!cinder_feature_try("c", [] { missed("theme", false); return false; }) && is("c") == "no: not looked for on this platform: theme");
    CHECK(!cinder_feature_try("d", [] { return false; }) && is("d") == "missing: not right for this version");
    CHECK(!cinder_feature_try("e", [] { cinder_feature_none(); return false; }) && is("e") == "no: nothing for it on this platform yet");
    // something optional that isn't there doesn't matter
    CHECK(cinder_feature_try("f", [] { missed("optional", true); cinder_feature_none(); hooked(at); return true; }) && is("f") == "yes");

    // one that returns nothing: its hooks say it, or it does itself
    CHECK(cinder_feature_try({"hook.A", nullptr}, [] { hooked(at + 1); }) && is("hook.A") == "yes");
    CHECK(!cinder_feature_try("hook.B", [] {}) && is("hook.B") == "missing: not right for this version");
    CHECK(cinder_feature_try("hook.C", [] { cinder_feature_says(true); }) && is("hook.C") == "yes");
    CHECK(!cinder_feature_try("hook.D", [] { hooked(at + 1); cinder_feature_says(false); }) && is("hook.D") != "yes");

    // several features of one installer
    CHECK(cinder_feature_try({"x", "y"}, [] { hooked(at + 2); hooked(at + 3); return true; }) && is("x") == "yes" && is("y") == "yes");
    // the batch didn't write one of the two: the part still has the other. Neither: it is off.
    cinder_features_not_in({at + 2});
    CHECK(is("x") == "yes" && cinder_hook_not_in(at + 2) && !cinder_hook_not_in(at + 3));
    cinder_features_not_in({at + 3});
    CHECK(is("x") == "missing: its hook could not be put in" && is("y") == is("x") && is("a") == "yes");

    // hooks that only do something together: one that wasn't made or written takes the other with it
    CHECK(cinder_hooks_all_in({at, at + 1}) && !cinder_hooks_all_in({at, nullptr}) && !cinder_hooks_all_in({at + 2, at}));
    auto colours = [&](std::initializer_list<int> kinds, int off = 7) {     // (at + 2 and at + 3 are not in)
        void* hooks[kRenderKinds] = {};
        for (int k : kinds) hooks[k] = k == off ? at + 2 : at + 4 + k % 3;
        return render_colours_on(hooks);
    };
    CHECK(colours({0, 1, 2, 3, 4}) && colours({0}) && colours({1}) && colours({2}) && colours({3, 4}));
    CHECK(!colours({}) && !colours({3}) && !colours({4}) && !colours({3, 4}, 3) && !colours({3, 4}, 4) && !colours({1}, 1));
    CHECK(colours({1, 3}) && colours({2, 4}));      // the others go on without that pair

    // the last answer counts
    cinder_feature_try("b", [] { hooked(at); return true; });
    CHECK(is("b") == "yes");
    // one inside another, and one that throws: what it asked for is its own
    cinder_feature_try("outer", [] {
        cinder_feature_try("inner", [] { missed("in", true); return false; });
        try { cinder_feature_try("throws", []() -> bool { missed("thrown", true); throw std::runtime_error("x"); }); } catch (const std::exception&) {}
        missed("out", true);
        return false;
    });
    CHECK(is("outer") == "missing: not found: out" && is("inner") == "missing: not found: in" && is("throws") == "-");
    missed("later", true);
    CHECK(is("outer") == "missing: not found: out");

    // a plugin loses its switch on Linux only, elsewhere it can only have lost it before, and never one that Cinder needs
#ifdef __linux__
    CHECK(cinder_switch_may_go(false, false));
#else
    CHECK(!cinder_switch_may_go(false, false));
#endif
    CHECK(cinder_switch_may_go(false, true) && !cinder_switch_may_go(true, false) && !cinder_switch_may_go(true, true));

    std::printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
