// platform/linux/ui_task.cpp against a stand-in for Phoenix's task queue: when Cinder queues its task,
// and what the main loop finds in it. Built and run by test/ui_task_test.sh, which starts it once
// per case (a process installs the hook once).
#include <time.h>
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include "core/symbols.h"
#include "platform/linux/ui_task.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// The stand-in: async-task's header {vtable, ..., Location at 0x28, Instant at 0x30}, a Location in the
// "image", the dispatcher as an Arc's value.
constexpr int kRun = 0x20, kLocation = 0x28, kTime = 0x30;
struct Str { const char* p; uint64_t n; };
struct Location { Str file; uint32_t line, column; };
struct Image {
    char file[16];
    Location at;
    const void* vtable[6];
} g_image;
struct Task { const void* const* vtable; uint64_t state[4]; const Location* at; int64_t sec; uint32_t nsec; uint32_t pad; uint64_t value[4]; };
struct Arc { uint64_t strong, weak; uint64_t dispatcher[10]; } g_arc;

struct Queued { void* self; void* task; uint32_t priority; };
static std::deque<Queued> g_queue;
static std::mutex g_queue_mu;
static void phoenix_post(void* self, void* task, uint32_t priority) { std::lock_guard<std::mutex> lk(g_queue_mu); g_queue.push_back({self, task, priority}); }
static int g_ran_own = 0, g_ran = 0;
static bool g_again = false;
static bool run_own(void*) { g_ran_own++; return false; }
static void (*g_on_run)() = nullptr;
static void cinders() { if (g_on_run) { g_on_run(); return; } g_ran++; if (g_again) { g_again = false; CHECK(ui_task_post()); } }

