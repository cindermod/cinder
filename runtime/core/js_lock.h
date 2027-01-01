#pragma once
// core/js.cpp's JS lock and job queue, apart from QuickJS so test/js_lock_test.cpp runs them.
//
// QuickJS is single-threaded: every call into it holds the JS lock. The "cinder-js" thread runs the
// queued jobs (flux hand-offs, timers, completions) and takes the lock once per job, not per batch,
// so a burst of jobs never holds it for long. A thread of Phoenix's that has to wait for the lock
// (a gateway rewrite, a REST body, a menu being built) counts as a waiter, and before each next job
// the JS thread lets it in first: unlocking and locking again straight away would otherwise win the
// lock back nearly every time.
//
// One job can still be long: a big gateway event (READY is megabytes) is parsed, fed to the stores and
// handed to the plugins in slices (core/flux_slices.h), and between two slices the JS thread lets a
// waiter in without leaving the job (yield_held).
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <type_traits>
#include <vector>
#include "core/js_budget.h"

// How many guarded blocks (core/seh.h) the calling thread is in, where that is known: Linux (core/js.cpp sets it).
inline std::atomic<int (*)()> js_guard_depth{nullptr};

class JsLock {
public:
    static constexpr uint32_t kNoLimit = UINT32_MAX;

    // Lockable (std::lock_guard<JsLock>), recursive. A lock that has to wait counts as a waiter.
    void lock() { lock_for(kNoLimit); }
    bool try_lock() {
        if (!mu_.try_lock()) return false;
        taken();
        return true;
    }
    void unlock() {
        if (--depth_ == 0) owner_.store(std::thread::id(), std::memory_order_relaxed);
        mu_.unlock();
    }

    // After a fault inside a guarded block (core/seh.h) that held the lock: no destructor ran, so it
    // is still taken, and JS was left half way through something. Called by the thread that faulted.
    // If that one holds the lock, JS is marked dead for good and the lock let go, as often as it was
    // taken; whoever waits for it gets it and finds dead() set. True: that was the case.
    bool abandon() {
        if (owner_.load(std::memory_order_relaxed) != std::this_thread::get_id()) return false;
        dead_.store(true, std::memory_order_seq_cst);   // before the lock is free: nobody enters JS unaware
        while (depth_ > 1) unlock();
        unlock();   // the last one: depth_ is another thread's from here on
        return true;
    }
    // The same for one guarded block, by its depth (js_guard_depth): only when the lock was taken inside it, and only as
    // often as it was. A block that ended early while its caller holds the lock (a read in a native function that JS
    // called) changes nothing.
    bool abandon_inside(int depth) {
        if (owner_.load(std::memory_order_relaxed) != std::this_thread::get_id()) return false;
        int keep = depth_ < kLevels ? depth_ : kLevels;
        while (keep > 0 && guards_[keep - 1] >= depth) keep--;
        if (keep == depth_ || keep == kLevels) return false;
        dead_.store(true, std::memory_order_seq_cst);
        for (int n = depth_ - keep; n > 0; n--) unlock();
        return true;
    }
    // JS is dead for good, said by the thread that holds the lock (see JsInside).
    void kill() { dead_.store(true, std::memory_order_seq_cst); }
    // JS must not run again (read under the lock).
    bool dead() const { return dead_.load(std::memory_order_seq_cst); }

