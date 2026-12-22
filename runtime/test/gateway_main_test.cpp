// core/gateway_main.h: which websocket is the main gateway, over logins, lost connections and voice.
// Linux: sh test/gateway_main_test.sh. Windows: cl /std:c++20 /EHsc /I. test\\gateway_main_test.cpp
#include "core/gateway_main.h"
#include <cstdio>
#include <string>

static int bad = 0;
static void check(const char* name, bool ok) { printf("%s  %s\n", ok ? "ok  " : "FAIL", name); bad += !ok; }

int main() {
    int ws[8];   // websockets, by address
    const std::string presence = R"({"op":3,"d":{"status":"online","since":0,"activities":[{"name":"Game","type":0}],"afk":false}})";
    const std::string beat = R"({"op":3,"d":{"t":1,"seq_ack":2}})", other = R"({"op":4,"d":null})";
    auto sends = [](MainGateway& g, void* w, int op, const std::string& text, bool* began = nullptr) { return g.sends(w, op, text.data(), text.size(), began); };

    MainGateway g;
    bool began = false;
    check("nothing before the login", !sends(g, &ws[0], 1, other) && !sends(g, &ws[1], 0, other));
    check("IDENTIFY begins it", sends(g, &ws[0], 2, other, &began) && began);
    check("its commands and presences", sends(g, &ws[0], 4, other) && sends(g, &ws[0], 3, presence) && sends(g, &ws[0], 1, other));
    check("a voice websocket isn't it", !sends(g, &ws[1], 0, other) && !sends(g, &ws[1], 3, beat) && !sends(g, &ws[1], 7, other) && !sends(g, &ws[1], 5, other));

    began = false;
    check("a lost connection: RESUME over another websocket begins it", sends(g, &ws[2], 6, other, &began) && began);
    check("a presence there", sends(g, &ws[2], 3, presence));
    check("a voice websocket in the old one's place isn't it", !sends(g, &ws[0], 3, beat) && !sends(g, &ws[0], 5, other));
    began = false;
    check("RESUME over a websocket in the same place", sends(g, &ws[2], 6, other, &began) && !began);

    check("a new session, another account: IDENTIFY over another one", sends(g, &ws[3], 2, other) && sends(g, &ws[3], 3, presence) && !sends(g, &ws[2], 4, other));

    MainGateway missed;
    check("a presence counts, also when neither was seen", sends(missed, &ws[4], 3, presence) && sends(missed, &ws[4], 4, other));
    check("a voice heartbeat doesn't", !sends(missed, &ws[5], 3, beat));
    return bad;
}
