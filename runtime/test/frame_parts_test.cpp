// core/frame_parts.h: a big event cut into its payload's members for JavaScript, and an answer of changed
// members put back into it. Made-up values. Run from runtime/: sh test/frame_parts_test.sh
#include "core/frame_parts.h"
#include <chrono>
#include <cstdio>
#include <string>
using namespace frame_parts;

static int fails = 0, total = 0;
static void ok(const char* name, bool pass, const std::string& got = "") {
    total++;
    if (!pass) fails++;
    printf("%s %s%s%s\n", pass ? "PASS" : "FAIL", name, pass || got.empty() ? "" : ": ", pass ? "" : got.substr(0, 400).c_str());
}
static std::string swap(std::string s, const std::string& a, const std::string& b) { size_t i = s.find(a); return i == std::string::npos ? s : s.replace(i, a.size(), b); }

int main() {
    const std::string T = "mfa.made-up_TOKEN.123";
    std::string guilds = "[";
    while (guilds.size() < kBigFrame) guilds += R"({"id":"123456789012345678","name":"a \"name\" ]}","n":[1,2,{"a":null}]},)";
    guilds += "0]";
    const std::string head = R"({"t":"READY","s":1,"op":0,"d":)";
    const std::string d = R"({"v":9,"user":{"id":"1","premium_type":0},"GUILDS":)" + guilds + R"(,"resume_gateway_url":"wss://a","auth_token":")" + T + R"(","\u0061":[ 1 ],"last":null})";
    const std::string ready = head + d + "}";
    auto answer = [&](const std::string& a, const std::string& frame, bool is_ready = true) {
        Cut c;
        std::string out;
        if (!cut(frame, is_ready, &c)) return std::string("not cut");
        return splice(c, a, &out) ? out : std::string("refused");
    };

    Cut c;
    ok("a big READY is cut", cut(ready, true, &c) && c.members.size() == 7);
    const std::string shown = small(c);
    ok("JavaScript gets it without the big member and the token", shown == swap(swap(ready, guilds, "0"), T, "[token hidden by Cinder]"), shown);
    ok("... and is told which one", big_names(c) == "[\"GUILDS\"]", big_names(c));
    ok("one changed member: the rest byte for byte", swap(answer("PARTS[]\n{\"user\":{\"premium_type\":2}}", ready), "{\"premium_type\":2}", R"({"id":"1","premium_type":0})") == ready);
    ok("a key written in another way is the same one", answer("PARTS[]\n{\"a\":7}", ready).find(R"("\u0061":7,"last":null}})") != std::string::npos);
    ok("a big one can change too", answer("PARTS[]\n{\"GUILDS\":[]}", ready).size() < 400);
    ok("gone and new", answer("PARTS[\"v\",\"last\"]\n{\"x\":1}", ready).ends_with(R"("\u0061":[ 1 ],"x":1}})"));
    ok("... all gone", answer("PARTS[\"v\",\"user\",\"GUILDS\",\"a\",\"last\"]\n{}", ready) == head + R"({"resume_gateway_url":"wss://a","auth_token":")" + T + "\"}}");
    ok("the token and the address stay Discord's", answer("PARTS[\"auth_token\",\"resume_gateway_url\"]\n{\"auth_token\":\"x\",\"resume_gateway_url\":\"wss://b\"}", ready) == ready);
    ok("... and an event without them gets none", answer("PARTS[]\n{\"auth_token\":\"x\",\"y\":1}", swap(ready, "\"auth_token\"", "\"other\"")).find("auth_token") == std::string::npos);
    ok("half a character is mended", answer("PARTS[]\n{\"last\":\"\\ud83d\"}", ready).ends_with(R"("last":"\ufffd"}})"));
    for (const char* bad : {"", "PARTS", "PARTS[]", "PARTS{}\n{}", "PARTS[1]\n{}", "PARTS[]\n", "PARTS[]\n{\"a\":", "PARTS[]\n{}x", "[]\n{}"}) ok("no answer", answer(bad, ready) == "refused", bad);

    ok("the token in a second place: not in parts", !cut(swap(ready, "\"last\":null", "\"last\":\"" + T + "\""), true, &c) && !cut(swap(ready, "a \\\"name", T), true, &c));
    ok("a member twice: not in parts", !cut(swap(ready, "\"last\"", "\"user\""), true, &c) && !cut(swap(ready, "\"last\"", "\"us\\u0065r\""), true, &c));
    ok("two payloads: not in parts", !cut(swap(ready, "\"s\":1", "\"d\":{}"), true, &c));
    ok("no whole event", !cut(ready.substr(0, ready.size() - 1), true, &c) && !cut(ready + "x", true, &c) && !cut(head + guilds + "}", true, &c));
    ok("a small event goes as a whole", !cut(R"({"t":"X","d":{"a":1}})", false, &c));
    ok("other events have no token", cut(swap(ready, "READY", "GUILD_CREATE"), false, &c) && small(c).find(T) != std::string::npos);

    std::string whole = head + R"({"user":{"premium_type":0},"guilds":[)";
    while (whole.size() < 12000000) whole += R"({"id":"123456789012345678","name":"a \"name\"","n":[1,2,{"a":null}],"topic":"some words that go on for a while"},)";
    whole += "0]}}";
    auto t0 = std::chrono::steady_clock::now();
    std::string out;
    bool good = cut(whole, true, &c) && !small(c).empty() && splice(c, "PARTS[]\n{\"user\":{\"premium_type\":2}}", &out);
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    ok("12 MB", good && out == swap(whole, "\"premium_type\":0", "\"premium_type\":2"));
    printf("(12 MB changed in %.1f ms)\n%d/%d passed\n", ms, total - fails, total);
    return fails ? 1 : 0;
}
