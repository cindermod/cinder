// A busy computer doesn't cut off the plugins' work on Discord's requests and gateway frames (core/js_budget.h, core/js.cpp
// JsWork::task), through the real runtime with a plugin of the test's own. Its handlers ask for the time, and gettimeofday()
// below then lets this thread sleep: as if other programs had the processor, the call is slow without computing.
// Two more of its plugins import style sheets: the runtime finds their files as it does for everybody.
// Run: sh test/js_busy_test.sh (Linux, after the runtime build)
#include <atomic>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <string>
#include <sys/time.h>
#include <unistd.h>
#include "core/features.h"
#include "core/js.h"
#include "core/settings.h"

static thread_local int t_away_ms = 0;   // how long the next question for the time takes on this thread
static std::atomic<int> g_away{0};       // how often it did
extern "C" int gettimeofday(timeval* tv, void*) noexcept {   // QuickJS's Date.now()
    if (const int ms = t_away_ms) {
        t_away_ms = 0;
        g_away++;
        timespec t{ms / 1000, ms % 1000 * 1000000L};
        while (nanosleep(&t, &t) != 0) {}
    }
    timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    tv->tv_sec = now.tv_sec;
    tv->tv_usec = now.tv_nsec / 1000;
    return 0;
}

static int g_fail = 0;
static void check(bool ok, const char* what) {
    std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    g_fail += !ok;
}
struct Went { std::string text; long ms; bool away; };
template <class F>
static Went run(int away_ms, F&& f) {
    const int before = g_away;
    t_away_ms = away_ms;
    const auto t0 = std::chrono::steady_clock::now();
    std::string text = f();
    t_away_ms = 0;
    return {std::move(text), (long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count(), g_away != before};
}
static Went request(const char* route, int away_ms) {
    return run(away_ms, [&] { return cinder_js_http(std::string("req:PUT ") + route, route, 0, R"({"a":1})", ""); });
}
static Went event(const char* type, int away_ms) {
    const std::string frame = std::string(R"({"op":0,"s":2,"t":")") + type + R"(","d":{"a":1}})";
    return run(away_ms, [&] { std::string shown; return cinder_js_gateway_rewrite(type, (const uint8_t*)frame.data(), frame.size(), &shown); });
}
static Went command(int away_ms) {
    const std::string frame = R"({"op":4,"d":{"a":1}})";
    return run(away_ms, [&] { return cinder_js_gateway_send(4, (const uint8_t*)frame.data(), frame.size()); });
}
// Again when it says nothing: the call didn't come to the handler (the JS lock wasn't free in time), or this computer is so
// busy itself that the thread got back after three times the limit, where the call is over.
template <class F>
static Went in_time(long limit_ms, F&& call) {
    Went w = call();
    for (int i = 0; i < 20 && (!w.away || w.ms >= limit_ms * 3); i++) w = call();
    return w;
}
static bool changed(const Went& w) { return w.text.find("\"changed\":true") != std::string::npos; }

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];   // new and empty: test/js_busy_test.sh makes it
    std::filesystem::create_directory(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "Busy.js") << R"(import definePlugin from "@utils/types";
// asks for the time, then does enough for QuickJS to look whether the call is over
const work = d => { Date.now(); let n = 0; for (let i = 0; i < 100000; i++) n += i; return { ...d, changed: n > 0 }; };
export default definePlugin({ name: "Busy", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /busy/work": work },
    gateway: { BUSY_WORK: work },
    gatewaySend: { VOICE_STATE_UPDATE: work } });
)";
    // (a plugin of its own: one that is cut off five times within a minute is switched off, and on a busy computer the calls
    // above may be cut off too)
    std::ofstream(dir / "userplugins" / "Stuck.js") << R"(import definePlugin from "@utils/types";
const forever = () => { for (;;); };
export default definePlugin({ name: "Stuck", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /busy/forever": forever },
    httpResponse: { "GET /busy/forever": forever },
    gateway: { BUSY_FOREVER: forever } });
)";
    // (a protecting plugin comes before the others, and what it left is sent when one of them is cut off)
    std::ofstream(dir / "userplugins" / "Guard.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Guard", description: "d", authors: [], enabledByDefault: true, protects: "names",
    httpResponse: { "GET /busy/forever": d => ({ ...d, name: "Al\0ice", path: "\\u0000" }) } });
)";
    // Style sheets, one plugin for each way to name one: beside the plugin's code, and in a library. None of the files is
    // there, except own.css.js, which is code.
    for (const char* name : {"styled", "library"}) std::filesystem::create_directory(dir / "userplugins" / name);
    std::ofstream(dir / "userplugins" / "styled" / "own.css.js") << "export default \"own code\";\n";
    std::ofstream(dir / "userplugins" / "styled" / "index.js") << R"(import "./styles.css";
import managed from "./styles.css?managed";
import own from "./own.css";
import definePlugin from "@utils/types";
export default definePlugin({ name: "Styled", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /css/beside": d => ({ ...d, sheets: [managed, own] }) } });
)";
    std::ofstream(dir / "userplugins" / "library" / "index.js") << R"(import "some-library/dist/styles.css";
import managed from "@some/library/styles.css?managed";
import definePlugin from "@utils/types";
export default definePlugin({ name: "Library", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /css/library": d => ({ ...d, sheets: [managed] }) } });
)";
    std::ofstream(dir / "settings.json") << R"({"plugins": {"Busy": {"enabled": true}, "Stuck": {"enabled": true}, "Guard": {"enabled": true},
        "Styled": {"enabled": true}, "Library": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    for (const char* f : {"http.request", "http.response", "gateway.rewrite", "gateway.send"}) cinder_feature_try(f, [] { return true; });
    cinder_js_start();

    Went w = request("/css/beside", 0);
    check(w.text.find(R"("sheets":["style sheet","own code"])") != std::string::npos, "a plugin runs that imports style sheets, and code with such a name is its code");
    w = request("/css/library", 0);
    check(w.text.find(R"("sheets":["style sheet"])") != std::string::npos, "... also those of a library");

    // Each limit is passed by half.
    w = request("/busy/work", 0);
    check(changed(w), "a plugin changes a request");
    w = in_time(150, [] { return request("/busy/work", 225); });
    check(w.away && changed(w), "also when the thread didn't get to run for longer than the call may take");
    w = in_time(100, [] { return event("BUSY_WORK", 150); });
    check(w.away && changed(w), "a gateway event the same");
    w = in_time(100, [] { return command(150); });
    check(w.away && changed(w), "and a command to the gateway");

    w = request("/busy/forever", 0);
    check(w.text.empty() && w.ms >= 140 && w.ms < 5000, "a request handler that never ends is cut off");
    w = run(0, [] { return cinder_js_http("res:GET /busy/forever", "/busy/forever", 200, R"({"a":1})", ""); });
    check(w.text == R"({"a":1,"name":"Alice","path":"\\u0000"})", "an answer from Discord then goes on as a protecting plugin left it, without its NUL");
    w = event("BUSY_FOREVER", 0);
    check(w.text.empty() && w.ms >= 90 && w.ms < 5000, "and an event handler");
    w = request("/busy/work", 600);
    check(w.away && w.text.empty(), "three times the limit is the end in any case");
    w = request("/busy/work", 0);
    check(changed(w), "the plugin works on afterwards");
    std::printf("%d failed\n", g_fail);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
