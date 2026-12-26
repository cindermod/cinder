// The log's lines on their way to the file. Whoever logs only puts its line in memory: on Discord's gateway thread
// every event would wait for a write to a busy disk (#391). One thread of ours writes them, usually at once.
//
// - Bounded: while the disk is stuck, the oldest waiting lines go, as the last ones before a crash say the most. The log
//   then says how many are missing, and where.
// - flush() is for the end of the process, a crash included: the thread gets a moment to finish, and what it has not
//   written then, the caller writes. A signal handler may call it: it allocates nothing and never waits for a lock.
// - Without a thread (not yet, none could be started, or the process is ending) every line is written by whoever logs it.
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <system_error>
#include <thread>
#include <utility>
#include "core/thread_name.h"
#ifdef _WIN32
#include <windows.h>
#else
#include <time.h>
#endif

template <size_t kSize = (256 << 10)>
class LogQueue {
public:
    using Write = void (*)(const char* text, size_t n);   // to the file; may take as long as it wants

    // Held while a line is made and added, never while one is written.
    std::mutex mu;

    // Lines go to the file from here on. Until start(), whoever logs one writes it.
    void open(Write write) { write_ = write; }

    // The thread. It never ends and is never joined, so this object must never be freed.
    void start() {
        try {
            std::thread([this] { run(); }).detach();
            threaded_ = true;
        } catch (const std::system_error&) {}
    }

    // Under mu. head: the time, with which every line begins. At most kSize / 2 altogether.
    void add(const char* head, size_t hn, const char* line, size_t ln) {
        const size_t want = hn + ln + 1;
        if (!write_ || want > kSize / 2) return;
        if (n_ + want > kSize) drop(want);
        memcpy(next_ + n_, head, hn);
        memcpy(next_ + n_ + hn, line, ln);
        n_ += want;
        next_[n_ - 1] = '\n';
        added_.fetch_add(1);
        if (threaded_) cv_.notify_one();
        else write_out();
    }

    // Everything logged before it is in the file after it. wait_ms: how long the thread gets for that.
    // When the thread is stuck in a write, what it is writing is written again: better twice than not at all.
    void flush(unsigned wait_ms = 300) {
        const uint64_t want = added_.load();
        if (soon(wait_ms, [&] { return done_.load() >= want; }) || !write_) return;
        // The lock may never be free again: its holder can be the thread that crashed, or one that is gone.
        const bool locked = soon(20, [&] { return mu.try_lock(); });
        if (const size_t n = writing_.load()) write_(now_, n);
        write_out();
        if (locked) mu.unlock();
    }

    // The process ends, and its threads with it: from here on, whoever logs writes.
    void finish(unsigned wait_ms = 300) {
        flush(wait_ms);
        threaded_ = false;
    }

private:
    template <class F>
    static bool soon(unsigned ms, F done) {
        const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
        while (!done()) {
            if (std::chrono::steady_clock::now() >= end) return false;
#ifdef _WIN32
            Sleep(1);
#else
            timespec t{0, 1000000};
            nanosleep(&t, nullptr);
#endif
        }
        return true;
    }

    // Makes room for `want` more bytes. A part of the buffer at once: what stays is moved up each time.
    void drop(size_t want) {
        size_t cut = n_ + want - kSize;
        if (cut < kSize / 16) cut = kSize / 16;
        if (cut > n_) cut = n_;
        const char* end = cut ? (const char*)memchr(next_ + cut - 1, '\n', n_ - cut + 1) : nullptr;
        cut = end ? (size_t)(end - next_) + 1 : n_;
        if (!lost_) memcpy(lost_at_, next_, sizeof lost_at_);
        for (size_t i = 0; i < cut; i++) lost_ += next_[i] == '\n';
        memmove(next_, next_ + cut, n_ - cut);
        n_ -= cut;
    }

    // "12:00:00.000 log: 312 lines are missing here, the disk was too slow for them". Without printf: a crash may call it.
    static void missing(Write write, const char* at, size_t lost) {
        char s[96], digits[24];
        size_t n = 0, d = 0;
        auto put = [&](const char* t, size_t k) { memcpy(s + n, t, k); n += k; };
        do digits[d++] = (char)('0' + lost % 10); while (lost /= 10);
        put(at, kTime);
        put("log: ", 5);
        while (d) s[n++] = digits[--d];
        static const char kRest[] = " line(s) are missing here, the disk was too slow for them\n";
        put(kRest, sizeof kRest - 1);
        write(s, n);
    }

    // What waits, by the caller itself (under mu, or when nobody else can be running).
    void write_out() {
        if (lost_) missing(write_, lost_at_, lost_);
        lost_ = 0;
        if (n_) write_(next_, n_);
        n_ = 0;
        done_ = added_.load();
    }

    void run() {
        cinder_thread_name("cinder-log");
        for (;;) {
            size_t lost;
            char at[kTime];
            uint64_t upto;
            {
                std::unique_lock<std::mutex> lk(mu);
                writing_ = 0;
                cv_.wait(lk, [&] { return n_ > 0; });
                std::swap(next_, now_);
                writing_ = n_;
                n_ = 0;
                lost = lost_;
                lost_ = 0;
                memcpy(at, lost_at_, sizeof at);
                upto = added_.load();
            }
            if (lost) missing(write_, at, lost);
            write_(now_, writing_.load());
            // (flush may have written later ones itself)
            if (done_.load() < upto) done_ = upto;
        }
    }

    static constexpr size_t kTime = 13;   // "12:00:00.000 "
    char a_[kSize], b_[kSize];
    char* next_ = a_;   // the waiting lines, n_ bytes
    char* now_ = b_;    // those the thread is writing, writing_ bytes
    size_t n_ = 0;
    std::atomic<size_t> writing_{0};
    size_t lost_ = 0;            // dropped before those that wait
    char lost_at_[kTime] = {};   // the time of the first of them
    std::atomic<uint64_t> added_{0}, done_{0};
    std::atomic<bool> threaded_{false};
    std::condition_variable cv_;
    Write write_ = nullptr;
};
