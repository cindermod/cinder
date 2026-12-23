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
    uint64_t may() { return c.may_change(now); }
    void asks(uint64_t since, int client = 0) { c.client_seen(since, clients + client, now); }   // Phoenix, for something of its own
    void quiet(int seconds) { for (int s = 0; s < seconds; s += 20) { now += 20000; send(7, 4, "{}"); } }   // others send, none of these
    char clients[4]{};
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
        const uint64_t first = n.may();
        n.resume(1, ONE); n.beats({1}, 400);
        check("one account, over a new websocket too: yes, and nothing changed", first && n.may() == first);
        const uint64_t before = n.c.epoch();
        n.login(2, TWO);
        check("two: no", !n.may());
        n.asks(n.c.epoch());
        check("... whatever Phoenix asks for", !n.may());
        n.c.closed(n.at + 1, n.now); n.beats({2}, 80);
        check("one left: not yet", n.c.accounts() == 1 && !n.may());
        n.beats({2}, 400);
        check("... time alone doesn't help", !n.may());
        n.asks(before);
        check("... nor a request that began before", !n.may());
        n.asks(n.c.epoch());
        check("... Phoenix's next request does, and what waited since before is told by its number", n.may() && n.may() != first);
        n.login(2, ONE);
        check("another account over the same websocket: the old one left, so no", n.c.accounts() == 1 && !n.may());
        n.asks(n.c.epoch());
        check("... until the next request", n.may() != 0);
        n.login(3, TWO); n.login(4, "other.x.y"); n.c.closed(n.at + 3, n.now); n.beats({2, 4}, 80); n.asks(n.c.epoch());
        n.c.closed(n.at + 4, n.now); n.beats({2}, 80);
        check("three, two, one: a request between doesn't count for the last one that left", n.c.accounts() == 1 && !n.may());
    }
    {   // ---- nobody connected for a while
        Net n;
        n.login(0, ONE);
        const uint64_t first = n.may();
        n.c.closed(n.at, n.now);
        n.quiet(80);
        check("one account, gone: nobody is connected", n.c.accounts() == 0 && !n.c.maybe(100000000000000001ull));
        n.login(1, ONE);
        check("... the same one is back: changes go on, and nothing changed", n.c.accounts() == 1 && n.may() == first && first);
        n.c.closed(n.at + 1, n.now);
        n.quiet(80);
        n.login(1, TWO);
        check("... another one signs in: the first one left, so not yet", n.c.accounts() == 1 && !n.may());
        n.asks(first);
        check("... not for a request from before", !n.may());
        n.asks(n.c.epoch());
        check("... until the next request", n.may() != 0);
        n.login(2, ONE); n.c.closed(n.at + 1, n.now); n.c.closed(n.at + 2, n.now);
        n.quiet(80);
        n.asks(n.c.epoch());
        check("two, then nobody: no", n.c.accounts() == 0 && !n.may());
        n.login(1, ONE);
        check("... one of them is back: the other one left, so not yet", n.c.accounts() == 1 && !n.may());
        n.asks(n.c.epoch());
        check("... until the next request", n.may() != 0);
    }
    {   // ---- another REST client, although nobody signed in: a second account before its login?
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t first = n.may();
        n.now += 60000; n.asks(n.c.epoch(), 1);
        check("another client and no login: held", first && !n.may() && n.c.held(n.now) == Connections::Held::client);
        n.now += 29000; n.asks(n.c.epoch(), 1);
        check("... still after 29 s", !n.may());
        n.now += 1000;
        check("... 30 s at most, and what waited since before doesn't go out with it", n.may() && n.may() != first);
        n.asks(n.c.epoch(), 1);
        check("... then it is the one", n.may() != 0);
        n.asks(n.c.epoch(), 2);
        const bool held = !n.may();
        n.asks(n.c.epoch(), 1);
        check("the client from before is back: over", held && n.may());
        n.asks(n.c.epoch(), 2);
        n.login(1, TWO);
        check("the second account signs in: held, as two are connected", !n.may() && n.c.held(n.now) == Connections::Held::two);
        n.now += 40000; n.send(0, 1, "9"); n.send(1, 1, "9");
        check("... with no limit", !n.may());
    }
    {   // ---- the same account, with a new client
        Net n;
        n.asks(n.c.epoch(), 0);
        const uint64_t before = n.may();
        n.login(0, ONE);
        check("a change from before the first login still goes out", before && n.may() == before);
        n.asks(n.c.epoch(), 1);
        check("... and the login may bring a new client", n.may() == before);
        n.c.closed(n.at, n.now); n.now += 5000; n.login(1, ONE); n.asks(n.c.epoch(), 2);
        check("signed out and in, then a new client: no hold", n.may() == before);
        n.asks(n.c.epoch(), 2); n.c.closed(n.at + 1, n.now); n.now += 5000; n.asks(n.c.epoch(), 3);
        const bool held = !n.may();
        n.login(2, ONE);
        check("the new client first: held until the login", held && n.may() == before);
        n.quiet(20); n.asks(n.c.epoch(), 1);
        check("a login counts for one new client", !n.may());
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0);
        n.login(0, ONE);   // op 9: a new session over the same websocket
        n.asks(n.c.epoch(), 1);
        check("a new session of an account that is connected brings no new client: held", !n.may());
    }
    {   // ---- a login from before the hook
        Net n;
        n.asks(n.c.epoch(), 0);
        n.beats({0}, 80);
        check("whose is it: not asked before the third heartbeat", n.c.accounts() == 1 && !n.c.nameless());
        n.beats({0}, 40);
        const uint64_t turn = n.c.nameless(), before = n.may();
        check("... then it is", turn && n.c.name(100000000000000001ull, turn) && !n.c.nameless());
        check("... and nothing changed by that", before && n.may() == before && n.c.accounts() == 1 && !n.c.maybe(100000000000000002ull));
        n.c.closed(n.at, n.now); n.login(1, ONE);
        check("the same account signs in again, while the old connection still counts: no hold", n.c.accounts() == 1 && n.may() == before);
        n.quiet(100); n.login(2, ONE);
        check("... and after it was offline", n.may() == before);
        n.login(3, TWO);
        check("another account: two", n.c.accounts() == 2 && !n.may());
    }
    {
        Net n;
        n.asks(n.c.epoch(), 0); n.beats({0}, 120);
        const uint64_t turn = n.c.nameless();
        n.login(1, TWO);
        check("a second account came before the answer: it doesn't count", turn && !n.c.name(100000000000000002ull, turn) && n.c.accounts() == 2 && !n.may());
        check("... and nobody is asked for", !n.c.nameless());
    }
    {
        Net n;
        n.asks(n.c.epoch(), 0); n.beats({0}, 120);
        const uint64_t turn = n.c.nameless();
        n.asks(n.c.epoch(), 1);
        check("another client came before the answer: it doesn't count either", turn && !n.c.name(100000000000000002ull, turn) && !n.c.nameless());
    }
    {
        Net n;
        n.asks(n.c.epoch(), 0); n.beats({0, 1}, 200);
        check("two from before the hook: two, and not asked", n.c.accounts() == 2 && !n.may() && !n.c.nameless());
    }
    {
        Net n;
        n.asks(n.c.epoch(), 0); n.beats({0}, 120);
        n.c.name(100000000000000001ull, n.c.nameless());
        n.c.closed(n.at, n.now); n.login(1, TWO);
        const bool two = !n.may();
        n.beats({1}, 120);
        check("from before the hook, then another account: held, also when the first is gone", two && n.c.accounts() == 1 && !n.may());
    }
    {   // ---- voice: its heartbeats are op 3, with a plain number or an object
        Net n;
        n.login(0, ONE);
        const uint64_t before = n.may();
        for (int i = 0; i < 9; i++) { n.now += 5000; n.send(4, 3, "1501184119561"); n.send(5, 3, "{\"t\":1501184119561,\"seq_ack\":10}"); }
        check("voice heartbeats are no account", n.c.accounts() == 1 && n.may() == before);
    }
    {   // ---- the token, as it may be written
        Net n;
        n.send(0, 2, "{\"properties\":{\"token\":\"x\"}, \"token\" : \"" + std::string(ONE) + "\"}");
        check("the token of the command itself, not one further in", n.c.accounts() == 1 && n.c.known(100000000000000001ull, n.now).connected);
        n.send(1, 2, "{\"token\":null}"); n.send(2, 2, "{\"token\":\"\"}"); n.send(3, 2, "{\"token\":\"a\",\"token\":\"b\"}");
        check("none, an empty one, two of them: each an account of its own", n.c.accounts() == 4);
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
