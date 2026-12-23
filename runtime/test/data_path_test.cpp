// The way of an event and of an answer through the real core/js.cpp, js/cinder.js and MessageLogger, with
// made-up data and no Discord: what Phoenix gets, and that what comes next finds what came before. Links the
// objects of a finished Linux build. Run from runtime/: sh test/data_path_test.sh
#include "core/context_menu.h"
#include "core/gateway_events.h"
#include "core/js.h"
#include "core/settings.h"
#include "json.hpp"
#include "plugins/messageLogger/logger.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <unistd.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif

static int fails = 0, total = 0;
static void ok(const char* name, bool pass, const std::string& got = "") {
    total++;
    if (!pass) fails++;
    printf("%s %s%s%s\n", pass ? "PASS" : "FAIL", name, pass || got.empty() ? "" : ": ", pass ? "" : got.substr(0, 300).c_str());
}
static std::string swap(std::string s, const std::string& a, const std::string& b) { size_t i = s.find(a); return i == std::string::npos ? s : s.replace(i, a.size(), b); }
static std::string frame(const std::string& f) {
    const std::string* r = cinder_gateway_frame((const uint8_t*)f.data(), f.size());
    return r ? *r : std::string();
}
static std::string message(uint64_t id, const char* text) {
    return R"({"id":")" + std::to_string(id) + R"(","channel_id":"7","content":")" + text + R"(","type":0,"timestamp":"2026-01-01T10:00:00+00:00","author":{"id":"2","username":"alice"},"attachments":[],"embeds":[],"mentions":[]})";
}
static double rss_mb() {
    long pages = 0, resident = 0;
    std::ifstream("/proc/self/statm") >> pages >> resident;
    return (double)resident * (double)sysconf(_SC_PAGESIZE) / 1e6;
}
#ifdef __SANITIZE_ADDRESS__
static constexpr size_t kMoreReady = 1000000;   // (many times slower)
#else
static constexpr size_t kMoreReady = 9000000;
#endif
static const std::string kPage = "res:GET /channels/:id/messages";
static std::string page(const std::string& body) { return cinder_js_http(kPage, "/channels/7/messages?limit=50", 200, body); }

bool cinder_js_message_author_name(uint64_t message_id, const std::string& name, std::string& out);   // core/js.cpp

// A plugin of the test's own in the place of a built-in one (CINDER_JS_DIR), and its next version.
static void plugin(const std::filesystem::path& dir, const std::string& fields, bool reload = true) {
    std::filesystem::create_directories(dir / "out/gen/plugins/iLoveSpam");
    std::ofstream(dir / "out/gen/plugins/iLoveSpam/index.js") << R"(import definePlugin from "@utils/types";
        let seen = "";
        export default definePlugin({ name: "iLoveSpam", description: "", authors: [], messageAuthorName: () => seen, )" << fields << " });";
    static int times = 0;
    const auto list = dir / "out/gen/.reload";
    if (!reload) return;
    std::ofstream(list) << "iLoveSpam\n";
    std::filesystem::last_write_time(list, std::filesystem::file_time_type::clock::now() + std::chrono::seconds(5 * ++times));
}
// Whether fn says yes within ten seconds.
template <class Fn>
static bool soon(Fn&& fn) {
    for (int i = 0; i < 20000; i++) { if (fn()) return true; usleep(500); }
    return false;
}

int main(int, char** argv) {
    const std::filesystem::path dir = argv[1];
    std::ofstream(dir / "settings.json") << R"({"plugins":{"MessageLogger":{"enabled":true},"FakeNitro":{"enabled":true},"Translate":{"enabled":true},"iLoveSpam":{"enabled":true}}})";
    cinder_settings_init(dir / "settings.json");
    setenv("CINDER_JS_DIR", argv[1], 1);
    plugin(dir, R"(httpWatch: { "GET /channels/:id/messages"(b) { if (b[0].id === "5001") seen += "page "; } }, flux: { MESSAGE_CREATE() { seen += "event "; } })", false);
    msglog_open(dir / "msglog.jsonl");
    if (!cinder_js_init(dir / "userplugins")) { printf("FAIL: JavaScript did not start\n"); return 1; }
    cinder_js_start();

    std::string ready = R"({"t":"READY","s":1,"op":0,"d":{"v":9,"user":{"id":"1","username":"me","premium_type":0},"auth_token":"made-up.TOKEN","resume_gateway_url":"wss://a","guilds":[)";
    while (ready.size() < 3000000) ready += R"({"id":"5","n":1.50,"channels":[{"id":"70","type":0,"name":"a \"b\" ]}"}],"roles":[]},)";
    ready.back() = ']';
    ready += R"(,"relationships":[],"private_channels":[],"users":[],"last":null}})";
