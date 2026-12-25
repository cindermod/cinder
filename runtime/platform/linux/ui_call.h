#pragma once
// Runs something of Phoenix's that changes App, on the UI thread between frames (modal_run_ui), and waits for
// what came of it. Never call it on the UI thread. For platform/linux/clipboard.cpp and open.cpp.
#include <chrono>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>

bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn);   // ui/modal.cpp

constexpr int kNotRun = -2;

// fn's answer, or kNotRun: no frame was drawn within a second (the window is on another workspace, or none is
// open). fn doesn't run later then, so what the caller does instead isn't done twice.
inline int run_on_ui(std::function<int(void* app)> fn) {
    struct Handoff {
        std::mutex mu;
        std::condition_variable cv;
        enum { waiting, running, done, given_up } state = waiting;
        int answer = 0;
    };
    auto h = std::make_shared<Handoff>();
    bool asked = modal_run_ui([h, fn = std::move(fn)](const void*, void* app, void*) {
        {
            std::lock_guard<std::mutex> lk(h->mu);
            if (h->state != Handoff::waiting) return;
            h->state = Handoff::running;
        }
        int answer = app ? fn(app) : 0;
        std::lock_guard<std::mutex> lk(h->mu);
        h->answer = answer;
        h->state = Handoff::done;
        h->cv.notify_one();
    });
    if (!asked) return kNotRun;
    std::unique_lock<std::mutex> lk(h->mu);
    h->cv.wait_for(lk, std::chrono::seconds(1), [&] { return h->state != Handoff::waiting; });
    if (h->state == Handoff::waiting) {
        h->state = Handoff::given_up;
        return kNotRun;
    }
    if (!h->cv.wait_for(lk, std::chrono::seconds(5), [&] { return h->state == Handoff::done; })) return 0;
    return h->answer;
}
