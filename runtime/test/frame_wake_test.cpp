// ui/frame_wake.h: when the UI thread is woken for what waits for a frame. Built and run by
// test/frame_wake_test.sh.
#include <windows.h>
#include <pthread.h>
#include <cstdio>
#include <cstring>
#include "ui/frame_wake.h"

void vp_log(const char*, ...) {}   // (what core/no_throw.h writes to, from CreateThread)

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::atomic<int> g_wakes{0}, g_looks{0};
static std::atomic<uint64_t> g_woken_at{0};
static std::atomic<bool> g_waits{false};
static void wake() { g_woken_at = GetTickCount64(); g_wakes++; }
static char g_thread[16];   // the name of the thread that looks (before g_looks counts it)
static bool waits() { pthread_getname_np(pthread_self(), g_thread, sizeof g_thread); g_looks++; return g_waits.load(); }

static bool until(const std::atomic<int>& n, int want) {   // 5 s: a busy machine
    for (int i = 0; i < 5000 && n.load() < want; i++) Sleep(1);
    return n.load() >= want;
}

int main() {
    FrameWake& w = *new FrameWake(&wake, &waits);   // its thread never ends

    // At rest: at once, on the thread that asks.
    w.ask(GetTickCount64());
    CHECK(g_wakes == 1);
    w.frame(1000);
    w.ask(1000 + FrameWake::kSoonMs);
    CHECK(g_wakes == 2 && g_looks == 0);

    // Phoenix is drawing, and its next frame takes along what waits: no wake.
    uint64_t now = GetTickCount64();
    w.frame(now);
    g_waits = true;
    for (int i = 0; i < 20; i++) w.ask(now);   // quick typing
    CHECK(g_wakes == 2);
    g_waits = false;   // the frame came
    CHECK(until(g_looks, 1));
    CHECK(!strcmp(g_thread, "cinder-frames"));   // core/thread_name.h
    Sleep(60);
    CHECK(g_wakes == 2 && g_looks == 1);   // looked at once for all of them, and not again

    // That frame was its last: a wake once the time is over, not before.
    now = GetTickCount64();
    w.frame(now);
    g_waits = true;
    w.ask(now);
    CHECK(until(g_wakes, 3));
    CHECK(g_woken_at.load() >= now + FrameWake::kSoonMs);

    // Two times to look at: the earlier one counts, also when it is asked for second. What still waits
    // after it is asked for again by the task that the wake runs.
    int looks = g_looks;
    now = GetTickCount64();
    w.look_at(now + 60000);
    w.look_at(now + 30);
    w.look_at(now + 50000);
    CHECK(until(g_wakes, 4));
    CHECK(g_woken_at.load() >= now + 30 && g_woken_at.load() < now + 30000 && g_looks == looks + 1);

    // Nothing asked for: nothing runs.
    g_waits = true;
    looks = g_looks;
    Sleep(100);
    CHECK(g_looks == looks && g_wakes == 4);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    fflush(stdout);
    _Exit(g_failed ? 1 : 0);   // the thread still waits
}