    // Waits at most wait_ms (kNoLimit: no bound) for the lock: a real timed wait, woken when it is
    // let go. waited_us: how long it waited (0 when the lock was free). False: not taken.
    bool lock_for(uint32_t wait_ms, uint32_t* waited_us = nullptr) {
        if (waited_us) *waited_us = 0;
        if (try_lock()) return true;
        auto t0 = std::chrono::steady_clock::now();
        waiting_.fetch_add(1, std::memory_order_seq_cst);
        bool got = true;
        if (wait_ms == kNoLimit) mu_.lock();
        else got = mu_.try_lock_until(t0 + std::chrono::milliseconds(wait_ms));
        if (got) taken();
        if (waiting_.fetch_sub(1, std::memory_order_seq_cst) == 1) {
            std::lock_guard<std::mutex> lk(yield_mu_);   // (pairs with the predicate check in yield)
            yield_cv_.notify_all();
        }
        if (waited_us)
            *waited_us = (uint32_t)std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - t0).count();
        return got;
    }

    // The JS thread, holding neither this lock nor the queue's: while another thread waits for the
    // lock, wait (at most max_ms) until it has taken it or given up.
    void yield(uint32_t max_ms = 250) {
        if (waiting_.load(std::memory_order_seq_cst) == 0) return;
        std::unique_lock<std::mutex> lk(yield_mu_);
        yield_cv_.wait_for(lk, std::chrono::milliseconds(max_ms), [this] { return waiting_.load(std::memory_order_seq_cst) == 0; });
    }

    // The JS thread inside a long job, between two of its slices, with no JS on its stack: while
    // another thread waits for the lock, let go of it, wait as yield() does, and take it back. Only
    // when this thread holds the lock once (the job's own JsScope): held more deeply, a caller further
    // up counts on it staying held, and nothing is let go (false). True: it let go.
    bool yield_held(uint32_t max_ms = 250) {
        if (waiting_.load(std::memory_order_seq_cst) == 0 || depth_ != 1) return false;
        suspended_.store(true, std::memory_order_relaxed);
        unlock();
        yield(max_ms);
        mu_.lock();
        taken();
        suspended_.store(false, std::memory_order_relaxed);
        return true;
    }

    // Whether the JS thread is in a job it left in yield_held: for a thread that holds the lock now,
    // the job is half done (read under the lock; it changes only while the JS thread holds it).
    bool suspended() const { return suspended_.load(std::memory_order_relaxed); }

    int waiting() const { return waiting_.load(std::memory_order_relaxed); }

private:
    void taken() {   // by this thread, which holds mu_
        if (depth_ < kLevels) {
            auto guard = js_guard_depth.load(std::memory_order_relaxed);
            guards_[depth_] = guard ? guard() : 0;
        }
        if (depth_++ == 0) owner_.store(std::this_thread::get_id(), std::memory_order_relaxed);
    }

    std::recursive_timed_mutex mu_;
    std::atomic<std::thread::id> owner_{};   // only ever compared with the asking thread's own id
    std::atomic<bool> dead_{false};
    int depth_ = 0;   // how many times the owner holds mu_ (only the owner touches it)
    static constexpr int kLevels = 16;
    int guards_[kLevels] = {};   // how many guarded blocks the owner was in each time it took mu_ (the same)
    std::atomic<bool> suspended_{false};
    std::atomic<int> waiting_{0};
    std::mutex yield_mu_;
    std::condition_variable yield_cv_;
};

// Around a call into QuickJS: fn's result. QuickJS is C and knows no exceptions: one that comes out of a native function
// skips QuickJS's own frames, which leaves the engine half way through a call. A guarded block further up may stop it
// (core/seh.h), and the lock is let go on the way, so JS is marked dead here, before anybody else can enter it.
template <class Fn>
auto js_inside(JsLock& lock, Fn&& fn) {
    struct Inside {
        JsLock& lock;
        bool back = false;
        ~Inside() { if (!back) lock.kill(); }
    } in{lock};
    // Called through a pointer that the compiler can't see through: MSVC (/EHsc) takes it that a C function such as JS_Call
    // throws nothing, and would leave out ~Inside, which is only there for when it does.
    using F = std::remove_reference_t<Fn>;
    using R = decltype(fn());
    R (*volatile call)(F&) = [](F& f) -> R { return f(); };
    auto r = call(fn);
    in.back = true;
    return r;
}

