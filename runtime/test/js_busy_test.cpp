// A busy computer doesn't cut off the plugins' work on Discord's requests and gateway frames (core/js_budget.h, core/js.cpp
// JsWork::task), through the real runtime with a plugin of the test's own. Its handlers ask for the time, and gettimeofday()
// below then lets this thread sleep: as if other programs had the processor, the call is slow without computing.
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
#include "core/gateway_events.h"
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
    std::ofstream(dir / "userplugins" / "Busy.js") << R"(import { onlyChanged } from "@api/Gateway";
import definePlugin from "@utils/types";
// asks for the time, then does enough for QuickJS to look whether the call is over
const work = d => { Date.now(); let n = 0; for (let i = 0; i < 100000; i++) n += i; return { ...d, changed: n > 0 }; };
export default definePlugin({ name: "Busy", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /busy/work": work },
    gateway: { BUSY_WORK: work, READY: d => d.a === 3 ? (d.user.name = "Bob", onlyChanged([["user"]])) : work(d) },
    gatewaySend: { VOICE_STATE_UPDATE: work } });
)";
    // (a plugin of its own: one that is cut off five times within a minute is switched off, and on a busy computer the calls
    // above may be cut off too)
    std::ofstream(dir / "userplugins" / "Stuck.js") << R"(import definePlugin from "@utils/types";
const forever = () => { for (;;); };
export default definePlugin({ name: "Stuck", description: "d", authors: [], enabledByDefault: true,
    httpRequest: { "PUT /busy/forever": forever },
    httpResponse: { "GET /busy/forever": forever },
    gateway: { BUSY_FOREVER: forever, READY: d => d.a === 2 ? forever() : undefined } });
)";
    // (its name comes after Stuck's, Busy's before: cut off, Stuck must take neither's change to a READY with it)
    std::ofstream(dir / "userplugins" / "Tail.js") << R"(import { onlyChanged } from "@api/Gateway";
import definePlugin from "@utils/types";
export default definePlugin({ name: "Tail", description: "d", authors: [], enabledByDefault: true, gateway: { READY: d => d.a !== 3 ? { ...d, later: true }
    : d.add === 1 ? (d.added = 7, onlyChanged([["added"]])) : d.add === 2 ? (d.list.push("new"), onlyChanged([["list", 1]])) : undefined } });
)";
    // (a protecting plugin comes before the others, and what it left is sent when one of them is cut off)
    std::ofstream(dir / "userplugins" / "Guard.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Guard", description: "d", authors: [], enabledByDefault: true, protects: "names",
    httpResponse: { "GET /busy/forever": d => ({ ...d, name: "Al\0ice", path: "\\u0000" }) } });
)";
    // (three that look at a page of messages, in this order; the second never ends, for some pages only the first time)
    std::ofstream(dir / "userplugins" / "PageA.js") << R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "PageA", description: "d", authors: [], enabledByDefault: true,
    httpResponse: { "GET /channels/:id/messages": list => { list[0].content += " a"; return list; } } });
)";
    std::ofstream(dir / "userplugins" / "PageB.js") << R"(import definePlugin from "@utils/types";
let tries = 0;
export default definePlugin({ name: "PageB", description: "d", authors: [], enabledByDefault: true,
    httpResponse: { "GET /channels/:id/messages": list => { if (list[0].content !== "once a" || !tries++) for (;;); list[0].content += " b"; return list; } } });
)";
    std::ofstream(dir / "userplugins" / "PageC.js") << R"(import definePlugin from "@utils/types";
const seen = [];
export default definePlugin({ name: "PageC", description: "d", authors: [], enabledByDefault: true,
    httpResponse: { "GET /channels/:id/messages": list => { seen.push(list[0].content); } },
    gateway: { MESSAGE_DELETE: d => { seen.push("deleted " + d.id); } },
    httpRequest: { "PUT /busy/seen": d => ({ ...d, seen }) } });
)";
    // (what eventAccounts() says while an event runs, and after it)
    std::ofstream(dir / "userplugins" / "Arrived.js") << R"(import definePlugin from "@utils/types";
