// See deferred.h.
#include "core/deferred.h"
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

extern void vp_log(const char* fmt, ...);

namespace {
std::mutex g_mu;
std::condition_variable g_cv, g_idle;
std::deque<std::function<void()>> g_jobs;
unsigned long long g_queued = 0, g_done = 0;
bool g_started = false;

void run_one(std::function<void()>& job) {
    try {
        job();
    } catch (...) {
        vp_log("deferred: a job threw, skipped");
    }
}

void worker() {
    std::unique_lock<std::mutex> lk(g_mu);
    for (;;) {
        g_cv.wait(lk, [] { return !g_jobs.empty(); });
        std::function<void()> job = std::move(g_jobs.front());
        g_jobs.pop_front();
        lk.unlock();
        run_one(job);
        lk.lock();
        g_done++;
        g_idle.notify_all();
    }
}
}  // namespace

void cinder_defer(std::function<void()> job) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_started) {
        g_started = true;
        std::thread(worker).detach();
    }
    g_jobs.push_back(std::move(job));
    g_queued++;
    g_cv.notify_one();
}

void cinder_defer_drain() {
    std::unique_lock<std::mutex> lk(g_mu);
    unsigned long long target = g_queued;
    g_idle.wait(lk, [target] { return g_done >= target; });
}
