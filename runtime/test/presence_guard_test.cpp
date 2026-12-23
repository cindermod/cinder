// core/presence_guard.h: what goes out when the plugins couldn't check a presence or a login.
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
static std::string login(const std::string& activities, const std::string& state) {
    return R"({"op":2,"d":{"token":"t","presence":{"status":"dnd","since":0,"activities":[)" + activities + R"(],"afk":false},"compress":false,"client_state":{)" + state + "}}}";
}

int main() {
    const std::string game = R"({"name":"Game","type":0,"application_id":"5"})", custom = R"({"name":"Custom Status","type":4,"state":"hi"})";
    using namespace presence_guard;
    // The frame without activities, "" when there are none, "?" when it can't be read.
    auto bare = [](int op, const std::string& frame) {
        std::string to;
        const Bare got = presence_guard::bare(op, frame, to);
        return got == Bare::made ? to : got == Bare::nothing ? std::string() : std::string("?");
    };
    check("a login: no activities, the rest as it came", bare(2, login(game + "," + custom, "")), login("", ""));
    check("an update: the same", bare(3, update(game)), update(""));
    check("asked again: the same, nothing is remembered", bare(3, update(game)), update(""));
    check("the status goes out", bare(3, update(game, "invisible")), update("", "invisible"));
    check("nothing to leave out: as it came", bare(3, update("")) + bare(2, login("", "")) + bare(3, R"({"op":3,"d":17})") + bare(2, R"({"op":2,"d":{"token":"t"}})") + bare(3, R"({"op":3,"d":{"activities":null}})"), "");
    check("half an emoji, cut by a plugin: not readable, which isn't the same as no activities",
          bare(3, update(std::string("{\"name\":\"C\",\"type\":4,\"state\":\"") + "\\" "ud83d\"}," + game)), "?");
    check("activities that aren't a list: left out", bare(3, R"({"op":3,"d":{"activities":{"a":1}}})"), R"({"op":3,"d":{"activities":[]}})");
    check("a login still asks for everything", identify_full(login(game, R"("guild_versions":{"1":2},"private_channels_version":"5","read_state_version":7,"highest_last_message_id":"9","api_code_version":1)")),
          login(game, R"("guild_versions":{},"read_state_version":0,"highest_last_message_id":"0","api_code_version":1)"));
    check("a login without that part: as it came", identify_full(R"({"op":2,"d":{"token":"t"}})"), "");
    return bad;
}
