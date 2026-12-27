// The gateway events that come before the plugins have started (core/js.cpp cinder_js_expect, cinder_js_gateway_event,
// cinder_js_start), on Windows: the plugins get each once, in order, also those that come while they start, and with too
// many of them all up to the limit, without a gap. Built from the last build's objects by test\first_events_win_test.cmd;
// in place of Cinder's JavaScript there is a small script here. On Linux test/first_events_test.sh has a program do it.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>
#include <thread>
#include <vector>
#include "json.hpp"
#include "core/js.h"
#include "core/js_bundle.h"
#include "core/settings.h"
extern std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b);   // core/js.cpp, as ui/nav_menus.cpp has it

static const char kScript[] = R"JS(
    const got = [], asked = [];
    let big = "", last = false;
    const number = s => +/"n":\s*(\d+)/.exec(s)[1];
    const note = (type, s) => { if (type === "LAST") last = true; else got.push(type === "COUNTED" ? number(s) : type); };
    globalThis.__cinder = {
        describe: () => JSON.stringify(["A", "B", "C"].map(name => ({ name, description: "", authors: [], required: true, options: [],
            menus: [], gateway: [], flux: name === "C" ? ["COUNTED", "LAST"] : [] }))),
        // A plugin's start(): takes a while, and B asks for a type only there.
        syncOne(name) {
            asked.push(name);
            if (name === "B") __native.fluxWant("ONLY_AT_START");
            for (const until = Date.now() + 60; Date.now() < until;);
        },
        flux(type, s) { note(type, s); },
        fluxBegin() { big = ""; }, fluxPiece(op, key, body) { big += `"${key}":${body}`; }, fluxStep() { note("COUNTED", big); return ""; },
        fluxAbort() { got.push("ABORT"); }, feedEarly() {}, prepareCredits() {}, afterInterrupt() {}, tick: () => "5", storeSizes: () => "",
        navMenu: () => JSON.stringify({ last, got, asked }),   // (the way for the test to ask)
    };
)JS";
extern const EmbeddedJs cinder_js_files[] = {{"js/cinder.js", kScript, sizeof kScript - 1}, {nullptr, nullptr, 0}};

static constexpr size_t kLimit = 64u << 20;   // EarlyEvents::kMaxBytes
static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static void pause(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
// At most 30 s.
template <class F> static bool until(F&& f) { for (int i = 0; i < 3000 && !f(); i++) pause(10); return f(); }

static size_t send(const char* type, int n, size_t pad = 0) {
    const std::string s = std::string("{\"t\":\"") + type + "\",\"s\":1,\"op\":0,\"d\":{\"n\":" + std::to_string(n) + ",\"pad\":\"" + std::string(pad, 'x') + "\"}}";
    cinder_js_gateway_event(type, (const uint8_t*)s.data(), s.size());
    return s.size();
}
static nlohmann::json ask() { return nlohmann::json::parse(cinder_js_nav_menu("test", 0, 0), nullptr, false); }

int main(int argc, char** argv) {
    if (argc != 3) return 2;   // middle or flood, and a folder for what Cinder writes
    const bool flood = !strcmp(argv[1], "flood");
    if ((!flood && strcmp(argv[1], "middle")) || !*argv[2]) return 2;
    const auto parent = std::filesystem::absolute(argv[2]);
    if (!parent.has_relative_path() || !std::filesystem::is_directory(parent)) return 2;
    // Never use a previous run's settings or plugins, even when reusing the build.
    const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
    const auto dir = parent / (std::string(argv[1]) + "-" + std::to_string(stamp));
    if (!std::filesystem::create_directory(dir)) return 2;
    if (_wputenv_s(L"CINDER_DATA_DIR", dir.c_str()) ||
        _wputenv_s(L"LOCALAPPDATA", dir.c_str()) ||
        _putenv_s("CINDER_JS_DIR", "")) return 2;
    cinder_settings_init(dir / "settings.json");

    cinder_js_expect();
    std::vector<int> expected;
    std::atomic<bool> before{false}, started{false};
    int during = 0;
    bool filled = false;
    std::thread gateway([&] {   // Discord's one gateway thread
        int n = 0;
        if (flood) {
            size_t bytes = 0;
            bool room = true;
            for (int i = 0; i < 400; i++) {
                const size_t len = send("COUNTED", ++n, 200000);
                if ((room = room && bytes + len <= kLimit)) { expected.push_back(n); bytes += len; }
            }
            filled = !room;
            for (int i = 0; i < 20; i++) send("COUNTED", ++n);   // small ones would fit again: they would leave a gap
            before = true;
            until([&] { return started.load(); });
        } else {
            for (int i = 0; i < 500; i++) {
                send("COUNTED", ++n, i % 100 == 99 ? 300000 : 0);   // (a big one goes in slices)
                expected.push_back(n);
                send("NOBODY_ASKED", n);
            }
            send("ONLY_AT_START", 0);
            before = true;
            const int at = n;
            for (int i = 0; i < 100000 && !started; i++) {
                send("COUNTED", ++n);
                expected.push_back(n);
                if (i % 20 == 0) pause(1);
            }
            during = n - at;
        }
        for (int i = 0; i < 300; i++) { send("COUNTED", ++n); expected.push_back(n); }
        send("LAST", 0);
    });
    CHECK(until([&] { return before.load(); }));
    CHECK(cinder_js_init(dir / "userplugins"));
    CHECK(ask()["got"].empty());   // nothing before the plugins have started
    cinder_js_start();
    started = true;
    gateway.join();
    if (flood) CHECK(filled);
    CHECK(until([] { return ask()["last"] == true; }));

    const nlohmann::json all = ask();
    CHECK(all["asked"] == nlohmann::json({"A", "B", "C"}));
    std::vector<int> got;
    int at_start = 0, after = 0, others = 0;
    for (const auto& v : all["got"]) {
        if (v.is_number()) got.push_back(v);
        else if (v == "ONLY_AT_START") { at_start++; after = (int)got.size(); }
        else others++;
    }
    CHECK(got == expected);
    CHECK(others == 0);
    CHECK(at_start == (flood ? 0 : 1) && after == (flood ? 0 : 500));
    if (!flood) CHECK(during > 20);   // else nothing came in the middle
    printf("%s: %zu events expected (%d while the plugins started), %zu came\n", argv[1], expected.size(), during, got.size());
    printf("%d checks, %d failed\n", g_checks, g_failed);
    fflush(stdout);
    _Exit(g_failed ? 1 : 0);   // (Cinder's threads go on)
}
