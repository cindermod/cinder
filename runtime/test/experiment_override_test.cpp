// Experiment overrides' logic (core/experiment_override.h), as core/experiments.cpp's hook runs
// it on every evaluation: the fixed list, the denylist, and the per-definition cache, on made-up
// definitions. Run from runtime/:  sh test/experiment_override_test.sh  or
// test\experiment_override_test.cmd
#include <atomic>
#include <barrier>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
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

    // The list: one entry, PictureInPicture's, forced on.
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

    // ReadOnly: the classification the hook uses, on a made-up PE image (headers as Windows maps
    // them: e_lfanew at 0x3c, "PE\0\0", NumberOfSections, SizeOfOptionalHeader, 40-byte sections).
    {
        std::vector<uint8_t> img(0x6000, 0);
        auto put32 = [&](size_t at, uint32_t v) { std::memcpy(&img[at], &v, 4); };
        auto put16 = [&](size_t at, uint16_t v) { std::memcpy(&img[at], &v, 2); };
        img[0] = 'M'; img[1] = 'Z';
        put32(0x3c, 0x80);
        std::memcpy(&img[0x80], "PE\0\0", 4);
        put16(0x80 + 6, 5);          // sections
        put16(0x80 + 20, 0xf0);      // optional header size
        size_t sec = 0x80 + 24 + 0xf0;
        struct S { const char* name; uint32_t va, vsize, raw, ch; } secs[] = {
            {".text", 0x1000, 0x1000, 0x1000, 0x60000020},    // code, execute, read
            {".rdata", 0x2000, 0x1000, 0x1000, 0x40000040},   // read only
            {".data", 0x3000, 0x1000, 0x800, 0xC0000040},     // read, write
            {".pdata", 0x4000, 0, 0x200, 0x40000040},         // read only, VirtualSize 0: raw size
            {".bss", 0x5000, 0x800, 0, 0x80000080},           // write only
        };
        for (const S& x : secs) {
            std::memcpy(&img[sec], x.name, std::strlen(x.name));
            put32(sec + 8, x.vsize); put32(sec + 12, x.va); put32(sec + 16, x.raw); put32(sec + 36, x.ch);
            sec += 40;
        }
        const uint8_t* b = img.data();
        ReadOnly ro = ReadOnly::of(b);
        check("read-only sections: .text, .rdata, .pdata", ro.size(), size_t(3));
        check("a definition in .rdata: cacheable", ro.contains(b + 0x2100, 0x40), true);
        check("a definition in .data (writable): not", ro.contains(b + 0x3100, 0x40), false);
        check("one in .bss: not", ro.contains(b + 0x5100, 0x40), false);
        check("one running past .rdata's end: not", ro.contains(b + 0x2fe0, 0x40), false);
        check("one in .pdata (raw size used): cacheable", ro.contains(b + 0x4100, 0x40), true);
        check("the headers, outside every section: not", ro.contains(b + 0x100, 0x40), false);
        check("the heap: not", ro.contains(&reads, 0x40), false);
        std::vector<uint8_t> bad = img;
        bad[0x81] = 'X';
        check("no PE signature: nothing cacheable", ReadOnly::of(bad.data()).size(), size_t(0));
        bad = img; bad[0] = 'X';
        check("no MZ: nothing cacheable", ReadOnly::of(bad.data()).size(), size_t(0));
        check("no image: nothing cacheable", ReadOnly::of(nullptr).size(), size_t(0));
        // The same for an ELF image: its segments without write access, and the part that is read-only
        // once the loader is done with it (Linux: definitions are in .data.rel.ro), in whole pages.
        {
            std::vector<uint8_t> elf(0x9000, 0);
            auto put = [&](size_t at, uint64_t v, size_t n) { std::memcpy(&elf[at], &v, n); };
            std::memcpy(&elf[0], "\x7f" "ELF\2\1", 6);
            put(0x20, 0x40, 8); put(0x36, 0x38, 2);
            struct P { uint32_t type, flags; uint64_t va, size; } segs[] = {
                {6, 4, 0x40, 0x1c0},                    // the headers' own entry
                {1, 4, 0, 0x2000},                      // read only
                {1, 5, 0x2000, 0x1000},                 // code
                {1, 6, 0x3800, 0x5000},                 // data
                {0x6474e552, 4, 0x3800, 0x2a00},        // read-only after the start: up to 0x6200
            };
            put(0x38, std::size(segs), 2);
            for (size_t i = 0; i < std::size(segs); i++) {
                size_t at = 0x40 + 0x38 * i;
                put(at, segs[i].type, 4); put(at + 4, segs[i].flags, 4); put(at + 0x10, segs[i].va, 8); put(at + 0x28, segs[i].size, 8);
            }
            const uint8_t* e = elf.data();
            ReadOnly parts = ReadOnly::of(e);
            check("ELF: the two segments without write access, and the read-only data", parts.size(), size_t(3));
            check("ELF: a definition in the read-only data: cacheable", parts.contains(e + 0x3800, 0x40) && parts.contains(e + 0x5fc0, 0x40), true);
            check("ELF: one on its last page, which stays writable: not", parts.contains(e + 0x5fe0, 0x40) || parts.contains(e + 0x6100, 0x40), false);
            check("ELF: one in the data: not", parts.contains(e + 0x7000, 0x40), false);
            check("ELF: one in the read-only segment: cacheable", parts.contains(e + 0x1000, 0x40), true);
            for (size_t at : {size_t(1), size_t(4), size_t(0x36), size_t(0x21)}) {
                std::vector<uint8_t> broken = elf;
                broken[at] ^= 0x7f;
                check("ELF: a header that isn't one: nothing cacheable", ReadOnly::of(broken.data()).size(), size_t(0));
            }
        }
        // forced() with the real classification: the .data definition's name is read every time.
        Cache c6;
        int r = 0;
        auto name_at = [&](const void*) { r++; return std::string_view("2026-11-media-picture-in-picture"); };
        auto ro_static = [&](const void* d) { return ro.contains(d, 0x40); };
        for (int k = 0; k < 3; k++) forced(c6, b + 0x2100, name_at, ro_static, [](size_t) { return true; });
        check("forced(): an .rdata definition's name read once", r, 1);
        for (int k = 0; k < 3; k++) forced(c6, b + 0x3100, name_at, ro_static, [](size_t) { return true; });
        check("forced(): a .data definition's name read every time", r, 4);
    }

    // PluginsOn: the settings are read at most once per interval; in between, the snapshot.
    {
        PluginsOn p;
        uint64_t clock = 1000;
        int readsN = 0;
        uint32_t state = 1;
        auto now = [&] { return clock; };
        auto read = [&] { readsN++; return state; };
        check("first evaluation reads the settings", p.get(now, read), 1u);
        state = 0;
        for (int k = 0; k < 100; k++) p.get(now, read);
        clock += PluginsOn::kIntervalMs - 1;
        check("within the interval: no more reads, the snapshot answers", std::make_pair(readsN, p.get(now, read)), std::make_pair(1, 1u));
        clock += 1;
        check("after it: read again (the plugin turned off shows)", std::make_pair(p.get(now, read), readsN), std::make_pair(0u, 2));
        // Threads, in rounds one interval apart, the clock still within a round. The read only ends
        // once every other thread has come back from get() or is in a read too, so all of them
        // call while it runs, however they are scheduled. The deadline only ends a failing run.
        constexpr int kThreads = 8, kRounds = 200;
        PluginsOn q;
        std::atomic<int> inside{0}, overlap{0}, tr{0}, seen{0}, badValue{0}, stuck{0};
        std::barrier sync(kThreads);
        std::vector<std::thread> ts2;
        for (int t = 0; t < kThreads; t++)
            ts2.emplace_back([&, t] {
                for (int r = 0; r < kRounds; r++) {
                    sync.arrive_and_wait();
                    bool reader = false;
                    uint32_t got = q.get([&] { return uint64_t(r) * PluginsOn::kIntervalMs; }, [&] {
                        reader = true;
                        if (inside.fetch_add(1)) overlap++;
                        tr++;
                        seen++;
                        auto end = std::chrono::steady_clock::now() + std::chrono::seconds(5);
                        while (seen.load() < kThreads && !stuck.load()) {
                            if (std::chrono::steady_clock::now() > end) stuck++;
                            std::this_thread::yield();
                        }
                        inside.fetch_sub(1);
                        return uint32_t(r + 1);
                    });
                    if (!reader) seen++;
                    if (got != uint32_t(reader ? r + 1 : r)) badValue++;   // the others: the last snapshot
                    sync.arrive_and_wait();
                    if (t == 0) seen = 0;
                    sync.arrive_and_wait();
                }
            });
        for (auto& t : ts2) t.join();
        check("8 threads: never two settings reads at once", overlap.load(), 0);
        check("... exactly one read per interval", tr.load(), kRounds);
        check("... nobody waits for the thread that reads", stuck.load(), 0);
        check("... they get the last snapshot meanwhile", badValue.load(), 0);
        // The same rounds without waiting in the read: a thread that saw the interval was over, but
        // gets its turn after another one's refresh, looks at the clock again and doesn't read.
        constexpr int kFreeRounds = 5000;
        PluginsOn free;
        std::atomic<int> freeReads{0};
        std::vector<std::thread> ts3;
        for (int t = 0; t < kThreads; t++)
            ts3.emplace_back([&] {
                for (int r = 0; r < kFreeRounds; r++) {
                    sync.arrive_and_wait();
                    for (int k = 0; k < 4; k++)
                        free.get([&] { return uint64_t(r) * PluginsOn::kIntervalMs; }, [&] { freeReads++; return 1u; });
                }
            });
        for (auto& t : ts3) t.join();
        check("8 threads, reads that end at once: still one per interval", freeReads.load(), kFreeRounds);
    }

    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
