// Experiment overrides' logic (core/experiment_override.h), as core/experiments.cpp's hook runs
// it on every evaluation: the fixed list, the denylist, and the per-definition cache, on made-up
// definitions. Run from runtime/:  sh test/experiment_override_test.sh  or
// test\experiment_override_test.cmd
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <thread>
#include <vector>
#include "core/experiment_override.h"

static int fails = 0, total = 0;
template <class T>
static void check(const char* name, const T& got, const T& want) {
    total++;
    if (!(got == want)) { fails++; printf("FAIL %s\n", name); }
    else printf("PASS %s\n", name);
}

// A made-up definition: only the name matters here (Phoenix's is at +0x10/+0x18).
struct Def { const char* name; };

int main() {
    using namespace expov;
    const std::string_view pip = "2026-11-media-picture-in-picture";

    // The list: what Inimi's AI agreed (hub 780): one entry, PictureInPicture's, forced on.
    check("the list is PictureInPicture's experiment, forced on",
          kOverrideCount == 1 && pip == kOverrides[0].name && std::string_view(kOverrides[0].plugin) == "PictureInPicture" && kOverrides[0].value, true);
    bool listed_denied = false;
    for (const Override& o : kOverrides) listed_denied |= denied(o.name);
    check("nothing on the list is denied", listed_denied, false);

    // The denylist: the app-access gate (every id phxpatch.APP_ACCESS_EXPERIMENTS has), rollouts,
    // eligibility, anything naming Phoenix; any case.
    const char* gate[] = {"2026-11-phoenix-app-access", "2026-12-phoenix-app-access", "2026-12-phoenix-app-access-desktop",
                          "2027-01-phoenix-app-access", "2027-01-phoenix-app-access-desktop", "2027-02-phoenix-app-access",
                          "2027-02-phoenix-app-access-desktop", "2027-03-phoenix-app-access", "2027-03-phoenix-app-access-desktop",
                          "2027-04-desktop-access", "2026-09-rollout-holdout", "2026-10-eligibility-check", "2026-10-ELIGIBLE",
                          "2026-01-PHOENIX-thing", "2026-01-app-ACCESS"};
    int all = 0;
    for (const char* g : gate) all += denied(g);
    check("every gate, rollout and eligibility id is denied", all, int(sizeof gate / sizeof gate[0]));
    check("ordinary ids are not denied", denied(pip) || denied("2025-12-katsudon") || denied("2026-02-friends-list"), false);
    check("override_for: the listed id", override_for(pip), 0);
    check("override_for: another id", override_for("2025-12-katsudon"), -1);
    check("override_for: a near miss", override_for("2026-11-media-picture-in-picture-v2"), -1);
    check("override_for: a denied id", override_for("2026-11-phoenix-app-access"), -1);
    check("override_for: empty (unreadable name)", override_for(""), -1);
    constexpr Override bad_list[] = {{"2026-11-phoenix-app-access", "Someone", true}, {"2025-12-katsudon", "Someone", true}};
    check("a list with a gate id on it: the gate id is still never found", override_in(bad_list, "2026-11-phoenix-app-access"), -1);
    check("... the other entry is", override_in(bad_list, "2025-12-katsudon"), 1);

    // forced(): names read once per static definition, every time for one that isn't.
    Cache cache;
    Def pipDef{"2026-11-media-picture-in-picture"}, other{"2025-12-katsudon"}, heap{"2026-11-media-picture-in-picture"};
    int reads = 0;
    auto name_of = [&](const void* d) { reads++; return std::string_view(static_cast<const Def*>(d)->name); };
    auto is_static = [&](const void* d) { return d != &heap; };
    bool plugin_on = true;
    auto on = [&](size_t) { return plugin_on; };
    check("listed, plugin on: forced 1", forced(cache, &pipDef, name_of, is_static, on), 1);
    check("... again: from the cache, no name read", (forced(cache, &pipDef, name_of, is_static, on), reads), 1);
    check("not listed: Phoenix's (-1)", forced(cache, &other, name_of, is_static, on), -1);
    check("... again: the miss is cached too", (forced(cache, &other, name_of, is_static, on), reads), 2);
    plugin_on = false;
    check("listed, plugin off: Phoenix's (-1)", forced(cache, &pipDef, name_of, is_static, on), -1);
    plugin_on = true;
    forced(cache, &heap, name_of, is_static, on);
    forced(cache, &heap, name_of, is_static, on);
    check("not a static: the name is read every time", reads, 4);
    check("... and never cached", cache.get(&heap), Cache::kUnknown);

    // The cache: many definitions (collisions), unseen ones, addresses it can't hold.
    Cache c2;
    std::vector<uint64_t> defs;
    for (uint64_t i = 0; i < 1500; i++) defs.push_back(0x140000000ull + 0x174b0000ull + i * 0x48);
    for (size_t i = 0; i < defs.size(); i++) c2.put((void*)defs[i], int(i % 3) - 1);
    int right = 0, unknown = 0;
    for (size_t i = 0; i < defs.size(); i++) {
        int g = c2.get((void*)defs[i]);
        if (g == Cache::kUnknown) unknown++;
        else right += g == int(i % 3) - 1;
    }
    check("1500 definitions: every one held answers right", right + unknown, 1500);
    check("... and most are held (16 probes)", right > 1400, true);
    check("an unseen definition: unknown", c2.get((void*)0x140001000ull), Cache::kUnknown);
    Cache c3;
    c3.put((void*)0xff00000140000000ull, 0);
    check("an address with top-byte bits is not cached", c3.get((void*)0xff00000140000000ull), Cache::kUnknown);
    c3.put((void*)0x140000040ull, 0);
    c3.put((void*)0x140000040ull, -1);
    check("a second put of the same definition: the first answer stays", c3.get((void*)0x140000040ull), 0);

    // Threads putting and reading the same definitions: never a wrong answer.
    Cache c4;
    std::vector<std::thread> ts;
    std::atomic<int> wrong{0};
    for (int t = 0; t < 8; t++)
        ts.emplace_back([&, t] {
            for (int k = 0; k < 20000; k++) {
                uint64_t d = 0x150000000ull + uint64_t((k * 7 + t) % 300) * 0x48;
                int want = int((d / 0x48) % 2) - 1;
                c4.put((void*)d, want);
                int g = c4.get((void*)d);
                if (g != Cache::kUnknown && g != want) wrong++;
            }
        });
    for (auto& t : ts) t.join();
    check("8 threads, 160000 puts and gets: no wrong answer", wrong.load(), 0);

    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
