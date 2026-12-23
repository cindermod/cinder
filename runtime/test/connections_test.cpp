// core/connections.h: whether a login passed before its READY, and how many accounts are connected. Made-up tokens.
// Run from runtime/: test\connections_test.cmd  or  sh test/connections_test.sh
#include "core/account_check.h"
#include "core/connections.h"
#include <cstdio>
#include <string>

static int bad = 0, total = 0;
static void check(const char* name, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", name); bad += !ok; total++; }

// made-up ids 100000000000000001 and 100000000000000002, in base64
static const std::string ONE = "MTAwMDAwMDAwMDAwMDAwMDAx.a.b", ONE_NEW = "MTAwMDAwMDAwMDAwMDAwMDAx.c.d", TWO = "MTAwMDAwMDAwMDAwMDAwMDAy.a.b";
struct Net {
    Connections c;
    uint64_t now = 1000;
    char at[8]{};   // websockets, by address
    void send(int ws, int op, const std::string& d) {
        const std::string t = "{\"op\":" + std::to_string(op) + ",\"d\":" + d + "}";
        c.sent(at + ws, op, t.data(), t.size(), now);
    }
    void login(int ws, const std::string& token) { send(ws, 2, "{\"token\":\"" + token + "\",\"capabilities\":1}"); }
    void resume(int ws, const std::string& token) { send(ws, 6, "{\"token\":\"" + token + "\",\"session_id\":\"s\",\"seq\":5}"); }
    void beats(std::initializer_list<int> who, int seconds, int seq = 9) {   // heartbeats of these, for so long
        for (int s = 0; s < seconds; s += 40) { now += 40000; for (int ws : who) send(ws, 1, std::to_string(seq)); }
    }
};

int main() {
    {   // ---- a login and its READY
        Net n;
        check("a READY without a login: not seen", !n.c.ready());
        n.login(0, ONE);
        check("a login, then READY", n.c.ready() && !n.c.ready());
        n.login(0, ONE); n.login(1, TWO);
        check("two logins, then two READYs: both seen", n.c.ready() && n.c.ready() && !n.c.ready());
        n.login(2, ONE); n.login(3, ONE);   // the connection was lost before READY
        check("a login that was lost, a login, READY: the next one that isn't seen is told", n.c.ready() && !n.c.ready());
        n.login(3, ONE); n.login(3, ONE);   // op 9
        check("the same over one websocket (an invalid session)", n.c.ready() && !n.c.ready());
    }
    {
        Net n;
        n.login(0, ONE); n.c.closed(n.at, n.now);
        check("a login whose connection was closed", !n.c.ready());
        n.login(0, ONE); n.beats({}, 0); n.login(1, TWO);
        check("another account's login was lost without a word, READY", n.c.ready());
        n.beats({1}, 40);
        n.beats({1}, 80);
        check("... and the lost one doesn't stay", !n.c.ready());
        n.login(2, ONE); n.send(2, 1, "null"); n.send(2, 1, "1");
        check("heartbeats before READY change nothing", n.c.ready());
        n.login(2, ONE); n.send(2, 0, "{\"server_id\":\"1\",\"token\":\"v\"}");
        check("a voice websocket at its address: gone", !n.c.ready());
        n.resume(4, ONE);
        check("a RESUME waits for no READY", !n.c.ready());
    }
    {   // ---- accounts
        Net n;
        check("none", n.c.accounts() == 0);
        n.login(0, ONE);
        check("one", n.c.accounts() == 1);
        n.resume(1, ONE); n.login(2, ONE_NEW);
        check("the same account over other websockets, and with a new token: one", n.c.accounts() == 1);
        n.login(3, TWO);
        check("another one: two", n.c.accounts() == 2);
        n.beats({2, 3}, 400);
        check("both go on: two", n.c.accounts() == 2);
        n.now += 8 * 3600 * 1000; n.send(2, 1, "9");
        check("the computer slept, one is back first: still two", n.c.accounts() == 2);
        n.now += 30000; n.send(2, 1, "9"); n.resume(4, TWO);
        check("... and the other: two", n.c.accounts() == 2);
        n.beats({2}, 80);
        check("one is silent for 80 s: two", n.c.accounts() == 2);
        n.beats({2}, 240);
        check("... for longer: one", n.c.accounts() == 1);
        n.login(5, TWO); n.c.closed(n.at + 5, n.now);
        check("closed: it may come back, two", n.c.accounts() == 2);
        n.beats({2}, 80);
        check("... and then it doesn't count", n.c.accounts() == 1);
    }
    {
        Net n;
        n.send(0, 1, "41");
        check("a connection from before the hook: one", n.c.accounts() == 1);
        n.login(1, ONE);
        check("... and a login: two, as nobody knows", n.c.accounts() == 2);
        n.login(0, ONE);
        check("... until it logs in as the same", n.c.accounts() == 1);
        n.send(2, 0, "{\"server_id\":\"1\",\"token\":\"v\"}"); n.send(2, 1, "{\"protocol\":\"udp\"}"); n.send(2, 3, "17"); n.send(3, 1, "{}"); n.send(3, 3, "{}");
        check("voice websockets don't count", n.c.accounts() == 1);
        n.login(4, "made-up"); n.login(5, "made-up"); n.login(6, "other.x.y");
        check("tokens of another kind: told apart as a whole", n.c.accounts() == 3);
        n.send(7, 2, "{\"token\":5}");
        check("a login that can't be read: one of its own", n.c.accounts() == 4);
    }
    {
        Net n;
        n.login(0, ONE); n.login(1, TWO);
        Connections::Known a = n.c.known(100000000000000001ull, n.now), b = n.c.known(100000000000000002ull, n.now), none = n.c.known(3, n.now);
        check("which ids are connected, and which came last", a.connected && !a.latest && b.connected && b.latest && !none.connected && !none.latest);
    }
    {
        Net n;
        n.login(0, ONE);
        const bool known = n.c.maybe(100000000000000001ull) && !n.c.maybe(100000000000000002ull);
        n.login(1, "made-up");
        check("is this account connected: yes, no, and yes when one isn't known", known && n.c.maybe(100000000000000002ull));
    }
    {   // ---- whether a change may go out
        Net n;
        n.login(0, ONE);
        const uint64_t first = n.c.may_change();
        n.resume(1, ONE); n.beats({1}, 400);
        check("one account, over a new websocket too: yes, and nothing changed", first && n.c.may_change() == first);
        const uint64_t before = n.c.epoch();
        n.login(2, TWO);
        check("two: no", !n.c.may_change());
        n.c.client_seen(n.c.epoch());
        check("... whatever Phoenix asks for", !n.c.may_change());
        n.c.closed(n.at + 1, n.now); n.beats({2}, 80);
        check("one left: not yet", n.c.accounts() == 1 && !n.c.may_change());
        n.beats({2}, 400);
        check("... time alone doesn't help", !n.c.may_change());
        n.c.client_seen(before);
        check("... nor a request that began before", !n.c.may_change());
        n.c.client_seen(n.c.epoch());
        check("... Phoenix's next request does, and what waited since before is told by its number", n.c.may_change() && n.c.may_change() != first);
        n.login(2, ONE);
        check("another account over the same websocket: the old one left, so no", n.c.accounts() == 1 && !n.c.may_change());
        n.c.client_seen(n.c.epoch());
        check("... until the next request", n.c.may_change() != 0);
        n.login(3, TWO); n.login(4, "other.x.y"); n.c.closed(n.at + 3, n.now); n.beats({2, 4}, 80); n.c.client_seen(n.c.epoch());
        n.c.closed(n.at + 4, n.now); n.beats({2}, 80);
        check("three, two, one: a request between doesn't count for the last one that left", n.c.accounts() == 1 && !n.c.may_change());
    }
    {   // ---- the check of what Phoenix's notice bar is kept by (core/account_check.h)
        Net n;
        const uint64_t one = 100000000000000001ull, two = 100000000000000002ull;
        n.login(0, ONE); n.login(1, TWO);
        AccountCheck k;
        n.now += 500;
        const std::string first = k.drawn(one, 7, n.c, n.now);
        check("what it says", first == "account check: 2 connected; a is a connected account: yes, the last one signed in: no; b: no, no; changed: no; two at once: no; 500 ms after the last sign-in");
        check("said once", k.drawn(one, 7, n.c, n.now).empty() && k.drawn(one, 7, n.c, n.now + 5000).empty());
        n.now += 6000;
        const std::string other = k.drawn(two, 7, n.c, n.now);
        check("a switch", other.find("the last one signed in: yes") != other.npos && other.find("changed: yes; two at once: no") != other.npos);
        const std::string back = k.drawn(one, 7, n.c, n.now + 16);
        check("two windows: in turns", back.find("two at once: yes") != back.npos);
        int lines = 0;
        std::string all = first + other + back;
        for (int i = 0; i < 200; i++) { const std::string l = k.drawn(i % 2 ? one : two, 7, n.c, n.now + 32 + i * 16); lines += !l.empty(); all += l; }
        check("... said now and then, not at every frame", lines <= 1);
        check("no number of an account in it", all.find("10000000000000000") == all.npos);
    }
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
