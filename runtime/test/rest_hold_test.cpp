// core/rest_hold.h: which REST requests wait for the plugins' start. Run from runtime/:
//   test\rest_hold_test.cmd (MSVC) or sh test/rest_hold_test.sh (Linux, macOS)
#include "core/rest_hold.h"
#include <cstdio>
#include <fstream>
#include <set>
#include <sstream>
#include <string>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    std::set<std::string> on;
    auto enabled = [&](const char* n) { return on.count(n) > 0; };
    // SilentTyping off: typing goes at once, like everything else
    CHECK(rest_hold_for("POST /channels/:id/typing", enabled) == nullptr);
    on.insert("SilentTyping");
    CHECK(std::string(rest_hold_for("POST /channels/:id/typing", enabled)) == "SilentTyping");
    // never the login, /gateway, messages, read receipts or a typing route of another method
    for (const char* r : {"POST /auth/login", "GET /gateway", "GET /users/@me", "POST /channels/:id/messages",
                          "POST /channels/:id/messages/:id/ack", "POST /read-states/ack-bulk", "GET /channels/:id/typing"})
        CHECK(rest_hold_for(r, enabled) == nullptr);
    // the list matches the plugin: each route is one its plugin blocks, and the plugin protects something
    for (const RestHold& h : kRestHolds) {
        std::string name = h.plugin;
        std::string dir = std::string(1, (char)(name[0] - 'A' + 'a')) + name.substr(1);
        std::ifstream f("plugins/" + dir + "/index.tsx");
        std::stringstream ss;
        ss << f.rdbuf();
        std::string src = ss.str();
        CHECK(!src.empty());
        CHECK(src.find("protects:") != std::string::npos);
        CHECK(src.find(std::string("\"") + h.route + "\"") != std::string::npos);
    }
    std::printf(g_fail ? "rest_hold_test: %d of %d checks failed\n" : "rest_hold_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
