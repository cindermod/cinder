// A command's file is only for its run (js/cinder.js "run", core/js.cpp js_turn), through the real runtime with a plugin of the
// test's own: an old run that waits in a native await goes on right after a new one was cut off for taking too long, or while
// the new one is inside a native function that comes back into JavaScript. It must find nothing, and the new one its own file.
// Code whose run isn't known finds a file only while one account has signed in since the start (core/only_account.h): never
// again after another one, also when JavaScript heard nothing of that one.
// Run: sh test/js_turn_test.sh (Linux, after the runtime build)
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <unistd.h>
#include "core/features.h"
#include "core/gateway_events.h"
#include "core/js.h"
#include "core/plugins.h"
#include "core/settings.h"

static int g_fail = 0;
static void check(const char* what, const std::string& got, const char* want) {
    const bool ok = got.find(want) != std::string::npos;
    std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) std::printf("      want %s\n      got  %s\n", want, got.c_str());
    g_fail += !ok;
}
static std::string request(const char* route) { return cinder_js_http(std::string("req:PUT ") + route, route, 0, R"({"a":1})", ""); }
// Comes back into JavaScript from inside it, as a native function of Phoenix's could.
static char g_ws[8];
static void signs_in(int ws, const char* id, bool heard) {   // heard: JavaScript hears of it too
    const std::string login = R"({"op":2,"d":{"token":"x"}})";
    cinder_js_gateway_sent(&g_ws[ws], 2, (const uint8_t*)login.data(), login.size());
    const std::string f = std::string(R"({"op":0,"s":1,"t":"READY","d":{"v":9,"user":{"id":")") + id + R"(","username":"me"},"guilds":[],"session_id":"s)" + std::to_string(ws) + R"("}})";
    std::string shown;
    EventAccounts at;
    cinder_js_gateway_rewrite("READY", (const uint8_t*)f.data(), f.size(), &shown, &at);
    if (!heard) return;
    cinder_js_gateway_event("READY", (const uint8_t*)f.data(), f.size(), at);
    for (int i = 0; i < 200 && request("/turn/files").find(std::string("\"login\":\"") + id) == std::string::npos; i++) usleep(20'000);
}
static NativeHelper g_inside{"Turn", "inside", [](const nlohmann::json&) { request("/turn/nothing"); return nlohmann::json(true); }, true};

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];   // new and empty: test/js_turn_test.sh makes it
    std::filesystem::create_directory(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "Turn.js") << R"(import { addUpload, UploadAttachmentStore } from "cinder/stores";
import definePlugin from "@utils/types";
const C = globalThis.__cinder, N = globalThis.__native;
const names = () => UploadAttachmentStore.getUploads("9", 5).map(u => u.filename);
let old = [], own = [], after = [];
function begin(name, then) {
    old = []; own = []; after = [];
    let wake;
    const gate = new Promise(r => { wake = r; });
    (async () => { await gate; old.push(names()); Promise.resolve().then(() => old.push(names())); })();
    const run = {};
    C.runIn(run, "Turn", () => {
        addUpload("9", "file", 5, { filename: name }, run);
        Promise.resolve().then(() => { own.push(names()); wake(); then(); own.push(names()); });
    });
}
export default definePlugin({ name: "Turn", description: "d", authors: [], enabledByDefault: true, httpRequest: {
    "PUT /turn/plain": () => { begin("plain.png", () => { }); },
    "PUT /turn/cut": () => { begin("cut.png", () => { for (;;); }); },
    "PUT /turn/inside": () => { begin("inside.png", () => { N.nativeCall("Turn", "inside", "[]"); after = [...old]; }); },
    "PUT /turn/nothing": () => { },
    "PUT /turn/keep": () => { addUpload("9", "file", 5, { filename: "kept.png" }, {}); },
    "PUT /turn/files": d => ({ ...d, files: names(), login: C.currentLogin()?.id ?? null, only: N.onlyAccount() }),
    "PUT /turn/seen": d => ({ ...d, old, own, after, run: C.currentRun() }) } });
)";
    std::ofstream(dir / "settings.json") << R"({"plugins": {"Turn": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    for (const char* f : {"http.request", "http.response"}) cinder_feature_try(f, [] { return true; });
    cinder_js_start();

    request("/turn/plain");
    check("the new run ends: it finds its file, the old one nothing", request("/turn/seen"), R"("old":[[],[]],"own":[["plain.png"],["plain.png"]],"after":[],"run":null)");
    request("/turn/cut");
    check("the new run is cut off: the old one, next in the same round of jobs, finds nothing", request("/turn/seen"), R"("old":[[],[]],"own":[["cut.png"]],"after":[],"run":null)");
    request("/turn/inside");
    check("JavaScript inside the new run: the old one goes on there and finds nothing, the new one still its file", request("/turn/seen"), R"("old":[[],[]],"own":[["inside.png"],["inside.png"]],"after":[[],[]],"run":null)");

    signs_in(0, "100000000000000001", true);
    request("/turn/keep");
    check("one account since the start: code whose run isn't known finds the file", request("/turn/files"), R"("files":["kept.png"],"login":"100000000000000001","only":true)");
    signs_in(1, "100000000000000002", false);
    check("another one signed in and JavaScript didn't hear of it: nothing", request("/turn/files"), R"("files":[],"login":"100000000000000001","only":false)");
    cinder_js_gateway_closed(&g_ws[1]);
    signs_in(2, "100000000000000001", true);
    request("/turn/keep");
    check("... and never again, also once it is gone and the first one signs in", request("/turn/files"), R"("files":[],"login":"100000000000000001","only":false)");

    std::printf(g_fail ? "FAILED\n" : "PASS\n");
    std::fflush(stdout);
    std::_Exit(g_fail != 0);
}
