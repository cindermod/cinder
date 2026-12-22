// core/presence_guard.h: what goes out when a protecting plugin couldn't check a presence.
// Linux: sh test/presence_guard_test.sh. Windows: cl /std:c++20 /EHsc /I. /Ithird_party\\json test\\presence_guard_test.cpp
#include "core/presence_guard.h"
#include <cstdio>

static int bad = 0;
static void check(const char* name, const std::string& got, const std::string& want) {
    const bool ok = got == want;
    printf("%s  %s\n", ok ? "ok  " : "FAIL", name);
    if (!ok) printf("      want %s\n      got  %s\n", want.c_str(), got.c_str());
    bad += !ok;
}
static std::string update(const std::string& activities, const std::string& status = "online") {
    return R"({"op":3,"d":{"status":")" + status + R"(","since":0,"activities":[)" + activities + R"(],"afk":false}})";
}
static std::string login(const std::string& activities) {
    return R"({"op":2,"d":{"token":"t","presence":{"status":"dnd","since":0,"activities":[)" + activities + R"(],"afk":false},"compress":false}})";
}

int main() {
    const std::string game = R"({"name":"Game","type":0,"application_id":"5"})", later = R"({"name":"Game","type":0,"application_id":"5","state":"level 2"})",
                      music = R"({"name":"Spotify","type":2})", secret = R"({"name":"Secret","type":0,"application_id":"6"})";
    PresenceGuard g;
    check("a login: no activities, the rest as it came", g.held(2, login(game)), login(""));
    check("before anything was allowed: none", g.held(3, update(game)), update(""));
    g.allowed(3, update(game + "," + music));
    check("what was allowed stays, also with new details", g.held(3, update(later + "," + music)), update(later + "," + music));
    check("a new one doesn't go out", g.held(3, update(secret + "," + music)), update(music));
    check("one that ended isn't sent again", g.held(3, update(music)), update(music));
    check("the status is the new one", g.held(3, update(secret, "invisible")), update("", "invisible"));
    check("held back twice: what was allowed counts still", g.held(3, update(game)), update(game));
    g.allowed(3, update(music));
    check("no longer allowed: gone", g.held(3, update(game + "," + music)), update(music));
    check("another login: none of the ones allowed before it", g.held(2, login(music)), login(""));
    check("and it forgets them", g.held(3, update(music)), update(""));
    g.allowed(2, login(music));
    check("allowed at the login counts after it", g.held(3, update(game + "," + music)), update(music));
    check("nothing to hold back: as it came", g.held(3, R"({"op":3,"d":17})") + g.held(2, R"({"op":2,"d":{"token":"t"}})"), "");
    return bad;
}