// One job of the JS thread: seq numbers the jobs in the order they were queued. gateway: a gateway
// event handed to the stores and the plugins (core/js.cpp cinder_js_gateway_event); those run in the
// order they came, on the JS thread only (js_take_io). feed: for a gateway event small enough, its
// store update alone, which a gateway rewrite may run ahead of the job (js_feed_ahead); fed: it has.
struct JsJob {
    std::function<void()> fn;
    uint64_t seq = 0;
    bool gateway = false;
    std::function<void()> feed;
    bool fed = false;
};

// The JS thread's jobs. Never freed (see core/js.cpp jsq()).
struct JsQueue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<JsJob> jobs;
    uint64_t next_seq = 0;   // the seq of the next job queued
    bool wake = false;
    bool closed = false;   // JS is off (cinder.js failed): no thread will ever run a job
};

// Queues a job for the JS thread. False (the job is dropped) once the queue is closed.
inline bool js_post(JsQueue& q, std::function<void()> fn, bool gateway = false, std::function<void()> feed = {}) {
    {
        std::lock_guard<std::mutex> lk(q.mu);
        if (q.closed) return false;
        q.jobs.push_back({std::move(fn), q.next_seq++, gateway, std::move(feed), false});
        q.wake = true;
    }
    q.cv.notify_one();
    return true;
}

// JS is off for good: the jobs queued so far are dropped (and what they hold freed) and later ones
// refused, so nothing piles up with no thread to run it.
inline void js_queue_close(JsQueue& q) {
    std::deque<JsJob> dropped;
    std::lock_guard<std::mutex> lk(q.mu);
    q.closed = true;
    dropped.swap(q.jobs);
}

// __native.waitIO, which runs the completions it waits for itself, from any thread that holds the
// JS lock: whether one is queued (under q.mu), and taking them all out of the queue (under q.mu).
// Gateway events stay queued, in their order: run here they could overtake the rest of a big one that
// the JS thread is still handing over in slices.
inline bool js_has_io(const JsQueue& q) {
    for (const JsJob& j : q.jobs)
        if (!j.gateway) return true;
    return false;
}
inline std::deque<JsJob> js_take_io(JsQueue& q) {
    std::deque<JsJob> io, keep;
    for (JsJob& j : q.jobs) (j.gateway ? keep : io).push_back(std::move(j));
    q.jobs.swap(keep);
    return io;
}

// Enters JS for one piece of work: lets a waiting thread in first, takes the lock with scope() (a JsScope
// with its budget), and runs fn unless a fault has stopped JS (JsLock::abandon). That is asked under the
// lock: the thread let in, or one that held the lock meanwhile, may be the one that faulted, so an
// answer from before counts for nothing. False: fn didn't run.
template <class Scope, class Fn>
bool js_enter(JsLock& lock, Scope&& scope, Fn&& fn) {
    lock.yield();
    [[maybe_unused]] auto held = scope();
    if (lock.dead()) return false;
    fn();
    return true;
}

// Runs the jobs that were queued when it was called, one by one, each under the JS lock of its own:
// in_scope(job) enters JS (a JsScope with the job's budget), calls job() and leaves. Jobs queued
// meanwhile (also by the jobs it runs) wait for the next pass, so a steady stream of them never
// keeps the JS thread from its timers and the plugin sync. A job is taken from the queue only once
// the lock is held: code waiting in __native.waitIO holds JS and runs the completions it waits for
// itself, so they must stay queued until then (seq, not a count, marks the end of the pass for
// that reason). After a fault no further job runs (asked under the lock, as in js_enter). Returns how many
// ran.
template <class InScope>
unsigned js_run_queued(JsLock& lock, JsQueue& q, InScope&& in_scope) {
    unsigned n = 0;
    uint64_t end;
    {
        std::lock_guard<std::mutex> lk(q.mu);
        end = q.next_seq;
    }
    auto has_next = [&] { return !q.jobs.empty() && q.jobs.front().seq < end; };   // under q.mu
    for (;;) {
        {
            std::lock_guard<std::mutex> lk(q.mu);
            if (!has_next()) return n;
        }
        lock.yield();
        bool ran = false;
        in_scope([&] {
            if (lock.dead()) return;
            std::function<void()> fn;
            {
                std::lock_guard<std::mutex> lk(q.mu);
                if (!has_next()) return;
                fn = std::move(q.jobs.front().fn);
                q.jobs.pop_front();
            }
            fn();
            ran = true;
        });
        if (!ran) return n;
        n++;
    }
}

