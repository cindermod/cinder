// core/log_clean.h: what is taken out of every line of the log, and of a route.
#include "core/log_clean.h"
#include <stdexcept>
#include <vector>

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
    // ids
    check(clean("menu: click quote on message 1234567890123456789"), "menu: click quote on message :id");
    check(clean("80351110224678912 <@80351110224678912> a80351110224678912b"), ":id <@:id> a:idb");
    check(clean("message 1234567890123456789", true), "message 1234567890123456789");
    check(clean("hook x @ +0x6b620b8: MH_OK, 123456789012345 bytes"), "hook x @ +0x6b620b8: MH_OK, 123456789012345 bytes");
    check(clean("0.30000000000000004 and 1.12345678901234567890"), "0.30000000000000004 and 1.12345678901234567890");
    check(clean("rcx=0000024512345678"), "rcx=0000024512345678");
    check(clean(""), "");
    check(clean("1234567890123456"), ":id");
    // links
    check(clean("could not open https://example.com/a/SECRET?q=SECRET#SECRET: offline"), "could not open https://example.com offline");
    check(clean("(https://me:SECRET@example.com/SECRET) and \"http://x.y?SECRET\""), "(https://example.com) and \"http://x.y\"");
    check(clean("discord://-/channels/123456789012345678/1 https://discord.gg/SECRET"), "discord://- https://discord.gg");
    check(clean("https://123456789012345678.example.com/x", true), "https://123456789012345678.example.com");
    check(clean("https://123456789012345678.example.com/x"), "https://:id.example.com");
    check(clean("fetch https://site.example: offline"), "fetch https://site.example: offline");
    check(clean("https://"), "https://");
    // the user's name in a path
    check(clean("cannot write C:\\Users\\SECRET\\AppData\\Local\\Cinder\\settings.json; kept"), "cannot write C:\\Users\\~\\AppData\\Local\\Cinder\\settings.json; kept");
    check(clean("c:\\users\\SECRET NAME (1)\\x and C:\\\\Users\\\\SECRET\\\\x"), "c:\\users\\~\\x and C:\\\\Users\\\\~\\\\x");
    check(clean("C:/Users/SECRET NAME/x"), "C:/Users/~/x");
    check(clean("/home/SECRET/.local/share/cinder/settings.json: no"), "/home/~/.local/share/cinder/settings.json: no");
    check(clean("no space on /Users/SECRET left"), "no space on /Users/~ left");
    check(clean("/users/@me/settings and C:\\Users\\"), "/users/@me/settings and C:\\Users\\");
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
    check(cinder_log_is_other(nullptr, false) ? "again" : "goes on", "goes on");
    printf("%d/%d\n", total - bad, total);
    return bad != 0;
}
