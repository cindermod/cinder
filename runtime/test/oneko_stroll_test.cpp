// plugins/oneko/stroll.h: when the cat drawn into Discord's window needs a frame (Linux). sh test/oneko_stroll_test.sh
#include <atomic>
#include <cstdio>
#include <functional>
#include <set>
#include <thread>
#include "plugins/oneko/stroll.h"

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) { g_checks++; if (!ok) { g_failed++; printf("FAIL %s\n", what); } }
using namespace std::chrono_literals;
using oneko::Stroll;

static std::atomic<int> g_asked{0};
static std::atomic<bool> g_front{true};
static void ask() { g_asked++; }
static bool front() { return g_front; }

// Discord: a frame for each one that is asked for, unless its window is hidden.
struct Window {
    Stroll cat;
    std::atomic<bool> hidden{false}, over{false};
    std::atomic<int> frames{0};
    std::mutex mu;
    Stroll::Seen seen{};
    std::set<std::pair<int, int>> pictures;
    int before = g_asked;
    std::thread walks, draws;
    explicit Window(uint32_t seed = 1) : cat(&ask, &front, seed, 1ms) {   // a hundred times as quick
        walks = std::thread([this] { cat.run(); });
        std::this_thread::sleep_for(20ms);   // it waits for the first frame already
        draw();
        draws = std::thread([this] {
            for (int done = before; !over; std::this_thread::sleep_for(200us))
                if (!hidden && g_asked != done) { done = g_asked; draw(); }
        });
    }
    ~Window() { cat.stop(); walks.join(); over = true; draws.join(); }
    void draw() {
        std::lock_guard<std::mutex> lk(mu);
        seen = cat.frame(1000, 800);
        pictures.insert({seen.picture.column, seen.picture.row});
        frames++;
    }
    Stroll::Seen now() { std::lock_guard<std::mutex> lk(mu); return seen; }
    std::set<std::pair<int, int>> since() { std::lock_guard<std::mutex> lk(mu); return std::exchange(pictures, {}); }
    int asked() const { return g_asked - before; }
};
static bool until(const std::function<bool()>& ok, std::chrono::milliseconds most = 20s) {
    const auto end = std::chrono::steady_clock::now() + most;
    while (std::chrono::steady_clock::now() < end) { if (ok()) return true; std::this_thread::sleep_for(1ms); }
    return ok();
}
static bool sleeps(const Stroll::Seen& s) { return s.picture == oneko::Picture{2, 0}; }
// On a busy machine the steps take longer, and the minute since the mouse moved can be over when it arrives.
static bool rests(const Stroll::Seen& s) { return s.picture == oneko::Picture{3, 3} || sleeps(s); }
static bool near(const Stroll::Seen& s, double x, double y) { return std::hypot(s.x + 16 - x, s.y + 16 - y) < 50; }

int main() {
    g_front = false;   // no tricks: it only sits
    {
        Window w;
        check(w.now().x == 16 && w.now().y == 16, "it begins in the corner");
        std::this_thread::sleep_for(100ms);
        check(w.asked() == 0, "a cat that sits needs no frame");
        w.cat.mouse(700, 500);
        check(until([&] { return near(w.now(), 700, 500) && rests(w.now()); }), "it runs to the mouse");
        const int ran = w.asked();
        check(ran >= 70 && ran < 110, "one frame a step");
        w.cat.mouse(690, 490);
        std::this_thread::sleep_for(50ms);
        check(w.asked() == ran, "a mouse that moves a little beside it needs none");
        w.cat.mouse(5000, 500);
        w.cat.mouse(-3, 500);
        std::this_thread::sleep_for(50ms);
        check(w.asked() == ran, "one outside of the window either");

        check(until([&] { return w.now().picture == oneko::Picture{2, 0}; }), "it sleeps when the mouse has not moved for long");
        const int slept = w.asked();
        std::this_thread::sleep_for(1500ms);
        check(w.asked() == slept, "and then there is no frame at all");
        w.cat.mouse(690, 490);
        std::this_thread::sleep_for(50ms);
        check(w.asked() == slept, "the same place again is no move");
        w.cat.mouse(100, 100);
        check(until([&] { return near(w.now(), 100, 100) && rests(w.now()); }), "the mouse wakes it");

        int on_time = 0, timed = 0;
        for (int i = 0; i < 5; i++) {
            const double x = i % 2 ? 690 : 400;
            w.cat.mouse(x, 490);
            check(until([&] { return near(w.now(), x, 490) && rests(w.now()); }), "it runs there");
            std::this_thread::sleep_for(150ms + i * 60ms);   // into its rest
            if (sleeps(w.now())) continue;
            const auto moved = std::chrono::steady_clock::now();
            w.cat.mouse(x + 3, 490);
            until([&] { return w.now().picture == oneko::Picture{2, 0}; });
            const auto after = std::chrono::steady_clock::now() - moved;
            check(after >= 590ms, "not before the minute is over");
            timed++;
            on_time += after < 750ms;
        }
        check(on_time >= 4 || timed < 5, "asleep a minute after the mouse last moved, whenever in its rest that was");

        w.hidden = true;
        const int shown = w.asked();
        w.cat.mouse(900, 700);
        check(until([&] { return w.asked() != shown; }), "the mouse is followed");
        std::this_thread::sleep_for(200ms);
        check(w.asked() == shown + 1, "a hidden window: one frame is asked for, and it waits");
        w.hidden = false;
        check(until([&] { return near(w.now(), 900, 700); }), "it goes on when the window is back");
    }
    g_front = true;
    {
        Window w(7);
        std::set<std::pair<int, int>> all;
        // The mouse stays about, so that it doesn't sleep for good.
        check(until([&] { w.cat.mouse(g_asked % 2, 0); all.merge(w.since()); return all.count({5, 0}) && all.count({2, 0}); }), "in front it scratches itself and sleeps");
        check(!all.count({2, 1}), "one picture for sleeping");
    }
    { Stroll s(&ask, &front, 1); std::thread t([&] { s.run(); }); s.stop(); t.join(); }   // before any frame
    { Window w; w.hidden = true; w.cat.mouse(900, 700); std::this_thread::sleep_for(20ms); }   // while it waits for one
    printf("%d of %d checks passed\n", g_checks - g_failed, g_checks);
    return g_failed ? 1 : 0;
}
