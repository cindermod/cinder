// core/file_writer.cpp: plugins' data and the notification log are written on a thread of their own. Whoever hands a text
// over never waits for the disk, the newest text is the one that gets there, and nothing is lost by a failed write or the
// end of the process. Built and run by test/file_writer_test.sh.
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <map>
#include <mutex>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>
#include "core/file_writer.h"
#include "core/health.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/unsaved.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// The disk: 300 ms for a write, and one that can fail.
static std::mutex g_mu;
static std::map<std::string, std::vector<std::string>> g_disk;
static std::vector<std::string> g_said;
static std::atomic<bool> g_broken{false};
static std::atomic<int> g_tries{0};
static int g_pipe = -1;   // in the child of the last check
bool plat::write_file_atomic(const fs::path& path, const std::string& data, int64_t*) {
    g_tries++;
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    if (g_pipe >= 0) return write(g_pipe, data.data(), data.size()) == (ssize_t)data.size();
    if (g_broken) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    g_disk[path.string()].push_back(data);
    return true;
}
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(g_mu);
    g_said.push_back(buf);
}
void cinder_health(const char* kind, const char* name, bool ok, const std::string&) { vp_log("health %s %s %d", kind, name, ok); }

static std::vector<std::string> disk(const char* file) { std::lock_guard<std::mutex> lk(g_mu); return g_disk[file]; }
static int said(const std::string& part) {
    std::lock_guard<std::mutex> lk(g_mu);
    int n = 0;
    for (const auto& l : g_said) n += l.find(part) != std::string::npos;
    return n;
}
template <class F> static bool soon(F done, int ms = 5000) {
    for (; ms > 0 && !done(); ms -= 10) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    return done();
}
static double ms_since(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
}

static std::atomic<int> g_told[2];   // [failing]

