// See deferred.h.
#include "core/deferred.h"
#include <condition_variable>
#include <deque>
#include <mutex>
#include <system_error>
#include <thread>

#include "core/log.h"
#include "core/thread_name.h"

namespace {
// Never freed: a detached thread still waits on the condition variable when the process exits,
// and on Linux exit() runs static destructors; destroying a condition variable that has a waiter
// blocks forever on newer glibc (pthread_cond_destroy waits for its waiters).
struct State {
    std::mutex mu;
    std::condition_variable cv, idle;
    std::deque<std::function<void()>> jobs;
    unsigned long long queued = 0, done = 0;
    bool started = false;
};
State& st() {
    static State* s = new State;
    return *s;
}

void run_one(std::function<void()>& job) {
    try {
        job();
    } catch (...) {
        vp_log("deferred: a job threw, skipped");
    }
}

void worker() {
    cinder_thread_name("cinder-defer");
    std::unique_lock<std::mutex> lk(st().mu);
    for (;;) {
        st().cv.wait(lk, [] { return !st().jobs.empty(); });
        std::function<void()> job = std::move(st().jobs.front());
        st().jobs.pop_front();
        lk.unlock();
        run_one(job);
        lk.lock();
        st().done++;
        st().idle.notify_all();
    }
}
}  // namespace

void cinder_defer(std::function<void()> job) {
    std::lock_guard<std::mutex> lk(st().mu);
    if (!st().started) {
        // (No thread to be had: this job is left out and the next one tries again. Phoenix's threads call this, where nothing
        // may be thrown.)
        try { std::thread(worker).detach(); st().started = true; }
        catch (const std::system_error&) { return; }
    }
    st().jobs.push_back(std::move(job));
    st().queued++;
    st().cv.notify_one();
}

void cinder_defer_drain() {
    std::unique_lock<std::mutex> lk(st().mu);
    unsigned long long target = st().queued;
    st().idle.wait(lk, [target] { return st().done >= target; });
}
