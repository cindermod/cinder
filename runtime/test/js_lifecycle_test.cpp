// What becomes of a plugin whose start() or stop() never ends, and of a switch that changes while the plugins start, through the
// real runtime with plugins of the test's own (js/cinder.js "where a plugin is between off and on", core/js.cpp).
// Run: sh test/js_lifecycle_test.sh (Linux, after the runtime build)
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <unistd.h>
#include "core/features.h"
#include "core/js.h"
#include "core/plugins.h"
#include "core/settings.h"

static int g_fail = 0;
static void check(bool ok, const char* what) {
    std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    g_fail += !ok;
}
// What the plugins did so far, "Early start,Hang start,".
static std::string did() {
    for (int i = 0; i < 400; i++) {   // (JavaScript can be busy for some seconds)
        const std::string t = cinder_js_http("req:PUT /life/log", "/life/log", 0, R"({"a":1})", "");
        if (const size_t at = t.find("\"log\":\""); at != std::string::npos) return t.substr(at + 7, t.find('"', at + 7) - at - 7);
        usleep(50000);
    }
    return "";
}
static int count(const std::string& all, const char* what) {
    int n = 0;
    for (size_t at = 0; (at = all.find(what, at)) != std::string::npos; at++) n++;
    return n;
}
static bool comes(const char* what) {
    for (int i = 0; i < 300; i++) {
        if (count(did(), what)) return true;
        usleep(50000);
    }
    return false;
}
static std::string state_of(const char* name) {
    for (const PluginDef& p : cinder_plugins()) if (!p.gone && !strcmp(p.name, name)) return p.state ? p.state : "";
    return "(not there)";
}
static void write(const std::filesystem::path& to, const std::string& name, const std::string& body) {
    std::ofstream(to) << "import definePlugin from \"@utils/types\";\nimport { Settings } from \"@api/Settings\";\n"
        "const did = globalThis.did ??= [], forever = () => { for (;;); };\nexport default definePlugin({ name: \"" + name + "\", description: \"d\", authors: [], " + body + " });\n";
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1], in = dir / "userplugins";   // new and empty: test/js_lifecycle_test.sh makes it
    std::filesystem::create_directory(in);
    write(in / "A.js", "Log", R"(httpRequest: { "PUT /life/log": d => ({ ...d, log: did.join("") }) })");
    write(in / "B.js", "Early", R"(start() { did.push("Early start,"); }, stop() { did.push("Early stop,"); })");
    write(in / "C.js", "Hang", R"(start() { did.push("Hang start,"); forever(); }, stop() { did.push("Hang stop,"); })");
    write(in / "D.js", "Swap", R"(start() { did.push("Swap start 1,"); }, stop() { did.push("Swap stop 1,"); forever(); })");
    write(in / "E.js", "Gone", R"(start() { did.push("Gone start,"); }, stop() { did.push("Gone stop,"); forever(); })");
    write(in / "F.js", "Last", R"(start() { did.push("Last start,"); Settings.plugins.Early.enabled = false; })");
    std::ofstream(dir / "settings.json") << R"({"plugins": {"Log": {"enabled": true}, "Early": {"enabled": true}, "Hang": {"enabled": true}, "Swap": {"enabled": true}, "Gone": {"enabled": true}, "Last": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(in)) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    cinder_feature_try("http.request", [] { return true; });
    cinder_js_start();

    check(comes("Early stop"), "switched off while the plugins behind it still started: it stops");
    check(comes("Hang stop"), "a start() that never ends: undone");
    for (int i = 0; i < 100 && state_of("Hang").empty(); i++) usleep(50000);
    check(state_of("Hang") == "Not running: it couldn't start in time. Switch it off and on to try again", "... and its page says so");
    cinder_setting_set_bool("Early", "enabled", true);
    check(comes("Early stop,Hang stop,Early start") || comes("Hang stop,Early stop,Early start"), "another switch works as before");
    check(count(did(), "Hang start") == 1, "... and doesn't start the stuck one again");
    cinder_setting_set_bool("Hang", "enabled", false);
    cinder_setting_set_bool("Hang", "enabled", true);
    for (int i = 0; i < 300 && count(did(), "Hang start") < 2; i++) usleep(50000);
    check(count(did(), "Hang start") == 2, "off and on at once: tried again");
    cinder_setting_set_bool("Hang", "enabled", false);
    for (int i = 0; i < 300 && !state_of("Hang").empty(); i++) usleep(50000);
    check(state_of("Hang").empty(), "... switched off, its page says nothing more");

    write(in / "D.js", "Swap", R"(start() { did.push("Swap start 2,"); })");
    check(comes("Swap start 2"), "a newer file whose old stop() never ends: the new one runs");
    check(count(did(), "Swap stop 1") == 1 && count(did(), "Swap start 1") == 1, "... and the old one is done with");
    std::filesystem::remove(in / "E.js");
    check(comes("Gone stop"), "a file is taken away, and its stop() never ends");
    for (int i = 0; i < 300 && state_of("Gone") != "(not there)"; i++) usleep(50000);
    sleep(2);
    check(state_of("Gone") == "(not there)" && count(did(), "Gone start") == 1, "... it is gone, and doesn't start again");
    std::printf("%d failed\n", g_fail);
    if (g_fail) std::printf("%s\n", did().c_str());
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
