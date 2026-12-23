// core/gateway_main.h: which websocket is the main gateway, over logins, lost connections and voice.
// Linux: sh test/gateway_main_test.sh. Windows: cl /std:c++20 /EHsc /I. test\\gateway_main_test.cpp
#include "core/gateway_main.h"
#include <cstdio>
#include <string>

static int bad = 0;
static void check(const char* name, bool ok) { printf("%s  %s\n", ok ? "ok  " : "FAIL", name); bad += !ok; }

int main() {
    int ws[4];   // websockets, by address
    void *A = &ws[0], *B = &ws[1], *V = &ws[2], *C = &ws[3];
    const std::string identify = R"({"op":2,"d":{"token":"t","capabilities":1}})", resume = R"({"op":6,"d":{"token":"t","session_id":"s","seq":5}})",
                      presence = R"({"op":3,"d":{"status":"online","since":0,"activities":[],"afk":false}})", beat = R"({"op":3,"d":{"t":1,"seq_ack":2}})",
                      join = R"({"op":4,"d":{"guild_id":"1","channel_id":"2"}})", voice = R"({"op":0,"d":{"server_id":"1","token":"v"}})",
                      voiceResume = R"({"op":7,"d":{"server_id":"1","token":"v"}})", other = R"({"op":5,"d":{}})";
    MainGateway g;
    auto sends = [&g](void* w, const std::string& text, bool* began = nullptr) { return g.sends(w, text[6] - '0', text.data(), text.size(), began); };

    check("nothing before the login", !sends(A, join) && !sends(V, voice));
    bool began = false;
    check("IDENTIFY begins it", sends(A, identify, &began) && began);
    check("its commands and presences", sends(A, join) && sends(A, presence));
    check("a voice websocket isn't it", !sends(V, voice) && !sends(V, beat) && !sends(V, other) && !sends(V, voiceResume) && sends(A, join));

    began = false;
    check("a lost connection: RESUME over another websocket begins it", sends(B, resume, &began) && began && sends(B, join));
    began = false;
    check("a late presence of the old one is changed as well", sends(A, presence, &began));
    check("but doesn't make it the main one again", !began && !sends(A, join) && sends(B, join) && sends(B, presence));

    began = false;
    check("RESUME over a websocket at the same address", sends(B, resume, &began) && !began && sends(B, join));
    check("a voice websocket at the main one's address: not from its first command on", !sends(B, voice) && !sends(B, beat) && !sends(B, join));
    check("the same when it resumes", sends(A, resume) && !sends(A, voiceResume) && !sends(A, beat) && !sends(A, other));
    check("a presence is changed also when no main one is known", sends(C, presence) && !sends(C, join));
    check("an op 2 or 6 without a token begins nothing", !sends(C, R"({"op":2,"d":{}})") && !sends(C, R"({"op":6,"d":17})") && !sends(C, join));
    check("a new session, another account: IDENTIFY over another one", sends(C, identify) && sends(C, join) && !sends(A, join));
    check("a close frame's code, and no command", gateway_close_code(1000 >> 8, 2) && gateway_close_code(4000 >> 8, 40) && gateway_close_code(4999 >> 8, 125)
          && !gateway_close_code('{', 20) && !gateway_close_code(0, 2) && !gateway_close_code(3, 1) && !gateway_close_code(3, 126));
    return bad;
}
