// core/js.cpp's calls from Phoenix's threads, with the whole runtime linked in (test/js_native_test.sh) and user
// plugins of its own: the message menu asks only the plugins that run, one that is stuck doesn't take the
// others' items; and while a plugin's job never ends, clicks and menus wait a moment and go on without the
// plugins, the job is cut off long before its 5 s, and a request still gets its protecting plugin's check.
#include "core/context_menu.h"
#include "core/js.h"
#include "core/settings.h"
#include "plugins/messageLogger/logger.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <string>
#include <unistd.h>
#include <vector>

bool cinder_js_channel_click(uint64_t channel_id, int clicks);   // core/js.cpp
bool cinder_js_author_color(uint64_t message_id, const std::string& name, bool colored, int32_t* rgb);
bool cinder_js_typing_several_names(const std::string& text, std::string& out);
void cinder_js_menu_action(const std::string& plugin, const std::string& id);
std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b, bool* busy);

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static double ms_of(clockid_t which) {
    timespec t{};
    clock_gettime(which, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}
template <class Fn> static double wall(Fn&& fn) { double t = ms_of(CLOCK_MONOTONIC); fn(); return ms_of(CLOCK_MONOTONIC) - t; }
template <class Fn> static double cpu(Fn&& fn) { double t = ms_of(CLOCK_THREAD_CPUTIME_ID); fn(); return ms_of(CLOCK_THREAD_CPUTIME_ID) - t; }

static std::string items(uint64_t message) {
    std::string out;
    for (const MenuItem& m : context_menu_message_items(message)) out += (out.empty() ? "" : " ") + m.id;
    return out;
}

static const char* const kPlugins[][2] = {
    {"First.js", R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "First", description: "", authors: [],
    contextMenus: { message: (c, { message }) => { c.push({ type: "MenuItem", props: { id: "first", label: "First" } }); message.content = "changed"; },
        "user-context": c => { c.push({ type: "MenuItem", props: { id: "nav", label: "Nav" } }); } } });)"},
    {"Off.js", R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Off", description: "", authors: [],
    contextMenus: { message: c => { c.push({ type: "MenuItem", props: { id: "off", label: "Off" } }); } } });)"},
    // Never ends in the menu of message 13, and in its item's action.
    {"Stuck.js", R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Stuck", description: "", authors: [],
    contextMenus: { message: (c, { message }) => { while (message.id === "13");
        c.push({ type: "MenuItem", props: { id: "stuck", label: "Stuck", action: () => { while (true); } } }); } } });)"},
    {"Zlast.js", R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Zlast", description: "", authors: [],
    contextMenus: { message: (c, { message }) => { c.push({ type: "MenuItem", props: { id: message.content === "changed" ? "bad" : "last", label: "Last" } }); } } });)"},
    {"Guard.js", R"(import definePlugin from "@utils/types";
export default definePlugin({ name: "Guard", description: "", authors: [], protects: ["your messages"],
    httpRequest: { "POST /channels/:id/messages": b => ({ ...b, content: "checked" }) } });)"},
    // Its start() needs longer than it gets at first (3 s), and more than a second when it is tried again.
    {"Slow.js", R"(import definePlugin from "@utils/types";
let starts = 0;
export default definePlugin({ name: "Slow", description: "", authors: [], protects: ["typing"],
    start() { const again = ++starts > 1, t = Date.now(); while (!again || Date.now() - t < 1500); },
    contextMenus: { "guild-context": c => { c.push({ type: "MenuItem", props: { id: "slow", label: "Slow" } }); } } });)"},
    // Leaves work behind each time Discord asks it something while it paints.
    {"Painter.js", R"(import definePlugin from "@utils/types";
const later = () => { Promise.resolve().then(() => { const t = Date.now(); while (Date.now() - t < 15); }); };
export default definePlugin({ name: "Painter", description: "", authors: [],
    userColor() { later(); return "#010203"; },
    typingSeveralNames() { later(); return [{ name: "Alice", color: "#010203" }, { name: "Bob" }]; } });)"},
};

