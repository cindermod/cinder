// plugins/oneko/cat.h: the cat's rules and pictures, against oneko.js. And runner.h: one cat at a time.
//   test\oneko_test.cmd (Windows), sh test/oneko_test.sh (elsewhere)
#include "plugins/oneko/cat.h"
#include "plugins/oneko/runner.h"
#include <condition_variable>
#include <cstdio>
#include <set>
#include <thread>
#include <utility>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) { g_checks++; if (!ok) { g_failed++; printf("FAIL %s\n", what); } }
using oneko::Cat;
using oneko::Picture;
using Set = std::set<std::pair<int, int>>;
static int never(int n) { return n - 1; }

// The pictures of a cat that runs from the middle towards (dx, dy).
static Set towards(double dx, double dy) {
    Cat c;
    c.x = c.y = 500;
    c.mouse_x = 500 + dx; c.mouse_y = 500 + dy;
    Set seen;
    for (int i = 0; i < 4; i++) { c.step(1000, 1000, never); seen.insert({c.picture.column, c.picture.row}); }
    return seen;
}

// The thread of native.cpp without its window.
struct Stop {
    static inline bool possible = true;
    std::mutex mu;
    std::condition_variable cv;
    bool stopped = false;
    bool ok() const { return possible; }
    void set() { std::lock_guard<std::mutex> lk(mu); stopped = true; cv.notify_all(); }
    void wait() { std::unique_lock<std::mutex> lk(mu); cv.wait(lk, [&] { return stopped; }); }
};
using Runner = oneko::Runner<Stop>;
static void runner() {
    Runner r;
    std::vector<std::thread> threads;
    std::vector<Runner::Ref> runs;
    bool window = true, ends = false;
    int late = 0;
    auto launch = [&](const Runner::Ref& run) {
        runs.push_back(run);
        threads.emplace_back([&r, run, window, ends, late] {
            if (late) std::this_thread::sleep_for(std::chrono::milliseconds(late));
            run->up.set_value(window);
            if (window && !ends) run->stop.wait();
            r.ended(run);
        });
        return true;
    };
    auto join = [&] { for (auto& t : threads) t.join(); threads.clear(); };

    window = false;
    check(!r.on(launch), "no window: says so");
    check(!r.on(launch) && runs.size() == 2, "the next try is a real one");
    window = true;
    check(r.on(launch) && runs.size() == 3, "and works once a window can be made");
    check(r.on(launch) && runs.size() == 3, "on twice: still one cat");
    for (int i = 0; i < 200; i++) { r.off(); if (!r.on(launch)) check(false, "off and on quickly"); }
    check(runs.size() == 203, "off and on quickly: a new cat each time");
    int left = 0;
    for (auto& x : runs) { std::lock_guard<std::mutex> lk(x->stop.mu); left += !x->stop.stopped; }
    check(left == 1, "and all but the last are told to go");
    r.ended(runs[2]);
    check(r.on(launch) && runs.size() == 203, "the end of an older one leaves the newer one alone");
    r.off();
    join();
    check(runs.back()->stop.stopped, "off: none is left");

    ends = true;
    check(r.on(launch), "one that goes away by itself");
    join();
    ends = false;
    size_t before = runs.size();
    check(r.on(launch) && runs.size() == before + 1, "is forgotten: the next one is started");
    r.off();
    join();

    late = 200;
    check(!r.on(launch, std::chrono::milliseconds(20)), "a window that takes too long");
    join();
    check(runs.back()->stop.stopped, "is taken away as soon as it is there");
    late = 0;
    before = runs.size();
    check(!r.on([](const Runner::Ref&) { return false; }), "no thread");
    Stop::possible = false;
    check(!r.on(launch) && runs.size() == before, "nothing to stop it with: not started");
    Stop::possible = true;
    check(r.on(launch), "and it works again after both");
    r.off();
    join();
}

