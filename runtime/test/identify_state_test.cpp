// core/identify_state.h: whether an IDENTIFY asks for everything or keeps the client's cached
// versions; and core/identify_state.h identify_full, the one place that changes it: a cache in,
// a full request out. Made-up frames only.
//   test\identify_state_test.cmd (MSVC) or sh test/identify_state_test.sh (Linux, macOS)
#include "core/identify_state.h"
#include <cstdio>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    // As Phoenix sends it with a warm cache.
    const char* cached = R"({"op":2,"d":{"token":"x","capabilities":1,"properties":{},"presence":{"status":"online","activities":[]},)"
                         R"("compress":false,"client_state":{"guild_versions":{"100000000000000001":"5"},"private_channels_version":"7",)"
                         R"("read_state_version":12,"highest_last_message_id":"100000000000000002","api_code_version":0}}})";
    CHECK(identify_asks(cached) == SessionAsk::cached);
    // As js/cinder/stores.js changes it (private_channels_version left out).
    const char* all = R"({"op":2,"d":{"token":"x","client_state":{"api_code_version":0,"guild_versions":{},)"
                      R"("read_state_version":0,"highest_last_message_id":"0"}}})";
    CHECK(identify_asks(all) == SessionAsk::all);
    // A cold start: nothing cached, or no client_state at all.
    CHECK(identify_asks(R"({"op":2,"d":{"token":"x"}})") == SessionAsk::all);
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":{"guild_versions":{},"private_channels_version":"0","read_state_version":0,"highest_last_message_id":"0"}}})") ==
          SessionAsk::all);
    // One field left as it was is enough for Discord to leave something out.
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":{"guild_versions":{},"read_state_version":3,"highest_last_message_id":"0"}}})") ==
          SessionAsk::cached);
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":{"guild_versions":{},"read_state_version":0,"highest_last_message_id":"100000000000000002"}}})") ==
          SessionAsk::cached);
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":{"guild_versions":{"100000000000000001":"5"}}}})") == SessionAsk::cached);
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":{"private_channels_version":"7"}}})") == SessionAsk::cached);
    // Not readable: it can't be said to ask for everything.
    CHECK(identify_asks("{\"op\":2,\"d\":") == SessionAsk::cached);
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":5}})") == SessionAsk::cached);
    // identify_full: what Phoenix sends with a warm cache comes out asking for everything, with the
    // rest of the frame (token, presence, the other client_state fields) as it was.
    {
        const std::string out = identify_full(cached);
        CHECK(identify_asks(out) == SessionAsk::all);
        const nlohmann::json o = nlohmann::json::parse(out);
        CHECK(o["op"] == 2 && o["d"]["token"] == "x" && o["d"]["capabilities"] == 1);
        CHECK(o["d"]["presence"]["status"] == "online");
        CHECK(o["d"]["client_state"]["api_code_version"] == 0);
        CHECK(!o["d"]["client_state"].contains("private_channels_version"));
        CHECK(o["d"]["client_state"]["guild_versions"].empty() && o["d"]["client_state"]["read_state_version"] == 0 &&
              o["d"]["client_state"]["highest_last_message_id"] == "0");
        CHECK(out.rfind("{\"op\":2,", 0) == 0);   // the op first, as Phoenix's own (core/gateway_out.cpp reads it there)
        // once more changes nothing: a frame a plugin already changed comes out the same
        CHECK(identify_full(out) == out);
        // no client_state: nothing to change ("" = as it came)
        CHECK(identify_full(R"({"op":2,"d":{"token":"x"}})").empty());
    }
    // Only client_state changes, the rest stays byte for byte: also a token that no reader would write like that.
    for (const std::string token : {R"("\u0061\/b\ud83d")", "\"\xff\xfe\"", "{ \"a\" : [1.50, 1E2] }"}) {
        const std::string before = "{\"op\":2, \"d\" : {\"token\":" + token + " , \"n\":1.0,\"client_state\" : ", after = " ,\"z\":\"\\u0041\"}}";
        CHECK(identify_full(before + R"({"guild_versions":{"1":"5"}})" + after) ==
              before + R"({"guild_versions":{},"read_state_version":0,"highest_last_message_id":"0"})" + after);
        CHECK(identify_asks(before + R"({"guild_versions":{"1":"5"}})" + after) == SessionAsk::cached);
        CHECK(identify_asks(before + "null" + after) == SessionAsk::all && identify_full(before + "null" + after).empty());
    }
    CHECK(identify_asks(R"({"op":2,"d":{"client_state":null,"client_state":{"read_state_version":3}}})") == SessionAsk::cached);
    CHECK(identify_asks(identify_full(R"({"op":2,"d":{"client_state":{"read_state_version":3},"client_state":{"read_state_version":4}}})")) == SessionAsk::all);
    CHECK(identify_capabilities(cached) == 1 && identify_capabilities(R"({"op":2,"d":{"token":"x","capabilities":"y"}})") == 0 && identify_capabilities("{") == 0);
    std::printf(g_fail ? "identify_state_test: %d of %d checks failed\n" : "identify_state_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
