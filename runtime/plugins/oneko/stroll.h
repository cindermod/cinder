// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// When the cat of cat.h moves while it is drawn into Discord's own window (native.cpp, Linux). Discord draws its whole
// window for each picture of the cat, so there is a frame only when the cat looks different, and none:
//   - while it sits or sleeps: its thread works out when it next does something and sleeps until then, or until the mouse
//     is far enough away. A minute after the mouse last moved the cat sleeps until it does. A sleeping cat is one
//     picture here (oneko.js has two that take turns);
//   - while the window shows none: the next step waits until the last one was drawn, so a hidden window's cat stands still;
//   - for its tricks (scratching, sleeping) while Discord is in the background: it only sits then.
// No system calls: test/oneko_stroll_test.cpp.
#pragma once
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <random>
#include <utility>
#include "plugins/oneko/cat.h"

namespace oneko {

class Stroll {
public:
    using Clock = std::chrono::steady_clock;
    struct Seen { double x, y; Picture picture; };   // the picture's top left corner

    // redraw: asks for a frame, any thread. focused: whether Discord is in front. tick: one step of oneko.js.
    Stroll(void (*redraw)(), bool (*focused)(), uint32_t seed, std::chrono::milliseconds tick = std::chrono::milliseconds(100))
        : redraw_(redraw), focused_(focused), tick_(tick), rng_(seed) {}

    // UI thread, in each frame of a window of that size: what to draw.
    Seen frame(double width, double height) {
        std::lock_guard<std::mutex> lk(mu_);
        const bool first = width_ <= 0;   // run() waits for it
        width_ = width;
        height_ = height;
        if (first || owed_) { owed_ = false; cv_.notify_one(); }
        shown_ = look();
        return shown_;
    }
    // UI thread: the mouse is there. One outside of the window was last seen where it left, as a page sees it.
    void mouse(double x, double y) {
        std::lock_guard<std::mutex> lk(mu_);
        if (x < 0 || y < 0 || x >= width_ || y >= height_ || (x == mouse_x_ && y == mouse_y_)) return;
        mouse_x_ = x;
        mouse_y_ = y;
        moved_ = Clock::now();
        if (resting_ && far()) cv_.notify_one();
    }
    void stop() {
        std::lock_guard<std::mutex> lk(mu_);
        stopped_ = true;
        cv_.notify_one();
    }

    // The cat's thread, until stop().
    void run() {
        std::unique_lock<std::mutex> lk(mu_);
        cv_.wait(lk, [&] { return stopped_ || width_ > 0; });
        Clock::time_point at = Clock::now();
        while (!stopped_) {
            const int steps = asleep_ ? kForever : std::min(ahead(), awake());
            resting_ = steps > 1;
            const auto woken = [&] { return stopped_ || (resting_ && far()); };
            if (steps == kForever) cv_.wait(lk, woken);
            else cv_.wait_until(lk, at + steps * tick_, woken);
            resting_ = false;
            if (stopped_) return;
            const auto now = Clock::now();
            if (asleep_) at = now;
            else {
                const int passed = std::min<int64_t>((now - at) / tick_, steps);
                for (int i = 1; i < passed; i++) step(rng_, cat_, true);   // nothing of these is seen
                at += std::max(passed, 1) * tick_;
                if (at + tick_ < now) at = now;   // the machine slept, or was busy
            }
            asleep_ = false;
            cat_.mouse_x = mouse_x_;
            cat_.mouse_y = mouse_y_;
            bool tricks = true;
            if (!far()) {   // (it may ask the X server: not under the lock)
                lk.unlock();
                tricks = focused_();
                lk.lock();
            }
            step(rng_, cat_, tricks);
            if (!far() && now - moved_ >= kQuiet * tick_) asleep_ = true;
            if (same(look(), shown_)) continue;
            owed_ = true;
            lk.unlock();
            redraw_();
            lk.lock();
            cv_.wait(lk, [&] { return stopped_ || !owed_; });
        }
    }

private:
    static constexpr int kQuiet = 600;   // steps, a minute: then it sleeps until the mouse moves away
    static constexpr int kForever = 1 << 20;

    static bool same(const Seen& a, const Seen& b) { return a.x == b.x && a.y == b.y && a.picture == b.picture; }
    bool far() const {    // cat.h's distance
        const double dx = cat_.x - mouse_x_, dy = cat_.y - mouse_y_;
        return std::sqrt(dx * dx + dy * dy) >= 48;
    }

    // On whole pixels, and inside a window that has become smaller.
    Seen look() const {
        const auto corner = [](double middle, double size) { return std::round(std::max(0.0, std::min(middle, size - kSize / 2) - kSize / 2)); };
        Picture p = asleep_ || cat_.picture == Picture{2, 1} ? Picture{2, 0} : cat_.picture;
        return {corner(cat_.x, width_), corner(cat_.y, height_), p};
    }
    // tricks: whether it may begin one.
    void step(std::minstd_rand& rng, Cat& cat, bool tricks) const {
        cat.step(width_, height_, [&](int n) { const int r = (int)(rng() % (unsigned)n); return !tricks && n == 200 ? 1 : r; });
    }
    // How many steps are left until it sleeps because the mouse is still.
    int awake() const {
        const auto quiet = (Clock::now() - moved_) / tick_;
        return quiet < kQuiet ? kQuiet - (int)quiet : 1;
    }
    // How many steps from now the cat looks different, if the mouse stays where it is.
    int ahead() const {
        if (far()) return 1;
        Stroll next(*this, 0);
        for (int n = 1; n < kQuiet; n++) {
            next.step(next.rng_, next.cat_, true);
            if (!same(next.look(), look())) return n;
        }
        return kQuiet;
    }
    Stroll(const Stroll& o, int) : redraw_(o.redraw_), focused_(o.focused_), tick_(o.tick_), rng_(o.rng_), cat_(o.cat_), width_(o.width_), height_(o.height_) {}

    void (*const redraw_)();
    bool (*const focused_)();
    const std::chrono::milliseconds tick_;
    std::mutex mu_;
    std::condition_variable cv_;
    // All under mu_.
    std::minstd_rand rng_;
    Cat cat_;
    Seen shown_{-1, -1, {}};
    double width_ = 0, height_ = 0, mouse_x_ = 0, mouse_y_ = 0;
    Clock::time_point moved_ = Clock::now();   // when the mouse last did
    bool stopped_ = false, owed_ = false, resting_ = false, asleep_ = false;
};

}  // namespace oneko