// A gateway rewrite, once it holds the JS lock: the store updates of the gateway events queued ahead
// of it, which the JS thread has not run yet, run first (feed, in their order), so the rewrite's
// handlers find the stores as of the frame before theirs rather than a few frames behind. Each event's
// flux job still runs later on the JS thread, with the payload already parsed and fed (cinder.js
// feedEarly / flux), and hands it to the plugins' handlers there; plugin code never runs here.
// Bounded so the rewrite itself stays prompt, and it never feeds out of order. What that costs:
//   - at most kGatewayFeedAheadMs of feeding (checked before each event; one event's feed is a JSON.parse
//     of a frame under kFluxSlicedFrameBytes and the stores' own handler, tens of microseconds);
//     what is left over stays behind and the rewrite runs with the stores that far behind;
//   - never past a big event (no feed: handed over in slices) nor while the JS thread is in the middle
//     of one (lock.suspended()): its later events wait for it, and a rewrite during a READY finds the
//     stores partly fed;
//   - a plugin's flux handler, or a job that is not a gateway event (a click, a timer) and was queued
//     ahead, runs after the stores have taken the later events too.
// Returns how many it fed.
constexpr uint32_t kGatewayFeedAheadMs = 2;
template <class Run>
unsigned js_feed_ahead(JsLock& lock, JsQueue& q, Run&& run, uint32_t budget_ms = kGatewayFeedAheadMs) {
    if (lock.suspended()) return 0;
    auto t0 = std::chrono::steady_clock::now();
    unsigned n = 0;
    for (;;) {
        std::function<void()> feed;
        {
            std::lock_guard<std::mutex> lk(q.mu);
            for (JsJob& j : q.jobs) {
                if (!j.gateway || j.fed) continue;
                if (!j.feed) return n;   // a big one: never past it
                if (std::chrono::steady_clock::now() - t0 >= std::chrono::milliseconds(budget_ms)) return n;
                j.fed = true;   // (nothing else runs it: the JS thread waits for the lock this thread holds)
                feed = j.feed;
                break;
            }
        }
        if (!feed) return n;
        run(feed);
        n++;
    }
}