const seen = [], N = globalThis.__native;
export default definePlugin({ name: "Arrived", description: "d", authors: [], enabledByDefault: true,
    flux: { BUSY_ARRIVED(e) { seen.push([e.n, N.eventAccounts()?.[0] ?? null, N.soleAccount()?.[0] ?? null]); } },
    httpRequest: { "PUT /busy/arrived": d => ({ ...d, seen, after: N.eventAccounts() }) } });
)";
    std::ofstream(dir / "settings.json") << R"({"plugins": {"Arrived": {"enabled": true}, "PageA": {"enabled": true}, "PageB": {"enabled": true}, "PageC": {"enabled": true}, "Busy": {"enabled": true}, "Stuck": {"enabled": true}, "Guard": {"enabled": true}, "Tail": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    for (const char* f : {"http.request", "http.response", "gateway.rewrite", "gateway.send"}) cinder_feature_try(f, [] { return true; });
    cinder_js_start();

    {   // the accounts when an event arrived, not when JavaScript gets it. (First: every READY below counts as an account's.)
        int ws[2]{};
        auto sent = [&](int i) { const std::string t = R"({"op":2,"d":{"token":"x"}})"; cinder_js_gateway_sent(&ws[i], 2, (const uint8_t*)t.data(), t.size()); };
        auto ready = [](const char* id) {
            const std::string f = std::string(R"({"op":0,"s":1,"t":"READY","d":{"v":9,"a":3,"user":{"id":")") + id + R"("},"session_id":"s)" + id + R"("}})";
            std::string shown;
            EventAccounts at;
            cinder_js_gateway_rewrite("READY", (const uint8_t*)f.data(), f.size(), &shown, &at);
            return at;
        };
        auto arrives = [](int n, size_t pad, auto&& meanwhile) {
            const std::string f = R"({"op":0,"s":2,"t":"BUSY_ARRIVED","d":{"n":)" + std::to_string(n) + R"(,"pad":")" + std::string(pad, 'x') + R"("}})";
            std::string shown;
            EventAccounts at;
            cinder_js_gateway_rewrite("BUSY_ARRIVED", (const uint8_t*)f.data(), f.size(), &shown, &at);
            meanwhile();
            cinder_js_gateway_event("BUSY_ARRIVED", (const uint8_t*)f.data(), f.size(), at);
        };
        sent(0);
        check(ready("100000000000000001").accounts == 1, "READY of the only account: it counts already");
        arrives(1, 0, [] {});
        arrives(2, 3'000'000, [] {});   // in slices
        arrives(3, 0, [&] { sent(1); });
        arrives(4, 0, [] {});
        check(!ready("100000000000000002").accounts, "READY of a second one: none");
        std::string seen;
        for (int i = 0; i < 100 && seen.find("[4,") == std::string::npos; i++) {
            usleep(50'000);
            seen = cinder_js_http("req:PUT /busy/arrived", "/busy/arrived", 0, R"({"a":1})", "");
        }
        check(seen.find("[1,1,") != std::string::npos && seen.find("[2,1,") != std::string::npos, "an event, also one in slices, comes with the accounts it arrived with");
        check(seen.find("[3,1,null]") != std::string::npos, "... also when they are others once JavaScript gets it");
        check(seen.find("[4,null,null]") != std::string::npos, "... and with none when somebody was signing in");
        check(seen.find("\"after\":null") != std::string::npos, "... and it is gone after the event");
        if (g_fail) std::printf("%s\n", seen.c_str());
    }
    // Each limit is passed by half.
    Went w = request("/busy/work", 0);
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
    // A page of messages: what had finished counts, and the rest follows on the JS thread, the slow one with a second try.
    auto page = [](const char* content) {
        return run(0, [&] { return cinder_js_http("res:GET /channels/:id/messages", "/channels/1/messages?limit=50", 200,
                                                  std::string(R"([{"id":"1","channel_id":"1","content":")") + content + R"("}])", ""); });
    };
    auto seen = [](const char* what) {
        for (int i = 0; i < 100; i++) {
            if (request("/busy/seen", 0).text.find(what) != std::string::npos) return true;
            usleep(50000);
        }
        return false;
    };
    w = page("once");
    check(w.text.find("\"once a\"") != std::string::npos && w.ms < 5000, "a page that is cut off keeps what the plugins before had finished");
    check(seen("\"once a b\""), "... the others follow, and the one it was cut off in gets a second try");
    w = page("always");
    check(w.text.find("\"always a\"") != std::string::npos && seen("\"once a b\",\"always a\""), "... one that is too slow again is left out, the next one still has its turn");
    // What changes on screen afterwards is told to Discord alone: a message that a plugin took out wasn't deleted.
    auto gone = [](const char* frame, bool ours) {
        cinder_gateway_set_injecting(ours);
        cinder_gateway_frame((const uint8_t*)frame, std::string(frame).size());
        cinder_gateway_set_injecting(false);
    };
    gone(R"({"t":"MESSAGE_DELETE","op":0,"d":{"id":"8","channel_id":"1"}})", true);
    gone(R"({"t":"MESSAGE_DELETE","s":9,"op":0,"d":{"id":"9","channel_id":"1"}})", false);
    check(seen("deleted 9") && !seen("deleted 8"), "a deletion from Discord comes to the plugins, one that Cinder tells Discord doesn't");
    w = event("BUSY_FOREVER", 0);
    check(w.text.empty() && w.ms >= 90 && w.ms < 5000, "and an event handler");
    w = request("/busy/work", 600);
    check(w.away && w.text.empty(), "three times the limit is the end in any case");
    w = request("/busy/work", 0);
    check(changed(w), "the plugin works on afterwards");
    // (last: cut off once more, the plugin is switched off for a while)
    w = event("READY", 0);
    check(changed(w) && w.text.find("\"later\":true") != std::string::npos, "every plugin changes READY");
    // A big READY: only what the plugin says it changed is written anew, the rest is Discord's own text (its 1.0 too).
    const std::string big = R"({"op":0,"s":2,"t":"READY","d":{"a":3,"n":1.0,"long":")" + std::string(1 << 20, 'x') + R"(","user":{"name":"%"}}})", was = "%";
    auto named = [&](const char* name) { std::string t = big; return t.replace(t.find(was), 1, name); };
    const std::string before = named("Alice");
    w = run(0, [&] { std::string shown; return cinder_js_gateway_rewrite("READY", (const uint8_t*)before.data(), before.size(), &shown); });
    check(w.text == named("Bob"), "in a big READY only what a plugin says it changed is written anew");
    // A place that a plugin added isn't in Discord's text: then the whole one is written, with everybody's changes.
    for (const char* add : {R"("add":1})", R"("add":2,"list":["old"]})"}) {
        std::string f = before;
        f.replace(f.size() - 2, 1, std::string(",") + add);
        w = run(0, [&] { std::string shown; return cinder_js_gateway_rewrite("READY", (const uint8_t*)f.data(), f.size(), &shown); });
        const std::string end = add[6] == '1' ? R"("user":{"name":"Bob"},"add":1,"added":7}})" : R"("user":{"name":"Bob"},"add":2,"list":["old","new"]}})";
        check(w.text.size() > (1 << 20) && w.text.ends_with(end), add[6] == '1' ? "a new member of READY: no plugin's change is lost" : "a new entry in one of its lists: the same");
    }
    w = run(0, [] { const std::string f = R"({"op":0,"s":2,"t":"READY","d":{"a":2}})"; std::string shown; return cinder_js_gateway_rewrite("READY", (const uint8_t*)f.data(), f.size(), &shown); });
    check(changed(w) && w.text.find("\"later\":true") != std::string::npos && w.ms >= 1900, "one that never ends is cut off, and READY keeps what the others changed");
    std::printf("%d failed\n", g_fail);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
