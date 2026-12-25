// core/log_queue.h (#391): whoever logs never waits for the disk, nothing goes missing unsaid when it is stuck, and the
// last lines are in the file when the process ends or crashes.
#include "core/log_queue.h"
#include <cstdlib>
#include <string>
#include <utility>
#include <vector>
#ifndef _WIN32
#include <fcntl.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

static int bad = 0, total = 0;
static void ok(bool pass, const char* what) {
    total++;
    printf("%s  %s\n", pass ? "ok  " : "FAIL", what);
    if (!pass) bad++;
}

// The disk: what is written, and whether a write of the queue's thread is stuck. The caller of flush() is never held up.
static std::mutex d_mu;
static std::condition_variable d_cv;
static std::string d_text;
static bool d_stuck = false;
static std::atomic<bool> d_waiting{false};
static std::thread::id d_main;
static void disk(const char* s, size_t n) {
    std::unique_lock<std::mutex> lk(d_mu);
    if (std::this_thread::get_id() != d_main) {
        d_waiting = d_stuck;
        d_cv.wait(lk, [] { return !d_stuck; });
        d_waiting = false;
    }
    d_text.append(s, n);
}
static void stuck(bool on) {
    { std::lock_guard<std::mutex> lk(d_mu); d_stuck = on; }
    d_cv.notify_all();
}
static std::string taken() {
    std::lock_guard<std::mutex> lk(d_mu);
    return std::exchange(d_text, {});
}

constexpr size_t kSize = 64 << 10;
using Q = LogQueue<kSize>;
static void log(Q& q, const std::string& line) {
    std::lock_guard<std::mutex> lk(q.mu);
    q.add("12:00:00.000 ", 13, line.data(), line.size());
}
static Q& fresh() {
    Q& q = *new Q;   // (its thread never ends)
    q.open(disk);
    q.start();
    return q;
}
static std::vector<std::string> lines(const std::string& s) {
    std::vector<std::string> v;
    for (size_t a = 0, b; (b = s.find('\n', a)) != std::string::npos; a = b + 1) v.push_back(s.substr(a, b - a));
    return v;
}
static size_t missing(const std::vector<std::string>& v) {
    size_t n = 0;
    for (const std::string& l : v)
        if (l.find("line(s) are missing here") != std::string::npos) n += (size_t)strtoul(l.c_str() + strlen("12:00:00.000 log: "), nullptr, 10);
    return n;
}
static void wait_stuck() { while (!d_waiting) std::this_thread::sleep_for(std::chrono::milliseconds(1)); }