// How long a gateway rewrite on Phoenix's gateway thread waits for the JS lock. READY comes once per
// connection and carries what fakeNitro, Experiments and ShowHiddenChannels change for the whole
// session: it waits for the plugins' startup first (JsStartup), and for the lock, all within
// kReadyStartupWaitMs. A type a plugin may drop or rewrite waits as long as its rewrite may run, on
// Linux as long as a request's handler may hold the lock on a busy computer (js_budget.h): a frame that
// goes on unchanged shows a blocked message, or a change that stays wrong until reconnect. A type
// that is only watched (the stores' typing interceptors) waits briefly.
//
// How long READY waits for the plugins to start (js_lock_after_startup), from when it came. Discord's
// gateway asks for a heartbeat about every 41 s (HELLO's heartbeat_interval) and closes the
// connection when none comes, and READY is parsed on the task that would send it: so READY never
// waits near that long. 10 s covers a slow machine's whole startup (Cinder's hooks, then every
// plugin's start, each with a budget of 3 s), and a plugin that hangs costs at most this once (and what IDENTIFY waited, below).
constexpr uint32_t kReadyStartupWaitMs = 10000;
// IDENTIFY waits for the startup too, when a plugin that is on changes it: it carries your status and activities
// (IgnoreActivities, CustomIdle). On a busy computer Discord connects before the plugins have started, and it then went out
// without their changes. READY waits for the same startup, but only comes after IDENTIFY: the sign-in is later by the time that
// Discord takes to answer. What Discord sends after an IDENTIFY that waits (heartbeats) goes behind it, on the same task.
constexpr uint32_t kIdentifyStartupWaitMs = 5000;
// The dispatches that carry what is there at sign-in, once per connection: they wait for the plugins'
// startup. Since 2.0.101989 the server that is open at start comes as INITIAL_GUILD, ahead of a READY
// without it: rewritten before ShowHiddenChannels had started, it kept its hidden channels out until
// the next start. Both come on the same task, one after the other. When the first gives up on the
// startup, the second doesn't wait for it again (JsStartup::give_up), so together they stay far below
// the heartbeat's 41 s.
inline bool js_carries_session(const std::string& type) { return type == "READY" || type == "INITIAL_GUILD"; }
// After that, the lock between two plugins: at most one plugin's start (its 3 s budget), and a bit. On Linux a start may take
// longer on a busy computer (js_budget.h), so READY waits longer there too, though not for the longest start (9 s): that
// would hold up Discord's gateway too long.
#ifdef __linux__
constexpr uint32_t kReadyLateLockMs = 7500;
#else
constexpr uint32_t kReadyLateLockMs = 3500;
#endif
constexpr uint32_t kGatewayReadyBudgetMs = 2000;    // READY's run budget (JsScope)
constexpr uint32_t kGatewayReadyAgainMs = 1000;     // a second go without the plugin that used all of that up
constexpr uint32_t kGatewayRewriteBudgetMs = 100;   // the other rewrites' run budget
constexpr uint32_t kGatewayWatchWaitMs = 5;
constexpr uint32_t kJsRequestBudgetMs = 150;        // a request's handlers (js.cpp cinder_js_http)
#ifdef __linux__
constexpr uint32_t kGatewayRewriteWaitMs = js_task_longest_ms(kJsRequestBudgetMs);
#else
constexpr uint32_t kGatewayRewriteWaitMs = kGatewayRewriteBudgetMs;
#endif
// (READY: js_lock_after_startup, within kReadyStartupWaitMs)
inline uint32_t js_gateway_wait_ms(bool ready, bool rewrites) {
    return ready ? kReadyStartupWaitMs : rewrites ? kGatewayRewriteWaitMs : kGatewayWatchWaitMs;
}
// The wait of frames that a plugin may change, in both directions: they come one after the other on the task that sends
// Discord's heartbeats. No request holds the lock for all of kGatewayRewriteWaitMs, so after one wait in vain it is a long
// job that does, for seconds perhaps, and each frame until its end would wait as long for nothing. So they wait
// kGatewayRewriteBudgetMs then, until one gets the lock again.
struct JsFrameWait {
    std::atomic<bool> in_vain{false};
    uint32_t ms() const { return in_vain.load(std::memory_order_relaxed) ? kGatewayRewriteBudgetMs : kGatewayRewriteWaitMs; }
    bool lock_for(JsLock& lock, uint32_t* waited_us = nullptr) {
        const bool got = lock.lock_for(ms(), waited_us);
        in_vain.store(!got, std::memory_order_relaxed);
        return got;
    }
};

