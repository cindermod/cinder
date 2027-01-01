// ui/page_gif.cpp: a GIF behind a page moves while the page is painted, sleeps otherwise, and gives every picture back.
#include "ui/page_gif.h"
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <set>
#include <thread>

static std::atomic<int> g_checks{0}, g_fail{0};
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s failed\n", __LINE__, #c); } } while (0)
void vp_log(const char*, ...) {}
void cinder_exception_stopped(const void*) {}

using Clock = std::chrono::steady_clock;
static void nap(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
template <class F> static bool soon(F&& f, int ms = 5000) {
    for (const auto end = Clock::now() + std::chrono::milliseconds(ms); Clock::now() < end; nap(2)) if (f()) return true;
    return f();
}

// n frames of 2 x 2, each with a colour of its own (its number), each shown for `delay` hundredths of a second.
static std::shared_ptr<const std::string> gif(int n, int delay, int salt = 0) {
    std::string s = "GIF89a";
    auto u16 = [&](int v) { s += (char)(v & 255), s += (char)(v >> 8); };
    u16(2), u16(2), s += std::string("\xf7\0\0", 3);
    for (int i = 0; i < 256; i++) s += (char)i, s += (char)salt, s += (char)0;
    for (int i = 0; i < n; i++) {
        s += std::string("\x21\xf9\x04\x04", 4), u16(delay), s += std::string("\0\0", 2);
        s += ',', u16(0), u16(0), u16(2), u16(2), s += '\0';
        // codes of nine bits: clear, four times the colour, end
        uint64_t bits = 0;
        int at = 0;
        for (int code : {256, i & 255, i & 255, i & 255, i & 255, 257}) bits |= (uint64_t)code << at, at += 9;
        s += (char)8, s += (char)7;
        for (int b = 0; b < 7; b++) s += (char)(bits >> (8 * b) & 255);
        s += '\0';
    }
    return std::make_shared<const std::string>(s + ";");
}

// Discord and Cinder, as far as the player sees them.
struct World {
    std::mutex mu;
    std::set<void*> alive;
    int made = 0, most = 0, asked = 0, running = 0, wrong = 0;
    std::atomic<bool> may{true}, can_redraw{true}, no_memory{false};
    std::set<uint64_t> due;
    uint64_t painting = 7;
    bool moves = true;
    GifHost host() {
        GifHost h;
        h.make = [this](const uint8_t* px, int, int) -> void* {
            if (no_memory) return nullptr;
            std::lock_guard<std::mutex> lk(mu);
            auto* p = new uint32_t;
            memcpy(p, px, 4);
            alive.insert(p), made++, most = (std::max)(most, (int)alive.size());
            return p;
        };
        h.free = [this](void* p) { std::lock_guard<std::mutex> lk(mu); if (!alive.erase(p)) wrong++; else delete (uint32_t*)p; };
        h.may_move = [this] { return may.load(); };
        h.redraw = [this](uint64_t v) { std::lock_guard<std::mutex> lk(mu); if (!can_redraw) return false; asked++, due.insert(v); return true; };
        h.start = [this](std::function<void()> fn) { { std::lock_guard<std::mutex> lk(mu); running++; } std::thread([this, fn = std::move(fn)]() mutable { fn(); fn = nullptr; std::lock_guard<std::mutex> lk(mu); running--; }).detach(); };
        h.view = [this](const void*) { return painting; };
        h.moves = moves;
        return h;
    }
    int of(int World::* n) { std::lock_guard<std::mutex> lk(mu); return this->*n; }
    bool over() { return soon([&] { std::lock_guard<std::mutex> lk(mu); return !running && alive.empty() && !wrong; }); }
    ~World() { CHECK(over()); }     // (in every case: all is given back, and the thread is gone)
    // The colour that a paint shows now, -1: none.
    int paint(PageSource& s) {
        PageFrame f;
        if (!s.now(this, f)) return -1;
        std::lock_guard<std::mutex> lk(mu);
        if (!alive.contains(f.image)) { wrong++; return -2; }
        return *(uint32_t*)f.image >> 16 & 255;
    }
    // Paints what is asked for, as Discord does, for so long. Gives the colours in their order.
    std::vector<int> run(PageSource& s, int ms) {
        std::vector<int> seen;
        for (const auto end = Clock::now() + std::chrono::milliseconds(ms); Clock::now() < end; nap(1)) {
            bool now;
            { std::lock_guard<std::mutex> lk(mu); now = due.erase(painting); }
            if (now) if (const int c = paint(s); seen.empty() || seen.back() != c) seen.push_back(c);
        }
        return seen;
    }
};
static std::shared_ptr<PageSource> open(World& w, const std::shared_ptr<const std::string>& file) {
    std::string why;
    auto done = std::make_shared<std::atomic<int>>(0);
    auto s = page_source_gif(file, w.host(), [done](const std::string& bad) { *done = bad.empty() ? 1 : 2; }, why);
    CHECK(s && why.empty());
    CHECK(soon([&] { return *done == 1; }));
    return s;
}

int main() {
    {   // it moves, in order and at its speed
        World w;
        auto s = open(w, gif(200, 10));
        CHECK(w.paint(*s) >= 0);
        const auto seen = w.run(*s, 1500);
        CHECK(seen.size() >= 7 && seen.size() <= 16);              // one in 100 ms
        bool up = true;
        for (size_t i = 1; i < seen.size(); i++) up = up && seen[i] > seen[i - 1] && seen[i] - seen[i - 1] <= 3;
        CHECK(up);
        CHECK(w.of(&World::most) <= 4);                                          // shows, waits, and is just let go of
        s.reset();
        CHECK(w.over());
    }
    {   // 50 frames a second: some are left out, and it isn't slower for it
        World w;
        auto s = open(w, gif(250, 2));
        w.paint(*s);
        const auto seen = w.run(*s, 1500);
        CHECK(seen.size() >= 8 && seen.size() <= 21 && seen.back() > 35);
        s.reset();
        CHECK(w.over());
    }
    {   // after the last one the first
        World w;
        auto s = open(w, gif(3, 10));
        w.paint(*s);
        const auto seen = w.run(*s, 900);
        int firsts = 0;
        for (int c : seen) firsts += c == 0;
        CHECK(firsts >= 1 && seen.size() >= 5);
    }
    {   // nobody paints it: no work at all. Painted again: it goes on
        World w;
        auto s = open(w, gif(200, 10));
        w.paint(*s);
        nap(1600);
        const int made = w.of(&World::made), asked = w.of(&World::asked);
        nap(700);
        CHECK(w.of(&World::made) == made && w.of(&World::asked) == asked && made <= 3);
        { std::lock_guard<std::mutex> lk(w.mu); w.due.clear(); }
        const int c = w.paint(*s);
        const auto seen = w.run(*s, 700);
        CHECK(c >= 0 && c <= 2 && seen.size() >= 3 && seen.back() > c);
        s.reset();
        CHECK(w.over());
    }
    {   // never on the screen
        World w;
        auto s = open(w, gif(200, 10));
        nap(400);
        CHECK(w.of(&World::made) <= 2 && !w.of(&World::asked));
    }
    {   // it must not move: still, and on from there once it may
        World w;
        auto s = open(w, gif(200, 10));
        w.paint(*s);
        w.run(*s, 400);
        w.may = false;
        w.run(*s, 200);
        const int made = w.of(&World::made), c = w.paint(*s);
        CHECK(w.run(*s, 700).empty() && w.of(&World::made) == made && w.paint(*s) == c);
        w.may = true;
        const auto seen = w.run(*s, 1400);
        CHECK(seen.size() >= 4 && seen.front() > c && seen.front() <= c + 2);
        s.reset();
        CHECK(w.over());
    }
    {   // a Discord that can't show it moving, or a picture of one frame: the first one, and no thread stays
        World w;
        w.moves = false;
        auto s = open(w, gif(200, 10));
        CHECK(w.paint(*s) == 0 && soon([&] { return !w.of(&World::running); }) && w.paint(*s) == 0 && w.of(&World::made) == 1);
        World one;
        auto t = open(one, gif(1, 10));
        CHECK(one.paint(*t) == 0 && soon([&] { return !one.of(&World::running); }) && one.of(&World::made) == 1);
        s.reset(), t.reset();
        CHECK(w.over() && one.over());
    }
    {   // the view isn't known, or can't be asked: it waits for the next paint
        World w;
        w.painting = 0;
        auto s = open(w, gif(200, 10));
        w.paint(*s);
        nap(500);
        CHECK(w.of(&World::made) <= 2 && !w.of(&World::asked));
        w.painting = 7, w.can_redraw = false;
        w.paint(*s);
        nap(300);
        CHECK(w.of(&World::made) <= 4);
        w.can_redraw = true;
        w.paint(*s);
        CHECK(w.run(*s, 600).size() >= 3);
    }
    {   // no memory: what shows stays
        World w;
        auto s = open(w, gif(200, 10));
        w.paint(*s);
        w.run(*s, 300);
        w.no_memory = true;
        CHECK(soon([&] { w.run(*s, 20); return !w.of(&World::running); }) && w.paint(*s) >= 0);
        s.reset();
        CHECK(w.over());
        World none;
        none.no_memory = true;
        std::string why;
        std::atomic<int> bad{0};
        auto t = page_source_gif(gif(5, 10, 1), none.host(), [&](const std::string& b) { bad = b.empty() ? 1 : 2; }, why);
        PageFrame f;
        CHECK(t && soon([&] { return bad == 2; }) && !t->now(nullptr, f));
        CHECK(soon([&] { return !none.of(&World::running); }));
    }
    {   // pages with the same file share one; one that can't be played says why
        World w;
        const auto file = gif(200, 10);
        auto a = open(w, file);
        std::string why;
        auto b = page_source_gif(std::make_shared<const std::string>(*file), w.host(), nullptr, why);
        CHECK(a == b && w.of(&World::made) <= 2);
        a.reset();
        CHECK(w.paint(*b) >= 0);
        b.reset();
        CHECK(w.over());
        CHECK(!page_source_gif(std::make_shared<const std::string>("GIF89a"), w.host(), nullptr, why) && !why.empty());
        CHECK(!page_source_gif(std::make_shared<const std::string>(file->substr(0, 40)), w.host(), nullptr, why) && !why.empty());
    }
    {   // two windows
        World w;
        auto s = open(w, gif(200, 10));
        w.paint(*s), w.painting = 9, w.paint(*s);
        CHECK(soon([&] { std::lock_guard<std::mutex> lk(w.mu); return w.due.contains(7) && w.due.contains(9); }));
    }
    {   // it goes away at any moment, while it is unpacked or painted
        World w;
        for (int i = 0; i < 150; i++) {
            std::string why;
            auto s = page_source_gif(gif(40, 2, i), w.host(), [](const std::string&) {}, why);
            if (i % 3) { nap(i % 7); w.paint(*s); }
            if (i % 2) w.run(*s, i % 90);
        }
        CHECK(w.over());
    }
    printf("%d checks, %d failed\n", g_checks.load(), g_fail.load());
    return g_fail ? 1 : 0;
}