int main() {
    unsaved::listen([](unsaved::What what, bool now) { if (what == unsaved::kData) g_told[now]++; });
    {   // the process ends right after a change, without a flush
        int p[2];
        if (pipe(p)) return 2;
        fflush(stdout);
        const pid_t child = fork();
        if (!child) {
            close(p[0]);
            g_pipe = p[1];
            cinder_file_put("/c/last.json", "the last change");
            exit(0);
        }
        close(p[1]);
        char got[64] = {};
        size_t n = 0;
        for (ssize_t k; n < sizeof got - 1 && (k = read(p[0], got + n, sizeof got - 1 - n)) > 0;) n += (size_t)k;
        int st = 0;
        waitpid(child, &st, 0);
        // (written by the thread, by the exit, or by both when the thread was in the middle of it)
        CHECK(WIFEXITED(st) && !WEXITSTATUS(st) && std::string(got).starts_with("the last change"));
    }

    // a hundred changes to one file and one to another: nobody waits, and only the newest text counts
    std::string text;
    double worst = 0;
    for (int i = 1; i <= 100; i++) {
        const auto t = std::chrono::steady_clock::now();
        cinder_file_put("/c/data.json", std::to_string(i));
        if (i == 50) cinder_file_put("/c/other.json", "other");
        worst = std::max(worst, ms_since(t));
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    printf("the slowest change took %.2f ms, a write takes 300 ms\n", worst);
    CHECK(worst < 100);
    CHECK(cinder_file_pending("/c/data.json", text) && text == "100");   // whoever reads it now gets this, not the old file
    CHECK(cinder_files_flush());
    CHECK(disk("/c/data.json").back() == "100" && disk("/c/data.json").size() < 50 && disk("/c/other.json").size() == 1);
    CHECK(!cinder_file_pending("/c/data.json", text) && !cinder_file_pending("/c/never.json", text));

    // the disk is full: said once, tried again less and less often, and written when it works
    g_broken = true;
    g_tries = 0;
    cinder_file_put("/c/data.json", "a");
    CHECK(soon([] { return said("cannot write data.json") == 1; }));
    cinder_file_put("/c/data.json", "b");
    std::this_thread::sleep_for(std::chrono::milliseconds(3000));   // (tried at 0 and 1.3 s; next at 3.6 s)
    CHECK(g_tries >= 2 && g_tries <= 3 && said("cannot write") == 1 && said("health file data.json 0") == 1);
    const auto t = std::chrono::steady_clock::now();
    CHECK(!cinder_files_flush() && ms_since(t) < 1500);
    CHECK(cinder_file_pending("/c/data.json", text) && text == "b");
    g_broken = false;
    CHECK(soon([] { return disk("/c/data.json").back() == "b"; }, 10000));   // by itself
    CHECK(soon([] { return said("data.json written again, after ") == 1 && said("health file data.json 1") == 1; }));
    CHECK(cinder_files_flush());

    // Plugins' data, and only that: people hear of it at the third failure in a row, and when it works again.
    CHECK(!unsaved::failing(unsaved::kData) && g_told[1] == 0);
    g_broken = true;
    cinder_file_put("/c/notification-log.json", "n");
    cinder_file_put("/c/datastore.json", "d");
    CHECK(soon([] { return said("cannot write datastore.json") == 1; }));
    CHECK(!unsaved::failing(unsaved::kData));
    CHECK(soon([] { return unsaved::failing(unsaved::kData); }, 10000) && g_told[1] == 1 && g_told[0] == 0);
    cinder_files_flush();
    CHECK(g_told[1] > 1);   // each further try that fails is told too (Said below decides what of it is said)
    g_broken = false;
    CHECK(cinder_files_flush() && !unsaved::failing(unsaved::kData) && g_told[0] == 1);
    const int before = g_told[1];
    unsaved::refuse_data();   // it can't be read either
    CHECK(unsaved::data_refused() && unsaved::failing(unsaved::kData) && g_told[1] == before + 1);

    {   // what is said, and how often
        unsaved::Said s;
        CHECK(!s.say(false, 0) && s.say(true, 0) && s.say(false, 5) && !s.say(false, 6));
        CHECK(!s.say(true, 10) && !s.say(false, 20));   // a disk that is full on and off
        constexpr uint64_t later = 5 + unsaved::Said::kAgain;
        CHECK(!s.say(true, 30) && !s.say(true, 60000) && s.say(true, later));   // ... and then stays full: said after all
        CHECK(!s.say(true, later + 60000) && !s.say(true, 3 * later) && s.say(false, 3 * later + 1));   // once, however long it lasts
    }
    {   // which cards: a notice about a damaged file from before doesn't take the place of the one about writes that fail now
        using unsaved::settings_cards;
        auto is = [](unsaved::Cards c, bool notice, bool failing) { return c.notice == notice && c.failing == failing; };
        unsaved::tried(unsaved::kSettings, 0);
        CHECK(is(settings_cards(true, false, true), true, false) && is(settings_cards(true, false, false), false, false) && is(settings_cards(true, true, false), true, false));
        unsaved::tried(unsaved::kSettings, 3);
        CHECK(is(settings_cards(true, false, true), true, true) && is(settings_cards(true, false, false), false, true));
        CHECK(is(settings_cards(true, true, true), true, false) && is(settings_cards(false, true, false), false, true) && is(settings_cards(false, false, true), false, true));
        unsaved::tried(unsaved::kSettings, 0);
        CHECK(is(settings_cards(false, false, true), false, false));
    }

    {   // a file that is to be gone: whoever comes last counts
        const std::string path = (std::filesystem::temp_directory_path() / ("cinder-file-writer-test.gone." + std::to_string(getpid()))).string();
        auto there = [&] { return std::filesystem::exists(path); };
        auto make = [&] { if (FILE* f = fopen(path.c_str(), "w")) fclose(f); };
        make();
        cinder_file_remove(path);
        CHECK(!cinder_file_pending(path, text) && cinder_files_flush() && !there());
        cinder_file_remove(path);      // (not there: nothing to do)
        CHECK(cinder_files_flush());
        make();
        cinder_file_remove(path);
        cinder_file_put(path, "new");
        CHECK(cinder_files_flush() && disk(path.c_str()).back() == "new");
        cinder_file_put(path, "newer");
        cinder_file_remove(path);
        CHECK(cinder_files_flush() && !there() && !cinder_file_pending(path, text));
    }

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
