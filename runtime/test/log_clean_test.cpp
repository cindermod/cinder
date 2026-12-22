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

int main() {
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
    check(cinder_error_text(std::runtime_error("[json.exception.parse_error.101] parse error; last read: 'SECRET'")), "[json.exception.parse_error.101]");
    check(cinder_error_text(std::runtime_error("no more threads")), "no more threads");
    // routes
    check(cinder_log_route("/channels/123/messages/456?content=SECRET"), "/channels/:id/messages/:id");
    check(cinder_log_route("GET /guilds/1/messages/search?content=/SECRET"), "GET /guilds/:id/messages/search");
    check(cinder_log_route("/invites/secret"), "/invites/:code");
    check(cinder_log_route("POST /webhooks/123/SECRETtoken_1/messages/@original"), "POST /webhooks/:id/:code/messages/@original");
    check(cinder_log_route("/channels/1/messages/2/reactions/secret:3/@me"), "/channels/:id/messages/:id/reactions/:code/@me");
    check(cinder_log_route("PUT /channels/:id/messages/:id"), "PUT /channels/:id/messages/:id");
    check(cinder_log_route("/users/@me/settings-proto/1"), "/users/@me/settings-proto/:id");
    check(cinder_log_route("SECRET"), "(no route)");
    // an old log is started again
    for (bool ids : {false, true}) {
        const char* first[] = {"12:00:00.000 vpcore loaded", cinder_log_note(false), cinder_log_note(true)};
        for (int i = 0; i < 3; i++) {
            FILE* f = tmpfile();
            if (!f) continue;
            fprintf(f, "%s\r\nmore\r\n", first[i]);
            rewind(f);
            check(cinder_log_is_other(f, ids) ? "again" : "goes on", i == (ids ? 2 : 1) ? "goes on" : "again");
        }
    }
    for (const char* first : {"Cinder's log. No names, texts, links or ids", "", cinder_log_note(true), cinder_log_note(false)}) {
        FILE* t = tmpfile();
        if (!t) continue;
        fprintf(t, "%s\n", first);
        rewind(t);
        check(cinder_log_is_other(t, false, false) ? "again" : "goes on", strstr(first, "(2)") ? "goes on" : "again");   // another program's log
    }
    size_t logs = 0;
    cinder_logs([&](const std::string& name) { logs += name == "vpcore.log" || name == "ptb/launcher.log.1" || name == "install.log"; });
    check(std::to_string(logs), "3");
    check(cinder_log_is_other(nullptr, false) ? "again" : "goes on", "goes on");
    printf("%d/%d\n", total - bad, total);
    return bad != 0;
}
