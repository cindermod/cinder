// The plugins folder is taken away and comes back while Discord runs, as git or a sync tool does it: what is added to it
// afterwards is noticed (core/js.cpp watch_again), through the real runtime with plugins of the test's own.
// Run: sh test/js_folder_test.sh (Linux, after the runtime build)
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <unistd.h>
#include "core/features.h"
#include "core/js.h"
#include "core/settings.h"

static int g_fail = 0;
static void check(bool ok, const char* what) {
    std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    g_fail += !ok;
}
// Whether the plugin in this file comes to run: it answers a request of its own.
static bool runs(const std::string& name) {
    const std::string route = "/folder/" + name;
    for (int i = 0; i < 100; i++) {
        if (cinder_js_http("req:PUT " + route, route, 0, R"({"a":1})", "").find("\"here\":true") != std::string::npos) return true;
        usleep(100000);
    }
    return false;
}
static void add(const std::filesystem::path& in, const std::string& name) {
    std::ofstream(in / (name + ".js")) << "import definePlugin from \"@utils/types\";\nexport default definePlugin({ name: \"" + name +
        "\", description: \"d\", authors: [], httpRequest: { \"PUT /folder/" + name + "\": d => ({ ...d, here: true }) } });\n";
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1], in = dir / "userplugins", away = dir / "away";   // new and empty: test/js_folder_test.sh makes it
    std::filesystem::create_directory(in);
    add(in, "one");
    std::ofstream(dir / "settings.json") << R"({"plugins": {"one": {"enabled": true}, "two": {"enabled": true}, "three": {"enabled": true}, "four": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(in)) { std::printf("FAIL  JavaScript didn't start\n"); return 1; }
    cinder_feature_try("http.request", [] { return true; });
    cinder_js_start();
    check(runs("one"), "a plugin that was there at the start");
    add(in, "two");
    check(runs("two"), "one that is added");
    for (const char* name : {"three", "four"}) {
        std::filesystem::rename(in, away);
        sleep(2);
        std::filesystem::rename(away, in);
        sleep(4);   // (the look at the folder that is back is over by then)
        add(in, name);
        check(runs(name), name[0] == 't' ? "the folder was away: one that is added afterwards" : "... a second time");
    }
    std::printf("%d failed\n", g_fail);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