// core/symbols.h and core/log.h, for this
static std::string g_case, g_log;
static void (*g_detour)(void*, void*, uint32_t) = nullptr;
uint8_t* cinder_exe_base() { return (uint8_t*)&g_image; }
uint8_t* cinder_exe_end() { return (uint8_t*)(&g_image + 1); }
// App::finish_update: applies what the updates left, when the last one ends
constexpr int kPending = 0x5e8;
static uint64_t g_app[0x800 / 8];
static int g_ends = 0, g_applied = 0;
static void phoenix_update_end(void* app) {
    uint64_t& n = *(uint64_t*)((uint8_t*)app + kPending);
    g_ends++;
    if (n == 1) g_applied++;
    n--;
}
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "app_update_end")) return g_case == "noend" ? nullptr : (uint8_t*)&phoenix_update_end;
    return g_case == "nosymbol" ? nullptr : (uint8_t*)&phoenix_post;
}
int64_t cinder_field_opt(const char* name, int64_t absent) {
    if (!strcmp(name, "ui_task_run")) return kRun;
    if (!strcmp(name, "app_pending_updates")) return g_case == "nocounter" ? absent : kPending;
    if (!strcmp(name, "ui_task_location")) return kLocation;
    return g_case == "nofield" ? absent : g_case == "oddfield" ? kLocation - 8 : kTime;   // odd: over the location
}
bool cinder_hook(const char*, void* detour, void** orig) {
    g_detour = (void (*)(void*, void*, uint32_t))detour;
    *orig = (void*)&phoenix_post;
    return true;
}
static std::string g_health;   // what --status says is off
void cinder_health(const char* kind, const char* name, bool ok, const std::string&) { if (!ok) g_health += std::string(kind) + " " + name + ";"; }
void vp_log(const char* fmt, ...) {
    char b[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    g_log += b;
    g_log += '\n';
}

static void run_first() {   // the main loop: Runnable::run, a jump through the task's vtable
    Queued q;
    { std::lock_guard<std::mutex> lk(g_queue_mu); q = g_queue.front(); g_queue.pop_front(); }
    ((bool (*)(void*))(*(const void* const* const*)q.task)[kRun / 8])(q.task);
}

int main(int argc, char** argv) {
    g_case = argc > 1 ? argv[1] : "";
    strcpy(g_image.file, "src/window.rs");
    g_image.at = {{g_image.file, 13}, 42, 7};
    // the image's functions are data here: only their addresses are looked at
    for (auto& e : g_image.vtable) e = g_image.file;
    g_arc.strong = 3;
    g_arc.weak = 1;
    void* self = g_arc.dispatcher;

    const bool installed = ui_task_install(&cinders);
    uint64_t& pending = g_app[kPending / 8];
    if (g_case == "noend" || g_case == "nocounter") {   // only that is off: tasks go on
        CHECK(installed && g_log.find("the end of an update not found on this build") != std::string::npos && g_health == "symbol app_update_end;");
        ui_update_end(g_app);
        CHECK(g_ends == 0 && pending == 0);
        printf("%s: %d checks, %d failed\n", g_case.c_str(), g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    // An update of its own around nothing: counted, and what notifies left is applied.
    ui_update_end(g_app);
    CHECK(g_ends == 1 && g_applied == 1 && pending == 0);
    pending = 2;   // inside Phoenix's: they end by themselves
    ui_update_end(g_app);
    CHECK(g_ends == 1 && pending == 2);
    pending = 0;
    ui_update_end(nullptr);
    CHECK(g_ends == 1);
    CHECK(!ui_task_post() && g_queue.empty());   // the dispatcher isn't known yet
    if (g_case == "nosymbol" || g_case == "nofield" || g_case == "oddfield") {
        CHECK(!installed && !g_detour && g_log.find("not found on this build") != std::string::npos);
        CHECK(g_health == "hook ui_task_post;");
        printf("%s: %d checks, %d failed\n", g_case.c_str(), g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    CHECK(installed && g_detour);

    // Phoenix queues a task of its own: it goes on as it is.
    timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    Task own{g_image.vtable, {}, &g_image.at, now.tv_sec, (uint32_t)now.tv_nsec, 0, {}};
    int64_t elsewhere = 0;
    if (g_case == "notime") own.nsec = 0xffffffff;
    if (g_case == "nolocation") own.at = (const Location*)&elsewhere;
    if (g_case == "novtable") own.vtable = (const void* const*)&run_own;
    if (g_case == "noarc") g_arc.strong = 0x7f0000001000;   // not a count
    if (g_case == "null") own.vtable = nullptr;
    g_detour(self, &own, 2);
    CHECK(g_queue.size() == 1 && g_queue[0].self == self && g_queue[0].task == &own && g_queue[0].priority == 2);
    g_queue.clear();
    if (!g_case.empty()) {   // tasks that look different: never one of Cinder's
        CHECK(g_log.find("look different") != std::string::npos && g_health == "hook ui_task_post;");
        CHECK(!ui_task_post() && g_queue.empty());
        CHECK(g_arc.strong == 3 || g_case == "noarc");
        g_detour(self, &own, 2);
        CHECK(g_queue.size() == 1);
        printf("%s: %d checks, %d failed\n", g_case.c_str(), g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    CHECK(g_log == "ui task: ready\n" && g_health.empty());
    CHECK(g_arc.strong == 4 && g_arc.weak == 1);   // kept alive, as a clone of the Arc

    // Cinder's: same queue, a priority and a location of Phoenix's, queued now. One, however often it is asked for.
    CHECK(ui_task_post() && ui_task_post() && ui_task_post());
    CHECK(g_queue.size() == 1 && g_queue[0].self == self && g_queue[0].priority == 2);
    const Task& t = *(const Task*)g_queue[0].task;
    CHECK(t.at == &g_image.at && t.nsec < 1000000000u);
    CHECK(t.sec >= now.tv_sec && t.sec <= now.tv_sec + 60);
    CHECK(g_ran == 0);
    run_first();
    CHECK(g_ran == 1 && g_queue.empty());

    // It can be asked for again, also by what it runs.
    g_again = true;
    CHECK(ui_task_post() && g_queue.size() == 1);
    run_first();
    CHECK(g_ran == 2 && g_queue.size() == 1);
    run_first();
    CHECK(g_ran == 3 && g_queue.empty());

    // Asked for on another thread while it runs: it sees what was changed before that, or runs again.
    {
        static std::atomic<uint32_t> changed{0}, seen{0};
        g_on_run = [] { seen.store(changed.load(std::memory_order_relaxed), std::memory_order_relaxed); };
        std::atomic<bool> done{false};
        std::thread loop([&] {
            while (!done.load(std::memory_order_relaxed)) {
                bool any;
                { std::lock_guard<std::mutex> lk(g_queue_mu); any = !g_queue.empty(); }
                if (any) run_first();
            }
        });
        uint32_t lost = 0;
        for (uint32_t i = 1; i <= 200000 && !lost; i++) {
            changed.store(i, std::memory_order_relaxed);
            ui_task_post();
            if (i % 2) continue;   // two in a row: the second meets the first one's run
            const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(10);
            while (seen.load(std::memory_order_relaxed) != i)
                if (std::chrono::steady_clock::now() > end) { lost = i; break; }
        }
        CHECK(!lost);
        done = true;
        loop.join();
        g_on_run = nullptr;
        g_queue.clear();
    }

    // A queue that is dropped at exit calls entries of the vtable but run: nothing happens.
    CHECK(ui_task_post());
    const void* const* vt = *(const void* const* const*)g_queue[0].task;
    for (int i = 0; i < 6; i++)
        if (i != kRun / 8) ((void (*)(void*))vt[i])(g_queue[0].task);
    CHECK(g_ran == 3);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