int main() {
    d_main = std::this_thread::get_id();
    {
        Q& q = fresh();
        for (int i = 0; i < 500; i++) log(q, "line " + std::to_string(i));
        q.flush(5000);
        auto v = lines(taken());
        bool order = v.size() == 500;
        for (size_t i = 0; i < v.size() && order; i++) order = v[i] == "12:00:00.000 line " + std::to_string(i);
        ok(order, "500 lines, all there and in order");
    }
    {
        Q& q = *new Q;
        q.open(disk);
        log(q, "one");
        ok(taken() == "12:00:00.000 one\n", "before its thread there is, whoever logs a line writes it");
        q.start();
        log(q, "two");
        q.flush(5000);
        ok(taken() == "12:00:00.000 two\n", "... and once it is there, each line is written once");
    }
    {
        Q& q = fresh();
        stuck(true);
        log(q, "first");
        wait_stuck();   // the thread hangs in its write
        const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < 20000; i++) log(q, "line " + std::to_string(i));
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        printf("      20,000 lines while the disk is stuck: %lld ms\n", (long long)ms);
        ok(taken().empty() && ms < 5000, "logging doesn't wait for a stuck disk");
        stuck(false);
        q.flush(5000);
        auto v = lines(taken());
        const size_t lost = missing(v);
        ok(lost > 0 && v.size() - 1 + lost == 20001, "it says how many lines are missing, and the rest is there");
        ok(v.front() == "12:00:00.000 first" && v.back() == "12:00:00.000 line 19999", "the oldest waiting lines go, the last ones stay");
        bool whole = true;
        for (const std::string& l : v) whole = whole && l.compare(0, 13, "12:00:00.000 ") == 0;
        ok(whole, "only whole lines");
        log(q, "later");
        q.flush(5000);
        ok(lines(taken()) == std::vector<std::string>{"12:00:00.000 later"}, "and it goes on, without saying it again");
    }
    {
        Q& q = fresh();
        std::vector<std::thread> t;
        for (int k = 0; k < 4; k++) t.emplace_back([&q, k] { for (int i = 0; i < 5000; i++) log(q, std::to_string(k) + " " + std::to_string(i)); });
        for (std::thread& x : t) x.join();
        q.flush(5000);
        auto v = lines(taken());
        size_t notes = 0;
        int last[4] = {-1, -1, -1, -1};
        bool order = true;
        for (const std::string& l : v) {
            if (l.find("missing here") != std::string::npos) { notes++; continue; }
            const int k = l[13] - '0', i = atoi(l.c_str() + 15);
            order = order && i > last[k];
            last[k] = i;
        }
        ok(order && v.size() - notes + missing(v) == 20000, "four threads: each one's lines in order, every one there or counted");
    }
    {
        Q& q = fresh();
        stuck(true);
        log(q, "being written");
        wait_stuck();
        log(q, "the last one");
        q.flush(50);   // from the thread that crashes
        ok(taken() == "12:00:00.000 being written\n12:00:00.000 the last one\n", "a crash while the disk is stuck: the caller writes what is left");
        stuck(false);
        log(q, "after");
        q.flush(5000);
        auto v = lines(taken());
        ok(!v.empty() && v.back() == "12:00:00.000 after", "it was no crash after all: the log goes on");
    }
    {
        Q& q = fresh();
        log(q, "before");
        q.flush(5000);
        taken();
        std::atomic<int> step{0};
        std::thread holder([&] {   // it stopped while it made a line
            std::lock_guard<std::mutex> lk(q.mu);
            q.add("12:00:00.000 ", 13, "half", 4);
            step = 1;
            while (step != 2) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        });
        while (step != 1) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        q.flush(50);
        ok(taken() == "12:00:00.000 half\n", "a crash while a thread that never goes on holds the lock");
        step = 2;
        holder.join();
    }
    {
        Q& q = fresh();
        q.finish(5000);
        log(q, "at the very end");
        ok(taken() == "12:00:00.000 at the very end\n", "after the end every line is written at once");
        log(q, std::string(kSize, 'x'));
        ok(taken().empty(), "a line that can't fit is left out");
    }
#ifndef _WIN32
    {   // A real crash, with a real file: the child logs and faults at once.
        char path[] = "/tmp/cinder-log-queue-XXXXXX";
        static int fd = mkstemp(path);
        static Q* q;
        for (int round = 0; round < 20; round++) {
            pid_t p = fork();
            if (p == 0) {
                q = new Q;
                q->open([](const char* s, size_t n) { if (write(fd, s, n) < 0) _exit(3); });
                q->start();
                signal(SIGSEGV, [](int) { q->flush(); _exit(7); });
                for (int i = 0; i < 100; i++) log(*q, "line " + std::to_string(i));
                raise(SIGSEGV);
                _exit(4);
            }
            int st = 0;
            waitpid(p, &st, 0);
            if (!WIFEXITED(st) || WEXITSTATUS(st) != 7) ok(false, "the child ended in its handler");
        }
        std::string all;
        char b[4096];
        lseek(fd, 0, SEEK_SET);
        for (ssize_t n; (n = read(fd, b, sizeof b)) > 0;) all.append(b, (size_t)n);
        close(fd);
        unlink(path);
        size_t last = 0;
        for (const std::string& l : lines(all)) last += l == "12:00:00.000 line 99";
        ok(last == 20 && lines(all).size() >= 2000, "20 crashes: the last line is in the file each time");
    }
#endif
    printf("%d/%d passed\n", total - bad, total);
    fflush(stdout);
    _Exit(bad ? 1 : 0);   // the queues' threads still wait
}