int main() {
    runner();
    const std::vector<uint8_t> sheet = oneko::sheet();
    check(sheet.size() == 256 * 128, "the sheet unpacks to its full size");
    if (sheet.empty()) return 1;
    for (int row = 0; row < oneko::kRows; row++)
        for (int column = 0; column < oneko::kColumns; column++) {
            int black = 0, white = 0;
            static uint32_t px[32 * 32];
            oneko::draw(sheet, {column, row}, 1, px);
            for (uint32_t p : px) { black += p == 0xff000000u; white += p == 0xffffffffu; }
            check(black > 50 && white > 50, "every picture has a cat in it");
        }
    {
        std::vector<uint32_t> one(32 * 32), three(96 * 96);
        oneko::draw(sheet, {3, 3}, 1, one.data());
        oneko::draw(sheet, {3, 3}, 3, three.data());
        bool same = true;
        for (int y = 0; y < 96; y++) for (int x = 0; x < 96; x++) same &= three[y * 96 + x] == one[y / 3 * 32 + x / 3];
        check(same, "three times as large, the same cat");
    }
    check(oneko::scale_for(96) == 1 && oneko::scale_for(120) == 1 && oneko::scale_for(144) == 2 && oneko::scale_for(192) == 2 && oneko::scale_for(288) == 3,
          "size at 100, 125, 150, 200 and 300 %");
    check(oneko::scale_for(0) == 1 && oneko::scale_for(100000) == 8, "a scaling nobody has");
    // oneko.js's spriteSets, with its negative positions turned round.
    check(towards(0, -300) == Set{{1, 2}, {1, 3}}, "north");
    check(towards(0, 300) == Set{{6, 3}, {7, 2}}, "south");
    check(towards(300, 0) == Set{{3, 0}, {3, 1}}, "east");
    check(towards(-300, 0) == Set{{4, 2}, {4, 3}}, "west");
    check(towards(300, -300) == Set{{0, 2}, {0, 3}}, "north east");
    check(towards(-300, -300) == Set{{1, 0}, {1, 1}}, "north west");
    check(towards(300, 300) == Set{{5, 1}, {5, 2}}, "south east");
    check(towards(-300, 300) == Set{{5, 3}, {6, 1}}, "south west");
    {
        Cat c;
        c.mouse_x = 432; c.mouse_y = 32;
        c.step(1000, 1000, never);
        check(c.x == 42 && c.y == 32, "ten pixels a step");
        for (int i = 0; i < 100; i++) c.step(1000, 1000, never);
        check(c.x > 384 && c.x < 396 && c.picture == Picture{3, 3}, "stops next to the mouse and sits");
        c.mouse_x = 900;
        double x = c.x;
        c.step(1000, 1000, never);
        check(c.x == x && c.picture == Picture{7, 3}, "looks up before it runs");
        int waited = 1;
        while (waited < 50) { c.step(1000, 1000, never); if (c.x != x) break; waited++; }
        check(waited == 6, "for six steps");
    }
    {
        Cat c;
        c.x = c.y = c.mouse_x = c.mouse_y = 500;
        auto sleepy = [](int) { return 0; };   // the first of each choice: starts at once, and sleeps
        for (int i = 0; i < 11; i++) c.step(1000, 1000, sleepy);
        check(c.picture == Picture{3, 2}, "gets tired");
        Set seen;
        int n = 0;
        while (c.picture != Picture{3, 3} && n < 500) { if (n > 7) seen.insert({c.picture.column, c.picture.row}); c.step(1000, 1000, never); n++; }
        check(n > 180 && n < 250 && seen == Set{{2, 0}, {2, 1}}, "sleeps and wakes up again");
    }
    {
        Cat c;
        c.x = c.y = 16; c.mouse_x = c.mouse_y = 10;
        for (int i = 0; i < 11; i++) c.step(1000, 1000, [](int n) { return n == 200 ? 0 : n - 1; });
        check(c.picture.column == 0 && c.picture.row < 2, "scratches the wall it sits at");
    }
    {
        Cat c;
        c.x = c.mouse_x = 990; c.y = c.mouse_y = 700;
        c.step(400, 300, never);
        check(c.x == 384 && c.y == 284, "a smaller window: back inside");
        c.step(10, 10, never);
        check(c.x == 16 && c.y == 16, "a tiny one");
        c.mouse_x = c.x; c.mouse_y = c.y;
        for (int i = 0; i < 5000; i++) c.step(1000, 1000, never);
        check(c.picture == Picture{3, 3}, "sits for as long as nothing happens");
    }
    printf("oneko_test: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
