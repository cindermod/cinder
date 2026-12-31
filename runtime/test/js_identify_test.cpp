// Discord signs in while the plugins still load or start: the sign-in waits for them, and not for good (core/js.cpp
// cinder_js_gateway_send, core/js_lock.h kIdentifyStartupWaitMs), through the real runtime with a plugin of the test's own.
// Run: sh test/js_identify_test.sh (Linux, after the runtime build)
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <utility>
#include <unistd.h>
#include "core/features.h"
#include "core/js.h"
#include "core/settings.h"

static int g_fail = 0;
static void check(bool ok, const char* what) {
    std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    g_fail += !ok;
}
struct Went { std::string text; long ms = 0; };
static Went sign_in() {
    const std::string frame = R"({"op":2,"d":{"token":"made-up","properties":{"os":"Linux"},"presence":{"status":"online","since":0,"activities":[{"name":"A game","type":0}],"afk":false}}})";
    const auto t0 = std::chrono::steady_clock::now();
    Went w;
    w.text = cinder_js_gateway_send(2, (const uint8_t*)frame.data(), frame.size());
    w.ms = (long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    std::printf("      after %ld ms: %s\n", w.ms, w.text.c_str());
    return w;
}
static bool has(const Went& w, const char* what) { return w.text.find(what) != std::string::npos; }

static long memory_mb() {
    long all = 0, here = 0;
    std::ifstream("/proc/self/statm") >> all >> here;
    return here * sysconf(_SC_PAGESIZE) >> 20;
}

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    const std::filesystem::path dir = argv[1];   // new and empty: test/js_identify_test.sh makes it
    const bool never = !std::strcmp(argv[2], "never"), unused = !std::strcmp(argv[2], "unused");
    std::filesystem::create_directory(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "Status.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Status", description: "d", authors: [], enabledByDefault: true,
    start() { const t = Date.now(); while (Date.now() - t < 300); },
    gatewaySend: { IDENTIFY: d => ({ ...d, presence: { ...d.presence, status: "idle" } }) } });
)";
    // unused: a plugin starts slowly, but none that is on changes a sign-in
    std::ofstream(dir / "userplugins" / "Slow.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Slow", description: "d", authors: [], enabledByDefault: true,
    start() { const t = Date.now(); while (Date.now() - t < 1500); } });
)";
    std::ofstream(dir / "settings.json") << (unused ? R"({"plugins": {"Status": {"enabled": false}, "Slow": {"enabled": true}}})"
        : R"({"plugins": {"Status": {"enabled": true}, "Slow": {"enabled": false}, "IgnoreActivities": {"enabled": true}}})");
    cinder_settings_init(dir / "settings.json");
    cinder_js_expect();   // the hooks are in, the plugins aren't loaded yet
    if (!std::strcmp(argv[2], "failed")) {   // Cinder's start fails between loading the plugins and starting them
        if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); std::fflush(stdout); _exit(1); }
        cinder_js_not_started();
        check(sign_in().ms < 2000, "a sign-in doesn't wait after a start that failed");
        const std::string message = R"({"op":0,"t":"MESSAGE_CREATE","s":1,"d":{"id":"1","channel_id":"2","content":")" + std::string(1 << 20, 'x') + "\"}}";
        const long before = memory_mb();
        for (int i = 0; i < 300; i++) cinder_js_gateway_event("MESSAGE_CREATE", (const uint8_t*)message.data(), message.size());
        const long more = memory_mb() - before;
        std::printf("      300 MB of events, %ld MB kept\n", more);
        check(more < 100, "and the events aren't kept for a thread that never comes");
    } else if (never) {
        const Went w = sign_in();
        check(w.ms >= 4900 && w.ms < 9000, "a startup that never ends holds it up for five seconds at most");
        check(has(w, "made-up") && !has(w, "A game"), "it goes out without activities then, as a plugin that hides some is on");
        const auto t0 = std::chrono::steady_clock::now();
        for (const auto& [op, frame] : {std::pair<int, std::string>{6, R"({"op":6,"d":{"token":"made-up","session_id":"s","seq":1}})"}, {1, R"({"op":1,"d":7})"}, {3, R"({"op":3,"d":{"status":"online","since":0,"activities":[],"afk":false}})"}})
            cinder_js_gateway_send(op, (const uint8_t*)frame.data(), frame.size());
        check(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(2), "a resume, a heartbeat and a presence don't wait");
        cinder_js_not_started();
        check(sign_in().ms < 2000, "nor does a sign-in once Cinder's start has failed");
    } else {
        Went early;
        std::chrono::steady_clock::time_point back;
        std::thread discord([&] { early = sign_in(); back = std::chrono::steady_clock::now(); });
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); std::fflush(stdout); _exit(1); }
        cinder_feature_try("gateway.send", [] { return true; });
        const auto loaded = std::chrono::steady_clock::now();
        cinder_js_start();
        const auto started = std::chrono::steady_clock::now();
        discord.join();
        if (unused) {
            check(started - loaded >= std::chrono::milliseconds(1400) && back - loaded < std::chrono::milliseconds(900),
                  "one that no plugin changes waits until they are loaded, not until they have started");
            std::printf("%d failed\n", g_fail);
            std::fflush(stdout);
            _exit(g_fail ? 1 : 0);
        }
        check(early.ms >= 350, "a sign-in before the plugins are loaded waits for them");
        check(has(early, R"("status":"idle")") && has(early, "made-up"), "and has their changes");
        Went w = sign_in();
        for (int i = 0; i < 20 && !has(w, "idle"); i++) w = sign_in();   // (the JS lock wasn't free in time)
        check(has(w, "idle") && w.ms < 2000, "a later one doesn't wait");
    }
    std::printf("%d failed\n", g_fail);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