// The plugins' startup (core/js.cpp): held from when they are loaded (cinder_js_init, before any
// gateway hook is in on Windows, Linux and macOS) until every plugin that is on has started
// (cinder_js_start's sync). The sync takes the JS lock once per plugin, so a click, a menu, a REST
// body or a gateway rewrite waiting for the lock gets in between two plugins rather than after all
// of them (the rewrite then runs the plugins started so far). READY alone (and IDENTIFY, above) must see every plugin
// started: fakeNitro, Experiments and ShowHiddenChannels change it for the whole session. Its flux
// job is ordered already (the JS thread starts after the sync); its rewrite waits here
// (js_lock_after_startup), at most kReadyStartupWaitMs.
class JsStartup {
public:
    // The plugins are loaded; names: those that are to start (on). From here a READY waits.
    void hold(std::vector<std::string> names) {
        std::lock_guard<std::mutex> lk(mu_);
        running_ = true;
        pending_ = std::move(names);
    }
    void begin() {
        std::lock_guard<std::mutex> lk(mu_);
        running_ = true;
    }
    // What the plugins do is known from here (js.cpp g_plugins_loaded).
    void loaded() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            loaded_ = true;
        }
        cv_.notify_all();
    }
    // Waits for that, or for the startup's end, at most until t.
    void wait_loaded(std::chrono::steady_clock::time_point t) {
        std::unique_lock<std::mutex> lk(mu_);
        if (!late_) cv_.wait_until(lk, t, [this] { return loaded_ || !running_; });
    }
    // One of them has started (or failed to: it had its turn).
    void started(const std::string& name) {
        std::lock_guard<std::mutex> lk(mu_);
        for (size_t i = 0; i < pending_.size(); i++)
            if (pending_[i] == name) { pending_.erase(pending_.begin() + i); break; }
    }
    void end() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            running_ = false;
            pending_.clear();
        }
        cv_.notify_all();
    }
    bool running() {
        std::lock_guard<std::mutex> lk(mu_);
        return running_;
    }
    // Waits until the startup is over, at most until t. False: it still runs (or a READY gave up on
    // it already: then none waits again).
    bool wait_until(std::chrono::steady_clock::time_point t) {
        std::unique_lock<std::mutex> lk(mu_);
        if (late_) return !running_;
        return cv_.wait_until(lk, t, [this] { return !running_; });
    }
    void wait() {
        std::unique_lock<std::mutex> lk(mu_);
        cv_.wait(lk, [this] { return !running_; });
    }
    // The plugins that have not started yet.
    std::vector<std::string> pending() {
        std::lock_guard<std::mutex> lk(mu_);
        return pending_;
    }
    // A READY went on without some of them: later ones don't wait for this startup either.
    void give_up() {
        std::lock_guard<std::mutex> lk(mu_);
        late_ = true;
    }

private:
    std::mutex mu_;
    std::condition_variable cv_;
    bool running_ = false, loaded_ = false, late_ = false;
    std::vector<std::string> pending_;
};

// READY's lock: take(wait_ms), which takes the JS lock within wait_ms (true) or gives up (false),
// once the startup is over, all within limit_ms of READY's coming. A sync that began between the
// wait and the lock (it then waits for the lock before its first plugin) is let go first and waited
// for again. Not over by then: READY takes the lock between two plugins (take(late_lock_ms)) and goes
// on with those started so far; missed(the plugins not started yet) is told once it has the lock (or
// gave up on it), so a plugin that started while READY waited for the lock isn't named (a plugin
// starts under the lock), and not at all when the startup ended meanwhile. False: READY goes to Phoenix without the plugins' rewrite (JS stayed busy).
template <class Take, class Missed>
bool js_lock_after_startup(JsStartup& startup, JsLock& lock, uint32_t limit_ms, Take&& take, Missed&& missed,
                           uint32_t late_lock_ms = kReadyLateLockMs) {
    using Clock = std::chrono::steady_clock;
    const Clock::time_point deadline = Clock::now() + std::chrono::milliseconds(limit_ms);
    for (;;) {
        if (!startup.wait_until(deadline)) {
            startup.give_up();
            const bool got = take(late_lock_ms);
            if (!got || startup.running()) missed(startup.pending());   // (over by then: none missed)
            return got;
        }
        auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
        if (!take(left > 1 ? (uint32_t)left : 1u)) return false;
        if (!startup.running()) return true;
        lock.unlock();
    }
}
