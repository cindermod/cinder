// core/js_lock.h: the JS thread runs a burst of jobs while Phoenix's gateway thread waits for the
// JS lock to rewrite a frame. The gateway must get the lock within the wait it is given (a dropped
// or rewritten type: its 100 ms run budget), not after the whole burst; a wait that runs out must
// end close to its limit and report the time it waited; READY waits for the plugins' startup and the
// lock, within its limit, wherever it comes. Built and run by test/js_lock_test.sh.
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN   // (else windows.h defines `small`)
#include <windows.h>
#include <timeapi.h>
#pragma comment(lib, "winmm.lib")
#endif
#include "core/js_lock.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

using Clock = std::chrono::steady_clock;
static double ms_since(Clock::time_point t) { return std::chrono::duration<double, std::milli>(Clock::now() - t).count(); }

// How late a timed wait may end. Under a sanitizer a held 100 ms wait has ended 110.01 ms after it
// began (ThreadSanitizer): room there; a normal build keeps 10 ms, which a ~16 ms retry exceeds.
#if defined(__SANITIZE_THREAD__) || defined(__SANITIZE_ADDRESS__)
#define CINDER_TEST_SANITIZED 1
#elif defined(__has_feature)
#if __has_feature(thread_sanitizer) || __has_feature(address_sanitizer)
#define CINDER_TEST_SANITIZED 1
#endif
#endif
#ifdef CINDER_TEST_SANITIZED
static constexpr double kLateMs = 50.0;
#else
static constexpr double kLateMs = 10.0;
#endif

// Work of about ms. Not a sleep: a short one takes up to 16 ms on Windows, and longer on a busy machine.
static void work(double ms) { for (auto t0 = Clock::now(); ms_since(t0) < ms;) {} }

static void post(JsQueue& q, std::function<void()> fn) { js_post(q, std::move(fn)); }
static size_t queued(JsQueue& q) { std::lock_guard<std::mutex> lk(q.mu); return q.jobs.size(); }

// A burst of jobs (a busy channel, a reconnect replay): each holds JS for job_ms. The JS thread runs
// them as core/js.cpp's js_thread does; meanwhile a gateway thread asks for the lock `tries` times
// with the wait a rewritten type gets. Every try must get the lock, and be let in before the next job:
// counted in jobs, which a busy machine doesn't change.
static void burst(const char* what, bool rewrites, int jobs, int job_ms, int tries, int gap_ms, bool plain_lock = false) {
    JsLock lock;
    JsQueue q;
    std::atomic<int> ran{0}, order_bad{0};
    std::atomic<bool> started{false};
    for (int i = 0; i < jobs; i++)
        post(q, [&, i] {
            if (ran.load() != i) order_bad++;
            started = true;
            std::this_thread::sleep_for(std::chrono::milliseconds(job_ms));
            ran++;
        });
    std::thread js([&] {
        js_run_queued(lock, q, [&](const auto& job) { std::lock_guard<JsLock> lk(lock); job(); });
    });
    while (!started) std::this_thread::yield();

    uint32_t limit = js_gateway_wait_ms(false, rewrites);
    int got = 0, most_jobs = 0;
    double worst = 0;
    for (int t = 0; t < tries; t++) {
        int before = ran;
        auto t0 = Clock::now();
        uint32_t waited = 0;
        bool ok = true;
        if (plain_lock) lock.lock();
        else ok = lock.lock_for(limit, &waited);
        double ms = ms_since(t0);
        int passed = ran - before;
        if (ok) {
            got++;
            lock.unlock();
        }
        if (ms > worst) worst = ms;
        if (passed > most_jobs) most_jobs = passed;
        std::this_thread::sleep_for(std::chrono::milliseconds(gap_ms));
    }
    js.join();
    printf("%s: %d/%d took the lock while %d jobs of %d ms ran, longest wait %.1f ms (limit %u ms), at most %d job(s) went first\n",
           what, got, tries, jobs, job_ms, worst, plain_lock ? 0u : limit, most_jobs);
    CHECK(got == tries);
    CHECK(most_jobs <= 2);   // the job that was running, and one that began just before this thread counted as waiting
    CHECK(ran == jobs);
    CHECK(order_bad == 0);
}