int main(int argc, char** argv) {
    setvbuf(stdout, nullptr, _IONBF, 0);
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];
    std::filesystem::create_directories(dir / "userplugins");
    std::filesystem::create_directories(dir / "empty");
    for (const auto& [file, text] : kPlugins) std::ofstream(dir / "userplugins" / file) << text;
    std::ofstream(dir / "settings.json") << R"({"plugins":{"First":{"enabled":true},"Stuck":{"enabled":true},"Zlast":{"enabled":true},
        "Guard":{"enabled":true},"Slow":{"enabled":true},"Painter":{"enabled":true},"MessageLogger":{"enabled":true}}})";
    setenv("CINDER_JS_DIR", (dir / "empty").c_str(), 1);   // development: user plugins run without being asked about
    cinder_settings_init(dir / "settings.json");
    msglog_open(dir / "msglog.jsonl");
    CHECK(cinder_js_init(dir / "userplugins"));
    CHECK(context_menu_message_items(1).empty());   // (before the plugins have started)
    cinder_js_start();

    // ---- a protecting plugin's second start has its whole time, though Discord waits meanwhile
    bool busy = false;
    for (int i = 0; i < 20; i++) { cinder_js_channel_click(1, 1); usleep(100000); }
    CHECK(cinder_js_nav_menu("guild-context", 1, 0, &busy).find("\"slow\"") != std::string::npos);

    // ---- the message menu
    CHECK(items(2) == "first stuck last");
    CHECK(items(13) == "first last");   // the one that is stuck there only loses its own

    // ---- painting: what a plugin left behind waits for the JS thread
    const std::string frame = R"({"t":"MESSAGE_CREATE","s":1,"op":0,"d":{"id":"5","type":0,"channel_id":"6","guild_id":"7","content":"hi","author":{"id":"8","username":"a"}}})";
    msglog_on_event("MESSAGE_CREATE", (const uint8_t*)frame.data(), frame.size());
    usleep(300000);
    int32_t rgb = 0;
    bool answered = false;
    double took = cpu([&] { answered = cinder_js_author_color(5, "Alice", false, &rgb); });
    CHECK(answered && rgb == 0x010203);
    CHECK(took < 5);
    usleep(300000);
    std::string names;
    took = cpu([&] { answered = cinder_js_typing_several_names("Alice, Bob and 2 others", names); });
    CHECK(answered && names == "5,66051,3,-1");
    CHECK(took < 5);
    usleep(300000);

    // ---- a job that never ends
    double began = ms_of(CLOCK_MONOTONIC);
    cinder_js_menu_action("Stuck", "stuck");
    usleep(100000);
    std::vector<double> waits;
    bool prevented = true;
    waits.push_back(wall([&] { prevented = cinder_js_channel_click(1, 1); }));
    CHECK(!prevented);
    waits.push_back(wall([&] { CHECK(items(3).empty()); }));
    waits.push_back(wall([&] { CHECK(cinder_js_nav_menu("user-context", 1, 0, &busy).empty()); }));
    CHECK(busy);
    printf("clicks and menus waited %.0f, %.0f and %.0f ms\n", waits[0], waits[1], waits[2]);
    CHECK(waits[0] >= 100 && waits[0] < 600);
    CHECK(waits[1] < 100 && waits[2] < 100);   // (it gave up a moment ago)
    // A request waits until the job is cut off, and isn't let through unchecked.
    std::string sent;
    cinder_js_http("req:POST /channels/:id/messages", "/channels/1/messages", 0, R"({"content":"hello"})").swap(sent);
    double all = ms_of(CLOCK_MONOTONIC) - began;
    printf("the job was cut off within %.0f ms\n", all);
    CHECK(sent.find("checked") != std::string::npos);
    CHECK(all >= 900 && all < 3000);
    usleep(50000);
    CHECK(items(3) == "first stuck last");   // the menu nobody answered for was not kept as an empty one
    CHECK(cinder_js_nav_menu("user-context", 1, 0, &busy).find("\"nav\"") != std::string::npos);
    CHECK(!busy);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    fflush(stdout);
    _exit(g_failed ? 1 : 0);   // (the JS thread runs on)
}
