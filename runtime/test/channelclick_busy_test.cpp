// A click on a channel (core/js.cpp cinder_js_channel_click) keeps Discord's window waiting for JavaScript only when a plugin
// wants clicks, and then not for long: through the real runtime, with plugins of the test's own. One keeps the JavaScript
// thread busy for three seconds, and gettimeofday() below tells when it has begun.
// Run: sh test/channelclick_busy_test.sh (Linux, after the runtime build)
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sys/time.h>
#include <unistd.h>
#include "core/features.h"
#include "core/js.h"
#include "core/settings.h"

bool cinder_js_channel_click(uint64_t channel_id, int clicks);

static const pid_t g_main = getpid();
static std::atomic<int> g_busy{0};   // how often JavaScript asked for the time on another thread than main's
extern "C" int gettimeofday(timeval* tv, void*) noexcept {   // QuickJS's Date.now()
    if (gettid() != g_main) g_busy++;
    timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    tv->tv_sec = now.tv_sec;
    tv->tv_usec = now.tv_nsec / 1000;
    return 0;
}

static int g_fail = 0;
static void check(bool ok, const char* what, long ms) {
    std::printf("%s  %s (%ld ms)\n", ok ? "ok  " : "FAIL", what, ms);
    g_fail += !ok;
}
static bool click(int clicks, long* ms) {
    const auto t0 = std::chrono::steady_clock::now();
    const bool prevented = cinder_js_channel_click(100000000000000001ull, clicks);
    *ms = (long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    return prevented;
}
// The JavaScript thread is in the plugin's long job from here on.
static void hold() {
    g_busy = 0;
    cinder_js_http("req:PUT /hold", "/hold", 0, R"({"a":1})", "");
    for (int i = 0; i < 5000 && g_busy < 1000; i++) usleep(1000);
}

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    const std::filesystem::path dir = argv[1];   // new and empty: test/channelclick_busy_test.sh makes it
    const bool wanted = !strcmp(argv[2], "wanted");
    std::filesystem::create_directory(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "Hold.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Hold", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /hold": () => { setTimeout(() => { const end = Date.now() + 3000; while (Date.now() < end); }, 0); } } });
)";
    std::ofstream(dir / "userplugins" / "Clicks.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Clicks", description: "d", authors: [],
    onChannelClick(channel, event) { if (event.detail === 1) event.preventDefault(); } });
)";
    std::ofstream(dir / "settings.json") << R"({"plugins": {"Hold": {"enabled": true}, "Clicks": {"enabled": )" << (wanted ? "true" : "false") << "}}}";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    for (const char* f : {"http.request", "channel.click"}) cinder_feature_try(f, [] { return true; });
    cinder_js_start();
    long ms = 0;
    bool prevented = false;
    if (wanted) {
        for (int i = 0; i < 100 && !prevented; i++) { prevented = click(1, &ms); if (!prevented) usleep(50 * 1000); }   // (once the plugins run)
        check(prevented, "a plugin keeps a click from Discord", ms);
        prevented = click(2, &ms);
        check(!prevented, "and lets another one through", ms);
    } else usleep(1000 * 1000);
    hold();
    check(g_busy >= 1000, "JavaScript is busy", g_busy);
    prevented = click(1, &ms);
    if (wanted) check(!prevented && ms >= 90 && ms < 1500, "a click then goes ahead after a tenth of a second", ms);
    else check(!prevented && ms < 50, "no plugin wants clicks: a click doesn't wait for JavaScript", ms);
    std::printf("%d failed\n", g_fail);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
