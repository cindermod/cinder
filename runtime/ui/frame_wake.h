#pragma once
// When to wake Phoenix's UI thread for what waits for a frame (Linux), apart from Phoenix so
// test/frame_wake_test.cpp runs it. ui/modal.cpp says what the wake does.
//
// Phoenix draws a frame only when something in the window changed, so at rest there is none for as long as
// nothing happens. Everything of Cinder's that waits for one (a toast, a modal, a redraw) asks here:
//   - no frame lately: the UI thread is woken at once;
//   - Phoenix is drawing (typing, an animation): its next frame most likely comes on its own and takes
//     along what waits. A wake would only make it draw more than it shows. So the wait is looked at again
//     kSoonMs later, and the UI thread is woken if it is still there.
// One wake serves all that waits. When nothing waits, the one thread here sleeps without a time limit.
// It never ends, so an object of this is never destroyed either.
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <system_error>
#include <thread>
#include "core/thread_name.h"

class FrameWake {
public:
    static constexpr uint64_t kSoonMs = 25;   // longer than the time between two frames at 60 Hz

    // wake: posts to the UI thread. Any thread calls it, also while the caller holds a lock of its own: it takes none.
    // waits: whether something still waits when the time to look again has come.
    FrameWake(void (*wake)(), bool (*waits)()) : wake_(wake), waits_(waits) {}
    FrameWake(const FrameWake&) = delete;

    // UI thread, at each frame.
    void frame(uint64_t now) { last_.store(now, std::memory_order_relaxed); }
    // Any thread: something waits for a frame.
    void ask(uint64_t now) {
        const uint64_t last = last_.load(std::memory_order_relaxed);
        if (last && now < last + kSoonMs) look_at(last + kSoonMs);
        else wake_();
    }
    // Any thread: something waits for this time (GetTickCount64's clock) and for a frame or a wake after it.
    void look_at(uint64_t at) {
        std::lock_guard<std::mutex> lk(mu_);
        if (at_ && at_ <= at) return;   // looked at before then: what still waits after it is asked for again there
        at_ = at;
        if (!started_) {
            try {
                std::thread([this] { run(); }).detach();   // for as long as Phoenix runs, as this object
                started_ = true;
            } catch (const std::system_error&) { at_ = 0; return; }   // no thread to be had: it waits for a frame
        }
        cv_.notify_one();
    }

private:
    static uint64_t clock() {   // GetTickCount64 on Linux
        return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    }
    void run() {
        cinder_thread_name("cinder-frames");
        std::unique_lock<std::mutex> lk(mu_);
        for (;;) {
            if (!at_) { cv_.wait(lk); continue; }
            const uint64_t now = clock();
            if (now < at_) { cv_.wait_for(lk, std::chrono::milliseconds(at_ - now)); continue; }
            at_ = 0;
            lk.unlock();
            if (waits_()) wake_();
            lk.lock();
        }
    }

    void (*const wake_)();
    bool (*const waits_)();
    std::atomic<uint64_t> last_{0};
    std::mutex mu_;
    std::condition_variable cv_;
    uint64_t at_ = 0;        // under mu_, as started_; 0: nothing to look at
    bool started_ = false;
};