#ifdef __GLIBC__
    malloc_trim(0);
#endif
    [[maybe_unused]] const double before = rss_mb();
    std::string got = frame(ready);
    ok("READY: FakeNitro's one field, and the rest byte for byte", got == swap(ready, "\"premium_type\":0", "\"premium_type\":2"), got);

    // READY is still on its way through the plugins, so JavaScript is busy. The page goes to Phoenix at once, and an
    // edit or delete that comes right after it finds its messages.
    std::string many = "[" + message(1000, "an old message");
    for (uint64_t i = 1001; i < 1050; i++) many += "," + message(i, "another one");
    ok("a page: as it came", page(many + "]").empty());
    got = frame(R"({"t":"MESSAGE_DELETE","s":2,"op":0,"d":{"id":"1000","channel_id":"7"}})");
    ok("... a message of it is deleted right away: it stays", got.find("MESSAGE_UPDATE") != std::string::npos && got.find("an") != std::string::npos, got);
    ok("a failed request brings none", (cinder_js_http(kPage, "/channels/7/messages", 403, "[" + message(2000, "x") + "]"), !msglog_menu_state("2000").cached));

    // Without MessageLogger the menu asks the message store.
    cinder_setting_set("MessageLogger", "enabled", false);
    size_t found = 0;
    for (uint64_t id = 3000; id < 3020; id++) {
        page("[" + message(id, "a text to translate") + "]");
        found += !context_menu_message_items(id).empty();
    }
    ok("a menu opened right after a page knows its messages, each time", found == 20, std::to_string(found));
    ok("... and one that never came isn't known", context_menu_message_items(4000).empty());
#if defined(__GLIBC__) && !defined(__SANITIZE_ADDRESS__)
    double more = 0;
    for (int i = 0; i < 100 && (more = rss_mb() - before) > 12; i++) usleep(50000);
    ok("the memory READY was read with is given back", more <= 12, std::to_string(more) + " MB more");
    printf("     %.1f MB more than before a READY of %.1f MB\n", more, (double)ready.size() / 1e6);
#endif

    // Phoenix draws a page while JavaScript is busy with READY and has a message of the gateway's to come: the page
    // doesn't wait for all of that, and its author is asked about once it is known ("\x01": not known).
    std::string again = swap(ready, "\"s\":1", "\"s\":3"), name;
    const size_t guild = again.find("{\"id\":\"5\""), first = again.find("},{\"id\":\"5\"") + 2 - guild;
    std::string more_guilds;
    while (more_guilds.size() < kMoreReady) more_guilds.append(again, guild, first);
    again.insert(guild, more_guilds);
    frame(again);
    frame(R"({"t":"MESSAGE_CREATE","s":4,"op":0,"d":)" + message(5000, "x") + "}");
    page("[" + message(5001, "x") + "]");
    ok("the author of a message just loaded is known when a plugin is asked",
       soon([&] { return cinder_js_message_author_name(5001, "alice", name); }) && name.find("page") != std::string::npos, name);
    ok("... and it didn't wait for all of READY", soon([&] { return cinder_js_message_author_name(5001, "alice", name) && name.find("event") != std::string::npos; }) && name == "page event ", name);

    // A plugin that is loaded again (dev_reload) may look only where it changed the answer before, or the other way round.
    auto http = [] { return cinder_js_http("res:GET /test", "/test", 200, "{}"); };
    auto looked = [&](const char* as) { return (cinder_js_message_author_name(5001, "alice", name) && name == as) || (http(), false); };
    plugin(dir, R"(httpWatch: { "GET /test"() { seen = "looked"; } })");
    ok("loaded again, it looks at an answer", soon([&] { return looked("looked"); }), name);
    plugin(dir, R"(httpResponse: { "GET /test"() { return { v: 2 }; } })");
    ok("... then changes it", soon([&] { return http() == R"({"v":2})"; }));
    plugin(dir, R"(httpWatch: { "GET /test"() { seen = "looked again"; } })");
    ok("... then only looks", soon([&] { return looked("looked again"); }) && http().empty(), name);
    printf("%d/%d passed\n", total - fails, total);
    fflush(stdout);
    _exit(fails ? 1 : 0);   // (the JS thread runs on: no destructors)
}