int main() {
#ifdef _WIN32
    timeBeginPeriod(1);   // else every short wait lasts to the next tick, up to 16 ms, and hides what is measured
#endif
    // The gateway rewrite of a dropped / rewritten type during a burst (B1).
    CHECK(js_gateway_wait_ms(false, true) >= kGatewayRewriteBudgetMs);
    burst("rewrite during a burst", true, 60, 10, 20, 7);
    // A thread that waits without a bound (the outgoing presence, a menu being built) is let in
    // between jobs too, rather than after the burst.
    burst("unbounded wait during a burst", true, 60, 10, 20, 7, true);

    // A wait that runs out ends near its limit, measured (B2: Windows' sleep rounding made the
    // 5 ms wait one ~16 ms retry), and the time reported is the time waited.
    {
        JsLock lock;
        std::atomic<bool> held{false}, done{false};
        std::thread holder([&] { lock.lock(); held = true; while (!done) std::this_thread::sleep_for(std::chrono::milliseconds(1)); lock.unlock(); });
        while (!held) std::this_thread::yield();
        for (uint32_t limit : {kGatewayWatchWaitMs, kGatewayRewriteBudgetMs}) {
            double soonest = 1e9;
            for (int i = 0; i < 5; i++) {   // one late wake-up is the machine's doing, five are the lock's
                uint32_t waited = 0;
                auto t0 = Clock::now();
                bool ok = lock.lock_for(limit, &waited);
                double ms = ms_since(t0);
                printf("held elsewhere: a %u ms wait gave up after %.2f ms (reported %.2f ms)\n", limit, ms, waited / 1000.0);
                CHECK(!ok);
                CHECK(ms >= limit);
                CHECK(waited >= limit * 1000u && waited / 1000.0 <= ms + 0.5);
                soonest = ms < soonest ? ms : soonest;
            }
            CHECK(soonest < limit + kLateMs);
        }
        CHECK(lock.waiting() == 0);
        done = true;
        holder.join();
    }

    // READY waits for the lock longer than its 2 s run budget (JS busy that long), within its limit.
    {
        JsLock lock;
        std::atomic<bool> held{false};
        std::thread starting([&] {
            std::lock_guard<JsLock> lk(lock);
            held = true;
            std::this_thread::sleep_for(std::chrono::milliseconds(kGatewayReadyBudgetMs + 500));
        });
        while (!held) std::this_thread::yield();
        uint32_t waited = 0;
        bool ok = lock.lock_for(js_gateway_wait_ms(true, true), &waited);
        printf("READY: %s after %.0f ms\n", ok ? "took the lock" : "gave up", waited / 1000.0);
        CHECK(ok);
        if (ok) lock.unlock();
        starting.join();
    }

    // One long job (READY handed over in slices, core/flux_slices.h): about 500 ms of work in slices
    // of 4 ms, yield_held between two (M1). Rewrites arriving all the while each get the lock within
    // about one slice, and none gives up and passes on unrewritten.
    {
        JsLock lock;
        JsQueue q;
        const int slices = 125, slice_ms = 4;
        std::atomic<bool> running{false}, finished{false};
        std::atomic<int> yielded{0}, suspended_seen{0}, sliced{0};
        post(q, [&] {
            running = true;
            for (int i = 0; i < slices; i++) {
                work(slice_ms);
                sliced++;
                yielded += lock.yield_held();
            }
            finished = true;
        });
        std::thread js([&] { js_run_queued(lock, q, [&](const auto& job) { std::lock_guard<JsLock> lk(lock); job(); }); });
        while (!running) std::this_thread::yield();
        int tries = 0, got = 0, most_slices = 0;
        double worst = 0, total = 0;
        auto t_job = Clock::now();
        while (!finished) {
            uint32_t waited = 0;
            auto t0 = Clock::now();
            int before = sliced;
            bool ok = lock.lock_for(js_gateway_wait_ms(false, true), &waited);
            double ms = ms_since(t0);
            most_slices = std::max(most_slices, sliced - before);
            tries++;
            if (ok) {
                got++;
                suspended_seen += lock.suspended();
                std::this_thread::sleep_for(std::chrono::microseconds(300));   // the rewrite itself
                lock.unlock();
            }
            worst = ms > worst ? ms : worst;
            total += ms;
            std::this_thread::sleep_for(std::chrono::milliseconds(3));
        }
        double job_ms = ms_since(t_job);
        js.join();
        printf("M1: a %d ms job in %d ms slices ran %.0f ms; %d/%d rewrites took the lock, longest wait %.1f ms "
               "(average %.2f), at most %d slice(s) went first, the job let go %d times\n", slices * slice_ms, slice_ms, job_ms, got, tries, worst,
               total / tries, most_slices, yielded.load());
        CHECK(tries >= 10);                  // (how many fit in depends on the machine: about 100)
        CHECK(got == tries);                 // none passed on unrewritten
        CHECK(most_slices <= 2);             // the one running, and one begun just before this thread counted as waiting
        CHECK(suspended_seen == got);        // each found the job half done (no catch-up then: L3)
        CHECK(yielded > 0);
    }
    // yield_held lets go only when held once: a caller further up still counts on the lock.
    {
        JsLock lock;
        std::atomic<bool> got{false};
        lock.lock();
        lock.lock();   // nested
        std::thread waiter([&] { lock.lock(); got = true; lock.unlock(); });
        while (lock.waiting() == 0) std::this_thread::yield();
        bool nested = lock.yield_held(20);
        CHECK(!nested);
        CHECK(!got);
        lock.unlock();   // back to once
        bool once = lock.yield_held(1000);
        CHECK(once);
        CHECK(got);      // the waiter ran while it was let go
        lock.unlock();
        waiter.join();
        CHECK(!lock.yield_held());   // no waiter: nothing to do (and not held: refused too)
        printf("yield_held: refused while nested, let the waiter in once held once\n");
    }
    // __native.waitIO takes the completions it waits for, never a gateway event: those stay queued in
    // their order for the JS thread (a big one may be half handed over).
    {
        JsQueue q;
        std::vector<int> ran;
        js_post(q, [&] { ran.push_back(1); }, true);
        js_post(q, [&] { ran.push_back(2); });
        js_post(q, [&] { ran.push_back(3); }, true);
        js_post(q, [&] { ran.push_back(4); });
        bool has;
        std::deque<JsJob> io;
        {
            std::lock_guard<std::mutex> lk(q.mu);
            has = js_has_io(q);
            io = js_take_io(q);
        }
        for (auto& j : io) j.fn();
        CHECK(has);
        CHECK((ran == std::vector<int>{2, 4}));
        CHECK(queued(q) == 2);
        { std::lock_guard<std::mutex> lk(q.mu); CHECK(!js_has_io(q)); }
        JsLock lock;
        js_run_queued(lock, q, [&](const auto& job) { std::lock_guard<JsLock> lk(lock); job(); });
        CHECK((ran == std::vector<int>{2, 4, 1, 3}));
        printf("waitIO: took the 2 completions, left the 2 gateway events queued in order\n");
    }

    // A rewrite first feeds the stores the gateway events queued ahead of it (L3), in their order, and
    // never past a big one; the events' jobs still run later on the JS thread, in order.
    {
        JsLock lock;
        JsQueue q;
        std::vector<std::string> log;   // under the JS lock
        std::atomic<bool> busy{false}, release{false};
        post(q, [&] { busy = true; while (!release) std::this_thread::sleep_for(std::chrono::milliseconds(1)); });
        auto event = [&](const char* name, bool small) {
            std::string n = name;
            js_post(q, [&, n] { log.push_back("job " + n); }, true,
                    small ? std::function<void()>([&, n] { log.push_back("feed " + n); }) : std::function<void()>());
        };
        event("A", true);
        event("B", true);
        js_post(q, [&] { log.push_back("job click"); });   // not a gateway event: not fed, not in the way
        event("C", true);
        event("READY", false);                             // big: handed over in slices, never fed early
        event("D", true);
        std::thread js([&] {
            js_run_queued(lock, q, [&](const auto& job) { std::lock_guard<JsLock> lk(lock); job(); });
            js_run_queued(lock, q, [&](const auto& job) { std::lock_guard<JsLock> lk(lock); job(); });
        });
        while (!busy) std::this_thread::yield();
        std::thread gateway([&] {
            if (!lock.lock_for(JsLock::kNoLimit)) return;
            unsigned fed = js_feed_ahead(lock, q, [](const std::function<void()>& f) { f(); });
            log.push_back("rewrite (" + std::to_string(fed) + " fed)");
            lock.unlock();
        });
        while (lock.waiting() == 0) std::this_thread::yield();
        release = true;
        gateway.join();
        js.join();
        std::string got;
        for (auto& l : log) got += l + "; ";
        printf("L3: %s\n", got.c_str());
        CHECK((log == std::vector<std::string>{"feed A", "feed B", "feed C", "rewrite (3 fed)", "job A", "job B", "job click",
                                               "job C", "job READY", "job D"}));
    }
    // Bounded: feeding stops at its time budget; what is left is fed by the next rewrite (or simply
    // runs with its job). And none while the JS thread is half way through a big event.
    {
        JsLock lock;
        JsQueue q;
        int fed_calls = 0;
        for (int i = 0; i < 10; i++)
            js_post(q, [] {}, true, [&] { fed_calls++; work(1); });
        lock.lock();
        auto t0 = Clock::now();
        unsigned first = js_feed_ahead(lock, q, [](const std::function<void()>& f) { f(); }, 3);
        double ms = ms_since(t0);
        unsigned second = js_feed_ahead(lock, q, [](const std::function<void()>& f) { f(); }, 60000);
        lock.unlock();
        printf("L3: a 3 ms budget fed %u event(s) in %.1f ms, the next rewrite the other %u\n", first, ms, second);
        CHECK(first >= 1 && first <= 3);   // each takes 1 ms or more, so no fourth begins within the 3 ms
        CHECK(first + second == 10 && fed_calls == 10);

        JsQueue q2;
        int fed2 = 0;
        js_post(q2, [] {}, true, [&] { fed2++; });
        unsigned during = 99;
        std::atomic<bool> in_job{false};
        std::thread job([&] {
            std::lock_guard<JsLock> lk(lock);
            in_job = true;
            while (lock.waiting() == 0) std::this_thread::yield();
            lock.yield_held();   // between two slices of a big event
        });
        while (!in_job) std::this_thread::yield();
        lock.lock();
        during = js_feed_ahead(lock, q2, [](const std::function<void()>& f) { f(); });
        lock.unlock();
        job.join();
        CHECK(during == 0 && fed2 == 0);
    }

    // The startup sync takes the lock per plugin (L2): a click or a rewrite that waits for the lock gets
    // in between two plugins, not after all of them, while READY still sees every plugin started.
    {
        JsLock lock;
        JsStartup startup;
        const int plugins = 12, start_ms = 15;
        std::atomic<int> started{0};
        std::atomic<bool> syncing{false};
        auto sync = [&] {
            startup.begin();
            syncing = true;
            for (int i = 0; i < plugins; i++) {   // as core/js.cpp sync_plugins
                lock.yield();
                std::lock_guard<JsLock> lk(lock);
                std::this_thread::sleep_for(std::chrono::milliseconds(start_ms));
                started++;
            }
            startup.end();
        };
        std::thread starter(sync);
        while (!syncing) std::this_thread::yield();
        int ready_saw = -1;
        double click_worst = 0;
        int click_passed = 0;
        std::vector<int> click_saw;
        std::thread ready([&] {
            bool ok = js_lock_after_startup(startup, lock, kReadyStartupWaitMs, [&](uint32_t w) { return lock.lock_for(w); },
                                            [](const std::vector<std::string>&) {});
            ready_saw = started.load();
            if (ok) lock.unlock();
        });
        for (int i = 0; i < 6; i++) {   // a click (an unbounded wait, as a JsScope) every 20 ms
            int before = started;
            auto t0 = Clock::now();
            lock.lock();
            double ms = ms_since(t0);
            click_saw.push_back(started);
            click_passed = std::max(click_passed, click_saw.back() - before);
            lock.unlock();
            if (ms > click_worst) click_worst = ms;
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        starter.join();
        ready.join();
        int mid = 0;
        for (int n : click_saw) mid += n > 0 && n < plugins;
        printf("L2: READY took the lock with %d of %d plugins started; %d of %zu clicks got in during the sync, "
               "longest wait %.1f ms, at most %d plugin(s) went first\n", ready_saw, plugins, mid, click_saw.size(), click_worst, click_passed);
        CHECK(ready_saw == plugins);
        CHECK(mid >= 1);
        CHECK(click_passed <= 2);
    }
    // A sync that begins while READY waits for the lock (it had passed the startup wait): READY, once
    // it has the lock, lets it go to the sync and takes it again after the last plugin.
    {
        JsLock lock;
        JsStartup startup;
        std::atomic<int> started{0};
        std::atomic<bool> holding{false}, release{false};
        std::thread holder([&] {   // a job of the JS thread
            std::lock_guard<JsLock> lk(lock);
            holding = true;
            while (!release) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        });
        while (!holding) std::this_thread::yield();
        std::atomic<int> ready_saw{-1}, takes{0};
        std::thread ready([&] {
            bool ok = js_lock_after_startup(startup, lock, kReadyStartupWaitMs, [&](uint32_t w) { takes++; return lock.lock_for(w); },
                                            [](const std::vector<std::string>&) {});
            ready_saw = started.load();
            if (ok) lock.unlock();
        });
        while (lock.waiting() == 0) std::this_thread::yield();   // READY waits for the lock
        startup.begin();
        std::thread starter([&] {
            for (int i = 0; i < 4; i++) {
                lock.yield();
                std::lock_guard<JsLock> lk(lock);
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
                started++;
            }
            startup.end();
        });
        release = true;
        holder.join();
        starter.join();
        ready.join();
        printf("L2: a sync that began while READY waited: READY saw %d of 4 plugins started (took the lock %d times)\n",
               ready_saw.load(), takes.load());
        CHECK(ready_saw == 4);
    }

    // READY at any moment of the startup (core/js.cpp): the plugins are loaded (hold, before any
    // gateway hook is in), Cinder's hooks go in, then each plugin that is on starts in turn under the
    // lock (sync_plugins). READY must see every plugin started, wherever it comes, and never wait past
    // its limit: a plugin that hangs costs one wait, not Discord's connection.
    {
        struct Startup {
            JsLock lock;
            JsStartup startup;
            std::vector<std::string> names{"A", "B", "C", "D", "E"};
            std::atomic<int> started{0}, in_start{-1};
            std::atomic<bool> loaded{false}, release{false};
            int installs_ms = 20, start_ms = 8, hang = -1;   // hang: that plugin's start never ends (until release)
            void run() {
                startup.hold(names);
                loaded = true;
                std::this_thread::sleep_for(std::chrono::milliseconds(installs_ms));   // Cinder's hooks go in
                startup.begin();
                for (int i = 0; i < (int)names.size(); i++) {
                    lock.yield();
                    std::lock_guard<JsLock> lk(lock);
                    in_start = i;
                    if (i == hang) while (!release) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                    else std::this_thread::sleep_for(std::chrono::milliseconds(start_ms));
                    started++;
                    startup.started(names[i]);
                    in_start = -1;
                }
                startup.end();
            }
        };
        struct Ready { bool ok = false; int saw = -1; double ms = 0; std::vector<std::string> missed; bool late = false; };
        auto ready = [](Startup& s, uint32_t limit_ms, uint32_t late_ms = kReadyLateLockMs) {
            Ready r;
            auto t0 = Clock::now();
            r.ok = js_lock_after_startup(s.startup, s.lock, limit_ms, [&](uint32_t w) { return s.lock.lock_for(w); },
                                         [&](const std::vector<std::string>& m) { r.late = true; r.missed = m; }, late_ms);
            r.saw = s.started.load();
            r.ms = ms_since(t0);
            if (r.ok) s.lock.unlock();
            return r;
        };
        const int all = 5;
        // between loading and starting (Cinder's hooks still going in)
        {
            Startup s;
            s.installs_ms = 40;
            std::thread t([&] { s.run(); });
            while (!s.loaded) std::this_thread::yield();
            Ready r = ready(s, kReadyStartupWaitMs);
            t.join();
            printf("R: READY between loading and starting: saw %d of %d plugins started (waited %.0f ms)\n", r.saw, all, r.ms);
            CHECK(r.ok && r.saw == all && !r.late);
        }
        // in the middle of a plugin's start
        {
            Startup s;
            s.start_ms = 25;
            std::thread t([&] { s.run(); });
            while (s.in_start != 2) std::this_thread::yield();
            Ready r = ready(s, kReadyStartupWaitMs);
            t.join();
            printf("R: READY during plugin 3's start: saw %d of %d\n", r.saw, all);
            CHECK(r.ok && r.saw == all && !r.late);
        }
        // twice (a reconnect): the second, after the startup, at once
        {
            Startup s;
            std::thread t([&] { s.run(); });
            while (!s.loaded) std::this_thread::yield();
            Ready first = ready(s, kReadyStartupWaitMs);
            t.join();
            Ready second = ready(s, kReadyStartupWaitMs);
            printf("R: READY twice: saw %d, then %d of %d (the second waited %.1f ms)\n", first.saw, second.saw, all, second.ms);
            CHECK(first.ok && first.saw == all && second.ok && second.saw == all && second.ms < 20.0);
        }
        // The open server's INITIAL_GUILD comes ahead of READY on the same task: both see every plugin,
        // and READY, coming second, doesn't wait anymore.
        CHECK(js_carries_session("READY") && js_carries_session("INITIAL_GUILD"));
        CHECK(!js_carries_session("GUILD_CREATE") && !js_carries_session("MESSAGE_CREATE") && !js_carries_session(""));
        {
            Startup s;
            s.installs_ms = 40;
            std::thread t([&] { s.run(); });
            while (!s.loaded) std::this_thread::yield();
            Ready guild = ready(s, kReadyStartupWaitMs), after = ready(s, kReadyStartupWaitMs);
            t.join();
            printf("R: INITIAL_GUILD, then READY: saw %d, then %d of %d (READY waited %.1f ms)\n", guild.saw, after.saw, all, after.ms);
            CHECK(guild.ok && guild.saw == all && after.ok && after.saw == all && after.ms < 20.0);
        }
        // A plugin hangs: INITIAL_GUILD gives up on the startup, and READY behind it doesn't wait for it again.
        {
            Startup s;
            s.hang = 2;
            std::thread t([&] { s.run(); });
            while (s.in_start != 2) std::this_thread::yield();
            Ready guild = ready(s, 200, 50), after = ready(s, 5000, 50);
            s.release = true;
            t.join();
            printf("R: a hanging plugin: INITIAL_GUILD waited %.0f ms, READY %.0f ms\n", guild.ms, after.ms);
            CHECK(guild.late && after.late && guild.ms < 1000.0 && after.ms < 1000.0);
        }
        // before loading (no startup held: nothing to wait for; why the hold comes before the hooks)
        {
            Startup s;
            Ready r = ready(s, kReadyStartupWaitMs);
            printf("R: READY before loading: went on at once (%.1f ms), with %d started\n", r.ms, r.saw);
            CHECK(r.ok && r.saw == 0 && r.ms < 20.0 && !r.late);
        }
        // a plugin whose start never ends (holding the lock): READY waits its limit, is told which
        // plugins it goes on without, and passes unchanged (the lock never came); a reconnect READY
        // meanwhile doesn't wait for the startup again
        {
            Startup s;
            s.hang = 2;
            std::thread t([&] { s.run(); });
            while (s.in_start != 2) std::this_thread::yield();
            const uint32_t limit = 150, late = 60;
            Ready r = ready(s, limit, late);
            Ready again = ready(s, limit, late);
            s.release = true;
            t.join();
            std::string m;
            for (auto& n : r.missed) m += n;
            printf("R: a plugin that hangs: READY went on after %.0f ms (limit %u + %u), without %s, %s; a reconnect "
                   "READY after %.0f ms\n", r.ms, limit, late, m.c_str(), r.ok ? "rewritten" : "unchanged", again.ms);
            CHECK(r.late && !r.ok && m == "CDE");
            CHECK(r.ms >= limit && r.ms < limit + late + 40.0);
            CHECK(again.late && !again.ok && again.ms < late + 40.0);
        }
        // the limit comes during a slow plugin's start: READY takes the lock after it, and names only
        // the plugins that still haven't started then (not the one it waited for)
        {
            Startup s;
            s.start_ms = 40;
            std::thread t([&] { s.run(); });
            while (!s.loaded) std::this_thread::yield();
            Ready r = ready(s, 50, 200);
            t.join();
            std::string m;
            for (auto& n : r.missed) m += n;
            printf("R: the limit during a slow start: READY saw %d of %d started, went on without %s\n", r.saw, all, m.c_str());
            CHECK(r.late && r.ok && r.saw >= 1 && r.missed.size() == (size_t)(all - r.saw));
            CHECK(m.find(s.names[r.saw - 1]) == std::string::npos);
        }
        // the startup never comes (the plugins' start never called): READY goes on after its limit,
        // with the lock, without all of them
        {
            Startup s;
            s.startup.hold(s.names);
            Ready r = ready(s, 100, 60);
            printf("R: the plugins never start: READY went on after %.0f ms without %zu plugin(s), %s\n", r.ms,
                   r.missed.size(), r.ok ? "with the lock" : "without the lock");
            CHECK(r.late && r.ok && r.missed.size() == 5 && r.ms >= 100 && r.ms < 150.0);
        }
        // READY's limit stays well under the gateway's heartbeat interval (about 41 s), all waits included
        CHECK(kReadyStartupWaitMs + kReadyLateLockMs + kGatewayReadyBudgetMs < 20000);
    }

    // JS off (cinder.js failed): the queue is closed. What was queued is dropped and freed, and
    // later jobs are refused, so nothing piles up with no thread to run it.
    {
        JsQueue q;
        auto held = std::make_shared<int>(1);
        CHECK(js_post(q, [held] {}));
        js_queue_close(q);
        int refused = 0;
        for (int i = 0; i < 1000; i++) refused += !js_post(q, [held] {});
        size_t left;
        { std::lock_guard<std::mutex> lk(q.mu); left = q.jobs.size(); }
        printf("JS off: %zu job(s) left queued, %d of 1000 later posts refused, %ld reference(s) to their data\n", left,
               refused, (long)held.use_count());
        CHECK(left == 0);
        CHECK(refused == 1000);
        CHECK(held.use_count() == 1);
    }

    // A pass runs the jobs that were queued when it began (L1). Jobs that queue more jobs, and jobs
    // another thread queues meanwhile, wait for the next pass: the JS thread's timers and plugin
    // sync run between passes, so a steady stream of jobs never holds them off.
    {
        JsLock lock;
        JsQueue q;
        std::vector<int> order;
        std::atomic<bool> go{false};
        for (int i = 0; i < 5; i++)
            post(q, [&, i] {
                go = true;
                order.push_back(i);
                post(q, [&, i] { order.push_back(100 + i); });   // a job that queues another
            });
        std::atomic<bool> stop{false};
        std::atomic<int> outside{0};
        std::thread poster([&] {   // a busy channel: jobs keep arriving while the pass runs
            while (!go) std::this_thread::yield();
            while (!stop) { post(q, [&] { outside++; }); std::this_thread::sleep_for(std::chrono::microseconds(200)); }
        });
        auto in_scope = [&](const auto& job) {
            std::lock_guard<JsLock> lk(lock);
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
            job();
        };
        unsigned first = js_run_queued(lock, q, in_scope);
        std::vector<int> after_first = order;
        stop = true;
        poster.join();
        size_t left = queued(q);
        printf("L1: the first pass ran %u job(s) (%zu ran: %s), %zu left for the next\n", first, after_first.size(),
               after_first == std::vector<int>{0, 1, 2, 3, 4} ? "the 5 queued before it, in order" : "others too", left);
        CHECK(first == 5);
        CHECK((after_first == std::vector<int>{0, 1, 2, 3, 4}));
        CHECK(left >= 5);   // the five follow-ups, and what the poster queued
        unsigned second = js_run_queued(lock, q, in_scope);
        CHECK(second == left);
        CHECK((std::vector<int>(order.begin() + 5, order.begin() + 10) == std::vector<int>{100, 101, 102, 103, 104}));
        CHECK(queued(q) == 0);
    }

    // A fault inside JS (core/seh.h jumps out, no destructor runs): the thread still holds the lock, here
    // three deep as in a gateway rewrite. abandon() lets it go for everybody, and marks JS as dead first.
    {
        JsLock lock;
        CHECK(!lock.abandon() && !lock.dead());   // a fault with no JS below it changes nothing
        lock.lock();
        std::thread([&] { CHECK(!lock.abandon()); }).join();   // nor does another thread's
        CHECK(!lock.dead());
        lock.lock();
        lock.lock();
        std::atomic<int> in{0}, saw_dead{0};
        std::vector<std::thread> waiters;
        for (int i = 0; i < 3; i++)
            waiters.emplace_back([&, i] {
                bool ok = lock.lock_for(i ? JsLock::kNoLimit : 60000);   // a click, a menu, a rewrite
                in += ok;
                saw_dead += lock.dead();
                if (ok) lock.unlock();
            });
        while (lock.waiting() < 3) std::this_thread::yield();
        CHECK(in == 0);
        CHECK(lock.abandon());
        for (auto& t : waiters) t.join();
        printf("fault: %d of 3 waiting threads got the lock, %d found JS dead\n", in.load(), saw_dead.load());
        CHECK(in == 3 && saw_dead == 3);
        CHECK(!lock.abandon());   // let go completely: this thread no longer holds it
        CHECK(lock.try_lock());
        lock.unlock();
    }
    // The same while the JS thread is between two slices of a big event: it gets the lock back and
    // finds JS dead before its next slice.
    {
        JsLock lock;
        std::atomic<bool> in_job{false}, dead_after{false};
        std::thread job([&] {
            std::lock_guard<JsLock> lk(lock);
            in_job = true;
            while (lock.waiting() == 0) std::this_thread::yield();
            lock.yield_held(60000);
            dead_after = lock.dead();
        });
        while (!in_job) std::this_thread::yield();
        lock.lock();
        CHECK(lock.abandon());
        job.join();
        CHECK(dead_after);
        CHECK(lock.try_lock());
        lock.unlock();
    }

    // And while it gives the lock away before a job of its own (a plugin loaded again): it asked before,
    // JS was fine, and the thread it lets in faults. The job must not run, nor any queued one.
    {
        JsLock lock;
        JsQueue q;
        int entered = 0, jobs = 0;
        auto scope = [&] { return std::unique_lock<JsLock>(lock); };
        auto in_scope = [&](const auto& job) { auto held = scope(); job(); };
        CHECK(js_enter(lock, scope, [&] { entered++; }));
        post(q, [&] { jobs++; });
        CHECK(js_run_queued(lock, q, in_scope) == 1);
        CHECK(entered == 1 && jobs == 1);
        for (bool queued_job : {false, true}) {
            JsLock l;
            auto its_scope = [&] { return std::unique_lock<JsLock>(l); };
            post(q, [&] { jobs++; });
            std::atomic<bool> dead_before{true}, asked{false};
            l.lock();   // a rewrite of Phoenix's holds it
            std::thread js([&] {
                dead_before = l.dead();
                asked = true;
                if (queued_job) js_run_queued(l, q, [&](const auto& job) { auto held = its_scope(); job(); });
                else js_enter(l, its_scope, [&] { entered++; });
            });
            while (!asked || l.waiting() == 0) std::this_thread::yield();
            CHECK(l.abandon());
            js.join();
            CHECK(!dead_before);
        }
        printf("fault before a job: %d of 2 entered JS after it\n", entered - 1 + jobs - 1);
        CHECK(entered == 1);
        CHECK(jobs == 1);
        CHECK(queued(q) == 2);   // (left for js_queue_close)
        CHECK(lock.try_lock());
        lock.unlock();
    }

    // The UI thread's wait where it can do without the plugins: once, and not again for a while.
    {
        JsLock lock;
        UiWait ui;
        std::atomic<bool> held{false}, done{false};
        std::thread js([&] {
            lock.lock();
            held = true;
            while (!done) std::this_thread::yield();
            lock.unlock();
        });
        while (!held) std::this_thread::yield();
        auto t0 = Clock::now();
        CHECK(!ui.lock(lock, 5000));
        CHECK(ms_since(t0) >= UiWait::kLimitMs - 1);
        t0 = Clock::now();
        for (int i = 0; i < 10; i++) CHECK(!ui.lock(lock, 5001 + UiWait::kPauseMs / 2));
        CHECK(ms_since(t0) < UiWait::kLimitMs);
        t0 = Clock::now();
        CHECK(!ui.lock(lock, 5001 + UiWait::kPauseMs));
        CHECK(ms_since(t0) >= UiWait::kLimitMs - 1);
        CHECK(lock.missed() == 12);
        done = true;
        js.join();
        CHECK(ui.lock(lock, 6100));   // free: at once, and the next wait is a whole one
        lock.unlock();
    }

    // A job is cut off early only when it has run for long and somebody waits, or waited since it began.
    {
        JsLock lock;
        JsSoon soon;
        CHECK(!soon.due(1u << 30, lock));   // no job
        lock.lock();
        soon.begin(100, lock);
        const uint64_t late = 101 + JsSoon::kAfterMs;
        CHECK(!soon.due(late, lock));   // nobody
        std::thread([&] { CHECK(!lock.lock_for(1)); }).join();   // (gave up)
        CHECK(!soon.due(late - 1, lock));
        CHECK(soon.due(late, lock));
        soon.later(50);
        CHECK(!soon.due(late + 49, lock));
        CHECK(soon.due(late + 50, lock));
        soon.off();
        CHECK(!soon.due(late + 50, lock));
        soon.begin(100, lock);   // the next job: that one was before it
        CHECK(!soon.due(late, lock));
        std::thread waiter([&] { lock.lock(); lock.unlock(); });
        while (lock.waiting() == 0) std::this_thread::yield();
        CHECK(soon.due(late, lock));
        lock.unlock();
        waiter.join();
    }

    // without: the lock is free while fn runs, and the job is half done for whoever takes it; held more
    // deeply it stays taken.
    {
        JsLock lock;
        bool got = false, half = false;
        auto other = [&] { std::thread([&] { if ((got = lock.try_lock())) { half = lock.suspended(); lock.unlock(); } }).join(); };
        lock.lock();
        lock.without(other);
        CHECK(got && half && !lock.suspended());
        other();
        CHECK(!got);
        lock.lock();
        lock.without(other);
        CHECK(!got);
        lock.unlock();
        lock.unlock();
    }

    // PaintGate: closed until every answer has been looked at, then drawn again once if it was asked meanwhile.
    {
        PaintGate gate;
        int redraws = 0;
        auto redraw = [&] { redraws++; };
        CHECK(gate.open(redraw));
        gate.expect();
        gate.seen(redraw);
        CHECK(redraws == 0);
        gate.expect();
        gate.expect();
        CHECK(!gate.open(redraw) && !gate.open(redraw));
        gate.seen(redraw);
        CHECK(!gate.open(redraw) && redraws == 0);
        gate.seen(redraw);
        CHECK(redraws == 1 && gate.open(redraw));
        // Whoever was turned away is drawn again, whichever thread is first.
        std::atomic<int> drawn{0};
        bool lost = false;
        for (int i = 0; i < 20000; i++) {
            drawn = 0;
            gate.expect();
            std::thread js;
            if (i < 200) js = std::thread([&] { gate.seen([&] { drawn++; }); });
            const bool away = !gate.open([&] { drawn++; });
            if (i < 200) js.join(); else gate.seen([&] { drawn++; });
            lost = lost || drawn != (away ? 1 : 0);
        }
        CHECK(!lost);
    }

    // The lock stays recursive: a thread that holds it gets it again at once.
    {
        JsLock lock;
        lock.lock();
        uint32_t waited = 1;
        CHECK(lock.lock_for(5, &waited) && waited == 0);
        lock.unlock();
        lock.unlock();
    }

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
