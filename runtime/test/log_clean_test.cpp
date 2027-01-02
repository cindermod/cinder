// core/log_clean.h: what is taken out of every line of the log (test/log_cases.json), and of a route.
#include "core/log_clean.h"
#include <fstream>
#include <stdexcept>
#include <vector>
#include "json.hpp"

static int bad = 0, total = 0;
static void check(const std::string& got, const std::string& want) {
    total++;
    if (got == want) return;
    bad++;
    printf("FAIL\n    got  %s\n    want %s\n", got.c_str(), want.c_str());
}
static std::string clean(const std::string& s, bool ids = false) {
    std::vector<char> b(s.begin(), s.end());   // exactly as long as the text, for the sanitizers
    b.push_back('#');
    size_t n = cinder_log_clean(b.data(), s.size(), ids);
    if (n > s.size() || b[s.size()] != '#') { bad++; printf("FAIL: wrote past the end of %s\n", s.c_str()); }
    return std::string(b.data(), n);
}

static std::string clean_home(const std::string& s, const std::string& home) {
    std::vector<char> b(s.begin(), s.end());
    b.push_back('#');
    size_t n = cinder_log_clean_home(b.data(), s.size(), home);
    if (n > s.size() || b[s.size()] != '#') { bad++; printf("FAIL: wrote past the end of %s\n", s.c_str()); }
    return clean(std::string(b.data(), n));
}

int main() {
    // The user's own home folder: the same lines as in launcher/tests/test_launcher.py, for the launcher and the installer.
    for (const auto& [home, shown] : std::vector<std::pair<std::string, std::string>>{{"/home/some one", "/home/~"}, {"/home/one", "/home/~"},   // private-check: ok, made up
             {"/var/home/some one", "/var/home/~"}, {"/srv/people/some one", "~"}, {"/root", "~"}, {"/home/some one/", "/home/~"},   // private-check: ok, made up
             {"/srv/s\u00f6me \u00f6ne", "~"}, {"/srv/a!b&c [x] (y)+*?.^${1,2}|\\z\\1", "~"}}) {
        std::string at = home.back() == '/' ? home.substr(0, home.size() - 1) : home;
        for (const auto& [in, out] : std::vector<std::pair<std::string, std::string>>{{"saved " + at + "/x.log", "saved " + shown + "/x.log"}, {"in " + at, "in " + shown},
                 {"open(\"" + at + "\"): no", "open(\"" + shown + "\"): no"}, {at + "/a:" + at + at + "/b", shown + "/a:" + shown + shown + "/b"}, {"nothing of it", "nothing of it"}}) {
            check(clean_home(in, home), out);
            for (size_t k = 0; k <= in.size(); k++) clean_home(in.substr(0, k), home), clean_home(in.substr(k), home);
        }
    }
    for (const auto& [home, line] : std::vector<std::pair<std::string, std::string>>{{"/root", "/rootfs/x"}, {"/", "/usr/bin/x"}, {"", "/usr/bin/x"}, {"some", "some thing"}})
        check(clean_home(line, home), line);
    std::ifstream f("test/log_cases.json");
    size_t cases = 0;
    for (const auto& c : nlohmann::json::parse(f)) {
        const std::string in = c["in"], out = c["out"];
        check(clean(in), out);
        for (size_t k = 0; k <= in.size(); k++) {   // a line that was cut off, or that begins in the middle
            clean(in.substr(0, k));
            clean(in.substr(k));
        }
        cases++;
    }
    check(cases > 30 ? "all cases" : "too few cases", "all cases");
    check(clean("message 1234567890123456789 https://123456789012345678.site.example/x", true), "message 1234567890123456789 https://123456789012345678.site.example");
    check(clean(""), "");
    // exceptions
    check(cinder_error_kind(std::runtime_error("[json.exception.parse_error.101] parse error; last read: 'SECRET'")), "[json.exception.parse_error.101]");
    check(cinder_error_kind(std::runtime_error("SECRET")), "another error");
    check(cinder_error_kind(std::system_error(std::make_error_code(std::errc::permission_denied), "C:\\SECRET")).substr(0, 14), "error generic ");
    // errors of JavaScript: the kind and the place, never a text somebody wrote
    auto ours = [](const std::string& f) { return f == "js/cinder.js" || f == "plugins/x/index.js"; };
    check(cinder_js_error("TypeError", "    at start (plugins/x/index.js:12:3)\n    at <anonymous> (js/cinder.js:9)\n", ours), "TypeError at plugins/x/index.js:12:3 at js/cinder.js:9");
    check(cinder_js_error("SECRET", "    at SECRET (user:C:/Users/SECRET/SECRET.js:4:1)\n    at js/cinder.js:7:2\n", ours), "Error at a plugin's file:4:1 at js/cinder.js:7:2");   // private-check: ok, made up
    check(cinder_js_error("SyntaxError", "SECRET\nSECRET: hello SECRET:1:2\n    at js/SECRET.js:3", ours), "SyntaxError at a plugin's file:1:2 at a plugin's file:3");
    check(cinder_js_error("TypeError", "    at start (user plugin 1 of 2:12:3)\n    at user plugin 1 of 2, file 3:4\n", ours), "TypeError at a plugin's file:12:3 at a plugin's file:4");
    check(cinder_js_error("", "", ours), "Error");
    std::string deep;
    for (int i = 0; i < 100; i++) deep += "    at a (js/cinder.js:1:1)\n";
    check(std::to_string(cinder_js_error("RangeError", deep, ours).size() < 200), "1");
    // routes
    check(cinder_log_route("/channels/123/messages/456?content=SECRET"), "/channels/:id/messages/:id");
    check(cinder_log_route("GET /guilds/1/messages/search?content=/SECRET"), "GET /guilds/:id/messages/search");
    check(cinder_log_route("/invites/secret"), "/invites/:code");
    check(cinder_log_route("POST /webhooks/123/SECRETtoken_1/messages/@original"), "POST /webhooks/:id/:code/messages/@original");
    check(cinder_log_route("/channels/1/messages/2/reactions/secret:3/@me"), "/channels/:id/messages/:id/reactions/:code/@me");
    check(cinder_log_route("PUT /channels/:id/messages/:id"), "PUT /channels/:id/messages/:id");
    check(cinder_log_route("/users/@me/settings-proto/1"), "/users/@me/settings-proto/:id");
    check(cinder_log_route("SECRET"), "(no route)");
    // what a log begins with
    std::ifstream starts("test/log_starts.json");
    size_t begun = 0;
    for (const auto& c : nlohmann::json::parse(starts)) {
        const char* names[] = {"empty", "now", "older", "foreign"};
        check(c["log"].get<std::string>() + " " + c["text"].get<std::string>() + names[(int)cinder_log_start(c["log"].get<std::string>(), c["text"].get<std::string>())],
              c["log"].get<std::string>() + " " + c["text"].get<std::string>() + c["is"].get<std::string>());
        begun++;
    }
    check(begun > 25 ? "all starts" : "too few starts", "all starts");
    size_t logs = 0;
    cinder_logs([&](const std::string& name) { logs += name == "cindercore.log" || name == "vpcore.log" || name == "ptb/launcher.log.1" || name == "install.log"; });
    check(std::to_string(logs), "4");
    printf("%d/%d\n", total - bad, total);
    return bad != 0;
}
