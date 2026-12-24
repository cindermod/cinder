// core/presence_guard.h: what goes out when the plugins couldn't check a presence or a login.
// Linux: sh test/presence_guard_test.sh. Windows: test\presence_guard_test.cmd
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
    // Everything else stays byte for byte: a token that no reader would write like that (and one that isn't even text).
    for (const std::string token : {R"("\u0061\/b\ud83d")", "\"\xff\xfe\"", "{ \"a\" : [1.50, 1E2] }"}) {
        const std::string before = "{\"op\":2, \"d\" : {\"token\":" + token + " , \"n\":1.0,\"presence\":{\"since\":1.0, \"activities\" : ", after = ",\"afk\":false},\"z\":\"\\u0041\"}}";
        check("the rest: byte for byte", bare(2, before + "[" + game + "]" + after), before + "[]" + after);
    }
    check("activities said twice: both", bare(3, R"({"op":3,"d":{"activities":[1],"\u0061ctivities":[2]}})"), R"({"op":3,"d":{"activities":[],"\u0061ctivities":[]}})");
    check("no whole frame: not readable", bare(3, R"({"op":3,"d":{"activities":[1])") + bare(2, R"({"op":2,"d":{"presence":{"activities":[1],}}})"), "??");
    return bad;
}
