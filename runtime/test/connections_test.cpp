// core/connections.h: whether a login passed before its READY, and how many accounts are connected. Made-up tokens and ids.
// Run from runtime/: test\connections_test.cmd  or  sh test/connections_test.sh
#include "core/account_check.h"
#include "core/connections.h"
#include <cstdio>
#include <map>
#include <string>

static int bad = 0, total = 0;
static void check(const char* name, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", name); bad += !ok; total++; }

using Who = std::string;
static const Who ONE = "100000000000000001", TWO = "100000000000000002", NOBODY;   // NOBODY: a READY that doesn't say
// What stands in the logins as the token. Whatever it is, all of this has to come out the same (see the end).
static std::string any_token(const Who&) { return "x"; }
static std::string (*g_token)(const Who&) = any_token;
struct Net {
    Connections c;
    uint64_t now = 1000;
    char at[8]{};   // websockets, by address
    void send(int ws, int op, const std::string& d) {
        const std::string t = "{\"op\":" + std::to_string(op) + ",\"d\":" + d + "}";
        c.sent(at + ws, op, t.data(), t.size(), now);
    }
    int logins = 0;
    std::map<Who, std::string> session;   // of the last READY
    void begin(int ws, const Who& who) { send(ws, 2, "{\"token\":\"" + g_token(who) + "\",\"capabilities\":1}"); }   // no READY yet
    bool ready(const Who& who) {
        session[who] = "session" + std::to_string(++logins);
        return c.ready("{\"t\":\"READY\",\"s\":1,\"op\":0,\"d\":{\"v\":9," + (who.empty() ? "" : "\"user\":{\"username\":\"alice\",\"id\":\"" + who + "\"},")
                       + "\"session_id\":\"" + session[who] + "\",\"guilds\":[{\"id\":\"5\"}]}}");
    }
    void login(int ws, const Who& who) { begin(ws, who); ready(who); }
    void resume(int ws, const Who& who) { send(ws, 6, "{\"token\":\"" + g_token(who) + "\",\"session_id\":\"" + session[who] + "\",\"seq\":5}"); }
    bool waits() { return c.held(now) == Connections::Held::signs_in; }
    uint64_t may() { return c.may_change(now); }
    void asks(uint64_t since, int client = 0) { c.client_seen(since, clients + client, now); }   // Phoenix, for something of its own
    void later(int ms) { now += ms; send(7, 4, "{}"); }   // one message of somebody else's
    void quiet(int seconds) { for (int s = 0; s < seconds; s += 20) { now += 20000; send(7, 4, "{}"); } }   // others send, none of these
    char clients[4]{};
    void beats(std::initializer_list<int> who, int seconds, int seq = 9) {   // heartbeats of these, for so long
        for (int s = 0; s < seconds; s += 40) { now += 40000; for (int ws : who) send(ws, 1, std::to_string(seq)); }
    }
};

static std::string story();

int main() {
    {   // ---- only one account since the start: only_one(), which never comes back
        auto only = [](Net& n) { return n.c.only_one(); };
        Net n;
        check("only one: nobody yet, no", !only(n));
        n.begin(0, ONE); const bool waits = !only(n); n.ready(ONE);
        check("... once its READY came", waits && only(n));
        n.c.closed(n.at, n.now); n.resume(1, ONE); n.beats({1}, 200);
        check("... it goes on with its session, and the computer slept", only(n));
        n.now += 3'600'000; n.beats({1}, 80); n.begin(1, ONE); const bool again = !only(n); n.ready(ONE);
        check("... it signs in again", again && only(n));
        n.send(4, 2, "{\"server_id\":\"1\"}"); n.send(4, 0, "{}"); n.c.closed(n.at + 4, n.now);
        check("... a voice connection doesn't matter", only(n));
        n.begin(2, TWO); const bool comes = !only(n); n.ready(TWO);
        check("another one signs in: no, from its login on", comes && !only(n));
        n.c.closed(n.at + 2, n.now); n.beats({1}, 2'000); n.asks(n.c.epoch()); n.begin(3, ONE); n.ready(ONE); n.beats({1, 3}, 20'000);
        check("... and never again, however long it is gone", !only(n));
        auto doubt = [&](const char* what, auto&& f) {
            Net d; d.login(0, ONE); const bool before = only(d); f(d);
            const bool no = !only(d);
            d.beats({0}, 2'000); d.begin(6, ONE); d.ready(ONE); d.beats({0, 6}, 2'000);
            check(what, before && no && !only(d));
        };
        doubt("in doubt there was another one, for good: a login that ended without READY", [](Net& d) { d.begin(1, TWO); d.c.closed(d.at + 1, d.now); });
        doubt("... one whose READY wasn't seen, and that isn't heard of again", [](Net& d) { d.begin(1, TWO); });
        doubt("... a READY that can't be read", [](Net& d) { d.begin(1, ""); d.ready(""); });
        doubt("... a READY whose login wasn't seen", [](Net& d) { d.ready(TWO); });
        doubt("... a session that no READY named", [](Net& d) { d.session[TWO] = "other"; d.resume(1, TWO); });
        doubt("... a connection from before the hooks", [](Net& d) { d.beats({1}, 40); });
        doubt("... two logins and one READY", [](Net& d) { d.begin(1, TWO); d.begin(2, ONE); d.ready(ONE); });
        doubt("... a voice websocket at the address of a login", [](Net& d) { d.begin(1, TWO); d.send(1, 0, "{}"); });
    }
    {   // (two accounts connect as Discord starts: of one only the READY is seen, and the other's heartbeat is taken for its own)
        Net n; n.ready(ONE); const bool first = n.c.only_one(); n.beats({1}, 40);
        check("the first READY without its login: no, as another one may be there unseen", !first && !n.c.only_one());
        n.begin(0, ONE); n.ready(ONE); n.beats({0}, 2'000);
        check("... and never", !n.c.only_one());
    }
    {   // ---- a login and its READY
        Net n;
        check("a READY without a login: not seen", !n.ready(ONE));
    }
    {
        Net n;
        n.begin(0, ONE);
        check("a login, then READY", n.ready(ONE) && !n.ready(ONE));
        n.begin(0, ONE); n.begin(1, TWO);
        check("two logins, then two READYs: both seen", n.ready(TWO) && n.ready(ONE) && !n.ready(ONE));
        n.begin(3, ONE); n.begin(3, ONE);   // op 9
        check("two over one websocket (an invalid session): seen", n.ready(ONE));
    }
    {
        Net n;
        n.begin(0, ONE); n.c.closed(n.at, n.now);
        check("a login whose connection was closed", !n.ready(ONE));
        n.begin(0, ONE); n.begin(1, TWO);
        check("another account's login was lost without a word, READY", n.ready(TWO));
        n.beats({1}, 200);
        check("... one more READY is the lost one's, and then there is none to come", n.ready(TWO) && !n.ready(TWO));
        n.begin(2, ONE); n.send(2, 1, "null"); n.send(2, 1, "1");
        check("heartbeats before READY change nothing", n.ready(ONE));
        n.begin(2, ONE); n.send(2, 0, "{\"server_id\":\"1\",\"token\":\"v\"}");
        check("a voice websocket at its address: gone", !n.ready(ONE));
        n.resume(4, ONE);
        check("a RESUME waits for no READY", !n.ready(ONE));
    }
    {   // ---- whose a login is, between it and its READY
        Net n;
        const uint64_t before = n.may();
        n.begin(0, ONE);
        check("the first login, alone: nothing is held", before && n.may() == before && n.c.accounts() == 1 && n.c.maybe(7));
        n.ready(ONE);
        check("... then it is known", n.may() == before && n.c.maybe(100000000000000001ull) && !n.c.maybe(7));
        n.begin(0, ONE);
        check("it signs in again, over the same websocket: until READY nothing goes out, and nothing is lost", !n.may() && n.waits() && n.c.may_ask(n.now) == before && n.c.turn(before, n.now) == Connections::Turn::wait);
        n.ready(ONE);
        n.asks(n.c.epoch()); n.c.checked(100000000000000001ull, n.c.unchecked(n.now));
        check("... it was the same: it goes out, and nothing changed", n.may() == before && n.c.turn(before, n.now) == Connections::Turn::go && n.c.accounts() == 1);
        n.c.closed(n.at, n.now); n.begin(1, ONE);
        const bool held = !n.may() && n.waits();
        n.ready(ONE);
        check("... after it was closed: the same", held && n.may() == before);
        n.c.closed(n.at + 1, n.now); n.quiet(200); n.begin(1, ONE);
        const bool held2 = !n.may() && n.waits();
        n.ready(ONE);
        check("... after hours without it: the same", held2 && n.may() == before && n.c.accounts() == 1);
        n.begin(2, TWO);
        check("a second login before its READY: held", !n.may() && n.waits() && n.c.accounts() == 2);
        n.asks(n.c.epoch()); n.asks(n.c.epoch(), 1);
        check("... whatever Phoenix asks for", !n.may());
        n.ready(TWO);
        check("... it was a second account: held, and what waited is refused", !n.may() && n.c.held(n.now) == Connections::Held::two && n.c.turn(before, n.now) == Connections::Turn::refused && !n.c.may_ask(n.now));
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t before = n.may();
        n.begin(1, ONE); n.c.closed(n.at + 1, n.now);
        check("a second login that is closed before its READY: Cinder may have its client, so it counts as one that left", !n.may() && n.c.turn(before, n.now) == Connections::Turn::refused);
        n.asks(n.c.epoch(), 0);
        const uint64_t after = n.may();
        check("... until Phoenix's next request", after && after != before);
        n.begin(1, ONE);
        n.beats({0}, 80); n.asks(n.c.epoch(), 1);
        check("... one that is silent: held, whatever Phoenix asks for", !n.may());
        n.beats({0}, 120);
        check("... then it is over: as when it is closed", !n.may() && n.c.held(n.now) == Connections::Held::left);
        n.asks(n.c.epoch(), 0);
        check("... until Phoenix's next request", n.may() != 0);
    }
    {
        Net n;
        n.asks(n.c.epoch(), 0);
        const uint64_t before = n.may();
        n.begin(0, ONE); n.c.closed(n.at, n.now);
        check("the first login never got its READY: the same", before && !n.may());
        n.beats({}, 10); n.asks(n.c.epoch(), 1);
        n.begin(1, TWO); n.asks(n.c.epoch(), 1);
        n.ready(TWO);
        n.asks(n.c.epoch(), 1);
        check("... and with the next login's READY and Phoenix's next request it is over", n.may() && n.may() != before && !n.c.maybe(7));
    }
    {   // ---- the REST client while the first login waits
        Net n;
        n.begin(0, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t before = n.may();
        n.asks(n.c.epoch(), 1);
        const bool held = !n.may() && n.c.held(n.now) == Connections::Held::client;
        n.ready(ONE);
        check("another client while the first login waits: held, and its READY doesn't end that", before && held && !n.may() && n.c.held(n.now) == Connections::Held::client);
        n.asks(n.c.epoch(), 0);
        check("... the client from before does", n.may() == before);
    }
    {   // the one account signs in again, with other clients
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t before = n.may();
        n.c.closed(n.at, n.now); n.begin(1, ONE); n.asks(n.c.epoch(), 1); n.ready(ONE);
        check("signed out and in, with a new client: it goes out", n.may() == before);
        n.c.closed(n.at + 1, n.now); n.begin(2, ONE); n.asks(n.c.epoch(), 2); n.asks(n.c.epoch(), 3); n.ready(ONE);
        check("... with two new ones: one may be somebody else's", !n.may() && n.c.held(n.now) == Connections::Held::client);
    }
    {
        Net n;
        n.login(0, ONE); n.begin(1, TWO); n.beats({0, 1}, 80);
        check("its READY wasn't seen: it waits", !n.may() && n.waits());
        n.beats({0, 1}, 160);
        check("... not for ever: an account nobody knows", !n.may() && n.c.held(n.now) == Connections::Held::two && n.c.maybe(7));
        n.begin(2, ONE); n.ready(ONE);
        check("... and its READY may still come: the next login's isn't taken for sure", n.waits() || n.c.held(n.now) == Connections::Held::two);
    }
    {   // ---- more than one login waits: which READY is whose can't be told
        Net n;
        n.login(0, ONE);
        const uint64_t before = n.may();
        n.begin(1, ONE); n.begin(2, ONE); n.ready(ONE);
        check("two logins, one READY: neither is known", !n.may() && n.waits() && n.c.accounts() == 3);
        n.ready(ONE);
        check("... both READYs name the same account: both are its", n.may() == before && n.c.accounts() == 1);
        n.begin(1, ONE); n.begin(2, TWO); n.ready(TWO); n.ready(ONE);
        check("... two accounts: both stay unknown", !n.may() && n.c.accounts() == 3 && n.c.maybe(7));
    }
    {
        Net n;
        n.begin(0, ONE); n.begin(1, TWO); n.ready(TWO); n.ready(ONE); n.beats({0, 1}, 40);
        n.c.closed(n.at + 1, n.now); n.beats({0}, 80); n.resume(2, TWO);
        check("both signed in at once, one is gone and goes on: two accounts", n.c.accounts() == 2 && !n.may());
        n.asks(n.c.epoch(), 1); n.beats({0, 2}, 300);
        check("... and it stays that way", n.c.accounts() == 2 && !n.may());
    }
    {
        Net n;
        n.begin(1, TWO); n.begin(0, ONE); n.ready(TWO); n.c.closed(n.at + 1, n.now); n.resume(2, TWO); n.asks(n.c.epoch(), 1); n.ready(ONE);
        n.beats({0, 2}, 200); n.asks(n.c.epoch(), 1);
        check("one goes on before the other's READY: two accounts", n.c.accounts() == 2 && !n.may());
    }
    {
        Net n;
        n.begin(0, ONE); n.begin(1, TWO); n.ready(TWO); n.c.closed(n.at + 1, n.now); n.begin(2, TWO); n.ready(ONE); n.asks(n.c.epoch(), 0);
        check("one READY for two, then one is closed: the other's is still to come, and isn't taken for the next login's", !n.may() && n.waits() == false && !n.c.known(100000000000000001ull, n.now).latest);
        n.ready(TWO); n.asks(n.c.epoch(), 0);
        check("... all of them came: two accounts", !n.may() && n.c.accounts() == 2);
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0); n.beats({0}, 80); n.begin(0, ONE); n.send(0, 1, "500");
        check("a heartbeat with the number of the session before says nothing", n.waits() && n.ready(ONE) && n.may());
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0); n.c.closed(n.at, n.now); n.begin(1, ONE); n.c.closed(n.at + 1, n.now); n.begin(2, ONE);
        n.beats({2}, 10); n.ready(ONE); n.asks(n.c.epoch(), 0);
        check("one account, a login lost, the next a little later: known with its READY", n.may() && !n.c.maybe(7));
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0); n.c.closed(n.at, n.now); n.begin(1, ONE); n.c.closed(n.at + 1, n.now); n.begin(2, ONE); n.ready(ONE);
        int t = 0;
        while (t < 600 && !n.may()) { n.beats({2}, 40); n.asks(n.c.epoch(), 0); t += 40; }
        printf("one account, a login lost, the next one and its READY at once: held for %d s\n", t);
        check("... until its third heartbeat", t == 120);
    }
    {   // ---- one READY that was missed doesn't slow down every later sign-in
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0);
        n.c.closed(n.at, n.now); n.begin(1, ONE);   // its READY never comes to Cinder
        n.beats({1}, 160); n.asks(n.c.epoch(), 0);
        const uint64_t turn = n.c.nameless();
        check("one account, a READY was missed: soon asked for its name", turn && n.c.name(100000000000000001, turn) && n.may());
        n.beats({1}, 200);
        bool at_once = true;
        for (int ws = 2; ws < 5; ws++) {
            n.c.closed(n.at + ws - 1, n.now); n.login(ws, ONE); n.asks(n.c.epoch(), 0);
            at_once = at_once && n.may();
        }
        check("... minutes later it signs in as always", at_once);
    }
    {   // ---- a READY heard long ago, whose login isn't waited for any more, isn't another login's
        Net n;
        n.begin(0, ONE); n.begin(1, TWO);
        n.beats({0, 1}, 200); n.ready(ONE); n.beats({0, 1}, 80);
        n.begin(2, TWO); n.beats({0, 1, 2}, 80);   // (the first two are given up)
        n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch(), 0);
        check("an old READY and a new one name the same account, another one's login is open: held", !n.may() && n.c.accounts() > 1);
        n.c.closed(n.at + 1, n.now); n.beats({0, 2}, 80); n.asks(n.c.epoch(), 0);
        check("... also once only these two are there", !n.may() && n.c.accounts() == 2);
    }
    {   // ---- a READY that comes too late gives a login the wrong name, until that login's own READY
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0); n.beats({0}, 80);
        n.begin(1, ONE); n.c.closed(n.at + 1, n.now);
        n.begin(2, TWO); n.later(6000); n.ready(ONE); n.ready(TWO); n.asks(n.c.epoch(), 0);
        check("six seconds after its login was closed, then the other one's: held", !n.may() && n.c.accounts() > 1);
        bool held = true;
        for (int i = 0; i < 10; i++) { n.beats({0, 2}, 40); n.asks(n.c.epoch(), 0); held = held && !n.may(); }
        check("... as long as both are connected", held && n.c.accounts() == 2);
        n.c.closed(n.at, n.now); n.beats({2}, 200); n.asks(n.c.epoch(), 1);
        const uint64_t turn = n.c.nameless();
        check("... then the one that is left gets its name", turn && n.c.name(100000000000000002, turn) && n.may());
    }
    {
        Net n;
        n.begin(0, ONE); n.beats({0}, 400); n.asks(n.c.epoch(), 0);   // open for longer than a READY is waited for
        const uint64_t turn = n.c.nameless();
        check("a login without a READY gets its name from Discord", turn && n.c.name(100000000000000001, turn));
        n.begin(1, TWO); n.ready(ONE); n.ready(TWO);
        bool held = true;
        for (int i = 0; i < 10; i++) { n.asks(n.c.epoch(), 0); held = held && !n.may(); n.beats({0, 1}, 40); }
        check("minutes after a login that is still open: held as long as both are connected", held && n.c.accounts() == 2);
    }
    {
        Net n;
        n.login(0, TWO); n.login(1, ONE); n.beats({0, 1}, 80);
        n.begin(2, ONE); n.c.closed(n.at + 2, n.now); n.later(6000); n.c.closed(n.at, n.now);
        n.begin(3, TWO); n.ready(ONE); n.ready(TWO);   // (its connection from before still counts)
        bool held = true;
        for (int i = 0; i < 10; i++) { n.beats({1, 3}, 40); n.asks(n.c.epoch(), 0); held = held && !n.may(); }
        check("... also when that account was there just before", held && n.c.accounts() == 2);
    }
    {
        Net n;
        n.login(0, ONE); n.asks(n.c.epoch(), 0); n.beats({0}, 80);
        n.begin(1, ONE); n.c.closed(n.at + 1, n.now); n.begin(2, TWO); n.later(6000); n.ready(ONE);
        n.begin(3, ONE); n.c.closed(n.at + 3, n.now); n.ready(TWO);   // (could be that login's)
        bool held = true;
        for (int i = 0; i < 10; i++) { n.beats({0, 2}, 40); n.asks(n.c.epoch(), 0); held = held && !n.may(); }
        check("... also when another login was closed just before its READY", held && n.c.accounts() == 2);
    }
    {   // ---- the computer sleeps while a login waits for its READY
        Net n;
        n.begin(0, TWO); n.now += 21 * 60'000;
        n.begin(1, ONE); n.ready(TWO); n.asks(n.c.epoch(), 1);
        check("a sleep, another login, the first one's READY: not taken for the other's", n.waits() && n.c.accounts() == 2);
        n.ready(ONE); n.asks(n.c.epoch(), 1);
        bool held = true;
        for (int i = 0; i < 5; i++) { n.beats({0, 1}, 40); held = held && !n.may(); }
        check("... both there", held && n.c.accounts() == 2);
    }
    {   // ---- the orders in which a session once named the other account's connection
        Net n;
        n.begin(2, TWO); n.begin(0, ONE); n.ready(TWO); n.c.closed(n.at + 2, n.now); n.asks(n.c.epoch(), 0); n.resume(1, TWO);
        check("two logins, one READY, that one closed, a request, its session goes on: held", !n.may());
        n.ready(ONE); n.asks(n.c.epoch(), 0);
        check("... two accounts", !n.may() && n.c.accounts() == 2);
    }
    {
        Net n;
        n.begin(1, ONE); n.begin(0, TWO); n.ready(TWO); n.c.closed(n.at, n.now); n.asks(n.c.epoch(), 0); n.c.closed(n.at + 1, n.now); n.resume(2, TWO);
        check("... both closed: not with the client of the one that is gone", !n.may());
        n.asks(n.c.epoch(), 1);
        check("... until the other one's asks for something", n.may() != 0);
    }
    {
        Net n;
        n.begin(0, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t asked = n.c.may_ask(n.now);
        n.c.closed(n.at, n.now); n.begin(0, ONE); n.c.closed(n.at, n.now); n.login(1, TWO); n.asks(n.c.epoch(), 1);
        check("a change asked for while the first one signed in, then another account did: refused", asked && n.c.turn(asked, n.now) == Connections::Turn::refused);
        n.beats({1}, 200); n.asks(n.c.epoch(), 1);
        check("... also once changes may go out again", n.may() && n.c.turn(asked, n.now) == Connections::Turn::refused);
    }
    {
        Net n;
        n.login(1, TWO); n.asks(n.c.epoch(), 1); n.begin(0, ONE); n.beats({1}, 20); n.begin(2, ONE); n.asks(n.c.epoch(), 0);
        const uint64_t asked = n.c.may_ask(n.now);
        n.c.closed(n.at, n.now); n.c.closed(n.at + 2, n.now); n.asks(n.c.epoch(), 1);
        check("... asked for while the second one signed in, and it closed", asked && n.c.turn(asked, n.now) == Connections::Turn::refused);
    }
    {   // ---- a login that Cinder didn't see
        Net n;
        n.ready(ONE); n.beats({0}, 40);
        check("a READY of a login that wasn't seen, then its heartbeats: one account", n.c.accounts() == 1 && n.may());
        const uint64_t before = n.may();
        n.c.closed(n.at, n.now); n.resume(1, ONE);
        check("... a RESUME of its session: that one's account is known, the other's isn't", before && !n.may() && n.c.accounts() == 2 && n.c.known(100000000000000001ull, n.now).latest);
        n.beats({1}, 120); n.asks(n.c.epoch());
        check("... until the other is over", n.may() && n.c.accounts() == 1 && !n.c.maybe(7));
        n.ready(TWO);
        check("another such READY: a second account", n.c.accounts() == 2 && !n.may());
    }
    {   // ---- RESUME
        Net n;
        n.login(0, ONE);
        const uint64_t before = n.may();
        n.c.closed(n.at, n.now); n.resume(1, ONE); n.beats({1}, 200); n.c.closed(n.at + 1, n.now); n.resume(2, ONE);
        check("a session goes on, and again: known at once, nothing is held", n.may() == before && n.c.accounts() == 1);
        n.send(3, 6, "{\"token\":\"x\",\"session_id\":\"another\",\"seq\":5}");
        check("a session that no READY named: an account nobody knows", !n.may() && n.c.accounts() == 2 && !n.waits());
        n.send(3, 6, "{\"token\":\"x\",\"seq\":5}"); n.send(3, 6, "{\"token\":\"x\",\"session_id\":\"\"}"); n.send(3, 6, "{\"token\":\"x\",\"session_id\":5}");
        check("... none, an empty one, a number: the same", !n.may() && n.c.accounts() == 2);
        n.c.closed(n.at + 3, n.now); n.c.closed(n.at + 2, n.now); n.login(4, TWO); n.beats({4}, 80); n.resume(5, ONE);
        check("a session is known after its connection is forgotten: two accounts, and whose", n.c.accounts() == 2 && n.c.maybe(100000000000000001ull) && !n.c.maybe(7) && !n.may());
    }
    {   // ---- accounts
        Net n;
        check("none", n.c.accounts() == 0);
        n.login(0, ONE);
        check("one", n.c.accounts() == 1);
        n.resume(1, ONE); n.login(2, ONE);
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
        n.login(4, NOBODY); n.login(5, NOBODY); n.login(6, NOBODY);
        check("READYs that don't say whose they are: an account each", n.c.accounts() == 4);
        n.send(7, 2, "{\"token\":5}");
        check("a login that waits: one of its own", n.c.accounts() == 5);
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
        n.login(1, NOBODY);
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
        n.login(3, TWO); n.login(4, NOBODY); n.c.closed(n.at + 3, n.now); n.beats({2, 4}, 80); n.asks(n.c.epoch());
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
    {   // ---- the token says nothing: with any other one everything comes out the same
        static const char* const kInBase64[] = {"MTAwMDAwMDAwMDAwMDAwMDAx.a.b", "MTAwMDAwMDAwMDAwMDAwMDAy.a.b"};   // ONE and TWO
        g_token = [](const Who& who) { return std::string(kInBase64[who == TWO]); };
        const std::string real = story();
        g_token = [](const Who& who) { return std::string(kInBase64[who != TWO]); };
        const std::string swapped = story();
        g_token = [](const Who&) { return std::string(kInBase64[0]); };
        const std::string same = story();
        g_token = [](const Who&) {   // no text at all, another one each time
            static uint32_t x = 1;
            std::string t;
            for (int i = 0; i < 70; i++) { x = x * 1103515245 + 12345; const char c = (char)(x >> 16); t += c == '"' || c == '\\' ? '.' : c; }
            return t;
        };
        const std::string random = story();
        g_token = any_token;
        check("the accounts' own tokens, swapped, the same one for all, or random bytes: no difference", real.size() > 200 && real == swapped && real == same && real == random && real == story());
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
    {   // ---- whose notice bar can be up (core/notice.cpp)
        const uint64_t one = 100000000000000001ull, two = 100000000000000002ull;
        auto is = [](Net& n, uint64_t only, bool several, bool any, bool unsure = false) {
            const Connections::Shown s = n.c.shown(n.now);
            return s.only == only && s.several == several && s.any == any && s.unsure == unsure;
        };
        Net n;
        check("nobody yet", is(n, 0, false, false));
        n.begin(0, ONE);
        check("the first one signs in: not known yet, and it is no second one", is(n, 0, false, false));
        n.ready(ONE); n.asks(n.c.epoch());
        check("... then it is the only one", is(n, one, false, true));
        n.begin(0, ONE);
        const bool waits = is(n, 0, false, false, true);
        n.ready(ONE); n.asks(n.c.epoch());
        check("it signs in again: may be a second one until READY, and then it isn't", waits && is(n, one, false, true));
        n.asks(n.c.epoch(), 1);
        check("requests with another client: somebody may be about to sign in", is(n, 0, false, true));
        n.begin(1, TWO);
        const bool second = is(n, 0, false, true, true);
        n.ready(TWO);
        check("a second one signs in, and is there", second && is(n, 0, true, true, true));
        n.beats({1}, 200);
        const bool left = is(n, 0, true, true);
        n.asks(n.c.epoch(), 1);
        check("one left: the other one is it from Phoenix's next request on, and there were two", left && is(n, two, true, true));
        Net m;
        m.login(0, ONE); m.asks(m.c.epoch());
        m.c.closed(m.at, m.now);
        check("its connection was closed: not sure who comes next", is(m, 0, false, true));
        m.quiet(200); m.login(1, TWO); m.asks(m.c.epoch(), 1);
        check("one after the other: also two since the start", is(m, two, true, true));
        Net k;
        k.beats({0}, 160); k.asks(k.c.epoch());
        const bool nameless = is(k, 0, false, true);
        k.c.name(one, k.c.nameless());
        check("a login from before the hooks: the only one once it has a name", nameless && is(k, one, false, true));
        Net u;
        u.beats({0}, 40); u.asks(u.c.epoch());
        u.c.closed(u.at, u.now); u.login(1, ONE);
        const bool both = is(u, 0, false, true, true);
        u.beats({1}, 200); u.asks(u.c.epoch());
        check("a login from before the hooks signs in again before it has a name: not sure, and never two", both && is(u, one, false, true));
    }
    {   // ---- whose Phoenix's REST client is, before a change goes out
        using Turn = Connections::Turn;
        constexpr uint64_t one_id = 100000000000000001ull, two_id = 100000000000000002ull;
        auto turn = [](Net& n) { return n.c.turn(n.c.may_ask(n.now), n.now); };
        auto want = [](Net& n) { return n.c.unchecked(n.now); };
        {
            Net n; n.begin(0, ONE); n.asks(n.c.epoch()); const uint64_t number = n.c.may_ask(n.now);
            check("a change while the first account signs in: waits, and nobody is asked yet", n.c.turn(number, n.now) == Turn::wait && !want(n));
            n.ready(ONE); const uint64_t t = want(n);
            check("... after READY Discord is asked whose the client is", t && n.c.turn(number, n.now) == Turn::wait);
            check("... then that same change goes out", n.c.checked(one_id, t) && n.c.turn(number, n.now) == Turn::go && !want(n));
            n.beats({0}, 400); n.asks(n.c.epoch()); n.c.closed(n.at, n.now); n.resume(1, ONE); n.beats({1}, 200); n.asks(n.c.epoch());
            check("... and nobody is asked again, also after it resumed", turn(n) == Turn::go && !want(n));
            n.c.closed(n.at + 1, n.now); n.quiet(3600); n.resume(2, ONE); n.asks(n.c.epoch()); n.c.checked(one_id, want(n));
            check("... an hour without a connection, then that session goes on: Discord is asked, and changes go out", turn(n) == Turn::go);
            n.begin(1, ONE); n.ready(ONE); n.asks(n.c.epoch());
            check("... but after a new sign-in", turn(n) == Turn::wait && want(n));
        }
        {
            Net n; n.login(0, ONE); n.asks(n.c.epoch()); const uint64_t number = n.c.may_ask(n.now), t = want(n);
            n.c.checked(0, t);
            check("no answer: a change waits on, and the same is asked again", n.c.turn(number, n.now) == Turn::wait && want(n) == t);
            n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch()); const uint64_t later = want(n);
            n.c.checked(one_id, t);
            check("something changed while Discord was asked: that answer doesn't count, another question is wanted", later && later != t && n.c.turn(number, n.now) == Turn::wait && want(n) == later);
            n.c.checked(one_id, later);
            check("... and its answer does", n.c.turn(number, n.now) == Turn::go);
        }
        {
            Net n; n.asks(n.c.epoch(), 1); n.login(0, ONE);
            check("the only client was there before the sign-in, and is somebody else's: refused", !n.c.checked(two_id, want(n)) && n.may() && turn(n) == Turn::refused && !want(n));
        }
        {
            Net n; n.login(0, ONE); n.asks(n.c.epoch()); n.login(1, TWO); n.asks(n.c.epoch(), 1);
            n.c.closed(n.at + 1, n.now); n.beats({0}, 80); n.asks(n.c.epoch(), 1);   // one of TWO's that began before
            const uint64_t t = want(n);
            check("the other one left, and its late request comes: a change waits", n.may() && t && turn(n) == Turn::wait);
            n.c.checked(two_id, t);
            check("... and is refused, as the client is the other one's", turn(n) == Turn::refused && !want(n));
            n.asks(n.c.epoch(), 0); n.beats({0}, 80); const uint64_t back = want(n);
            check("... the client of the one that is left: waits again", n.may() && back && back != t && turn(n) == Turn::wait);
            n.c.checked(one_id, back);
            check("... and goes out", turn(n) == Turn::go && !want(n));
        }
        {
            Net n; n.login(0, ONE); n.asks(n.c.epoch()); n.c.checked(one_id, want(n)); const uint64_t number = n.c.may_ask(n.now);
            n.asks(n.c.epoch(), 1);
            check("the answer was right, then another client comes: not any more", n.c.turn(number, n.now) != Turn::go);
            n.beats({0}, 80); const uint64_t t = want(n);
            check("... also once it counts as Phoenix's, until Discord is asked", n.may() && t && turn(n) == Turn::wait && !n.c.checked(two_id, t) && turn(n) == Turn::refused);
        }
        {
            Net n; n.beats({0}, 200); n.asks(n.c.epoch(), 1);
            const bool unknown = n.may() && !want(n) && turn(n) == Turn::refused && n.c.unseen(n.now);
            n.c.name(two_id, n.c.nameless());
            check("a connection that nobody knows: refused, also once it has its name from the client", unknown && n.may() && !want(n) && turn(n) == Turn::refused);
            n.login(1, TWO); n.beats({0, 1}, 80); n.asks(n.c.epoch(), 1);
            check("... and while it is there, also as that account signs in beside it", !want(n) && turn(n) == Turn::refused);
            n.c.closed(n.at, n.now); n.beats({1}, 200); n.asks(n.c.epoch(), 1); n.c.checked(two_id, want(n));
            check("... until it is gone", turn(n) == Turn::go && !n.c.unseen(n.now));
        }
    }
    {   // ---- when Discord is asked whose the client is
        constexpr uint64_t one_id = 100000000000000001ull;
        Net n; ClientCheck k(10'000); auto ask = [&](bool change, int ms) { return k.ask(n.c, change, n.now += ms); };
        n.login(0, ONE); n.asks(n.c.epoch());
        check("no change, no question", !ask(false, 0) && !ask(false, 60'000));
        const uint64_t t = ask(true, 0);
        check("many changes at once share one question", t && !ask(true, 1) && !ask(true, 1) && !ask(false, 1000));
        k.failed(t, 0, n.now);
        check("no answer: asked again after two seconds while a change waits", !ask(false, 1900) && ask(false, 200) == t && !ask(false, 1));
        k.failed(t, 0, n.now);
        check("... not any more once no change waits", !ask(false, 10'001) && !ask(false, 2000));
        check("a question without an end: another one after ten seconds", ask(true, 1) && !ask(true, 9'000) && ask(false, 1'001));
        n.now += 60'000;
        const uint64_t u = ask(true, 1); k.failed(u, 429, n.now);
        check("429: not before ten seconds", u && !ask(true, 9'900) && ask(true, 200));
        n.now += 60'000;
        const uint64_t v = (n.begin(0, ONE), n.ready(ONE), n.asks(n.c.epoch()), ask(true, 1)); n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch());
        k.failed(v, 429, n.now);   // (that answer comes once something changed)
        bool still = v != 0;
        for (int i = 0; i < 99; i++) { n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch()); still = still && !ask(true, 100); }
        check("... also while accounts or clients change", still && ask(true, 200));
        n.now += 60'000; n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch());
        const uint64_t w = ask(true, 1); n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch());
        check("another thread looked at the clock a moment earlier, and comes after it: no second question", w && !k.ask(n.c, true, n.now - 1) && !ask(true, 1) && ask(true, 2'000));
        n.now += 60'000;
        n.c.checked(one_id, n.c.unchecked(n.now));
        check("the answer is there: nobody is asked any more", !ask(true, 1) && !ask(true, 60'000));
        n.begin(0, ONE);
        const bool none = !ask(true, 1); n.ready(ONE); n.asks(n.c.epoch());
        check("a change during a sign-in: asked right after READY, without another change", none && ask(false, 1) && !ask(false, 1));
    }
    {   // ---- and how often at most
        constexpr uint64_t one_id = 100000000000000001ull;
        auto most = [](auto&& turn) {   // a change every 10 ms for three minutes: the most questions in any two seconds and any minute
            Net n; ClientCheck k(10'000); std::vector<uint64_t> at;
            n.login(0, ONE); n.asks(n.c.epoch());
            for (int i = 0; i < 18'000; i++) if (const uint64_t t = k.ask(n.c, true, n.now += 10); turn(n, k, t, i), t) at.push_back(n.now);
            auto in = [&](uint64_t ms) { size_t m = 0; for (size_t i = 0, j = 0; i < at.size(); i++) { while (at[i] - at[j] >= ms) j++; m = std::max(m, i - j + 1); } return m; };
            return std::pair(in(2000), in(60'000));
        };
        using P = std::pair<size_t, size_t>;
        auto again = [](Net& n) { n.begin(0, ONE); n.ready(ONE); n.asks(n.c.epoch()); };
        const P flaps = most([&](Net& n, ClientCheck&, uint64_t, int) { again(n); });
        const P both = most([&](Net& n, ClientCheck& k, uint64_t t, int i) { if (t) k.failed(t, 0, n.now); if (i % 3 == 0) again(n); });
        const P fails = most([](Net& n, ClientCheck& k, uint64_t t, int) { if (t) k.failed(t, 0, n.now); });
        const P silent = most([](Net&, ClientCheck&, uint64_t, int) {});
        check("accounts or client change all the time: one in two seconds, ten in a minute", flaps == P(1, 10) && both == P(1, 10));
        check("every answer fails: the same", fails == P(1, 10));
        check("no answer at all: six or seven in a minute", silent.first == 1 && silent.second >= 6 && silent.second <= 7);
        Net n; ClientCheck k(10'000); bool quick = true, soon = true;
        n.login(0, ONE); n.asks(n.c.epoch());
        auto goes = [&] { return n.c.turn(n.c.may_ask(n.now), n.now) == Connections::Turn::go; };
        for (int i = 0; i < 20; i++) {   // a new sign-in, and every other time Phoenix's first request has a new client right after the question
            n.now += 30'000; n.c.closed(n.at + i % 2, n.now); n.login(1 - i % 2, ONE);
            const uint64_t a = k.ask(n.c, true, n.now += 1);
            if (i % 2) n.asks(n.c.epoch(), 1 + i % 4);
            n.c.checked(one_id, a);
            quick = quick && a && (i % 2 || goes());
            if (i % 2) { const uint64_t b = k.ask(n.c, false, n.now += 2'000); n.c.checked(one_id, b); soon = soon && b && b != a && goes(); }
        }
        check("the first change after a sign-in: asked for at once, each time", quick);
        check("... a new client comes before the answer: two seconds later", soon);
    }
    {   // ---- what Discord answers
        auto in = Connections::account_in;
        check("an answer names the account", in(200, R"({"id":"100000000000000001","username":"a","x":{"id":"5"}})") == 100000000000000001ull);
        check("401, 429, no answer, or none that says it: nobody", !in(401, R"({"message":"401: Unauthorized","code":0})") && !in(429, R"({"id":"1","retry_after":3})")
              && !in(0, "") && !in(200, "") && !in(200, "[]") && !in(200, R"({"id":5})") && !in(200, R"({"x":{"id":"5"}})") && !in(200, "{"));
    }
    {   // ---- one account and nobody else: sole()
        Net n;
        auto sole = [&] { return n.c.sole(n.now); };
        n.begin(0, ONE); n.ready(ONE);
        const auto first = sole();
        n.asks(n.c.epoch());
        const auto one = sole();
        check("sole: one account, and its first request", first.accounts == 1 && one.accounts == 1 && one.client != first.client);
        n.beats({0}, 400); n.asks(n.c.epoch());
        check("... stays the same", sole().accounts == one.accounts && sole().client == one.client);
        n.c.closed(n.at, n.now); n.resume(1, ONE);
        check("... also as it resumes alone", sole().accounts == one.accounts && sole().client == one.client);
        n.begin(1, ONE); const bool waits = !sole().accounts; n.ready(ONE);
        check("... it signs in again: not until READY", waits && sole().accounts == one.accounts);
        n.begin(2, TWO);
        check("another one signs in: none, although a change may wait", !sole().accounts && n.c.may_ask(n.now));
        n.ready(TWO);
        check("... both are connected: none", !sole().accounts);
        n.c.closed(n.at + 1, n.now); n.beats({2}, 80);
        check("... one left: none before the next request", !sole().accounts);
        n.asks(n.c.epoch(), 1);
        check("... nor after it: there was another account", !sole().accounts && n.may());
        Net c;
        c.login(0, ONE); c.asks(c.c.epoch());
        const auto before = c.c.sole(c.now);
        c.asks(c.c.epoch(), 1);
        const bool held = !c.c.sole(c.now).accounts;
        c.beats({0}, 80);
        const auto after = c.c.sole(c.now);
        check("another one's client asks, without a login: other numbers once it counts as Phoenix's",
              held && c.c.alone(c.now) && after.accounts > before.accounts && after.client != before.client);
        Net b;
        b.begin(0, ONE); b.begin(1, TWO); b.ready(ONE);
        check("two sign in, the READY of one: none", !b.c.sole(b.now).accounts);
    }
    {   // ---- alone(): one account since the start, and it is proven
        auto one = [](Net& n) { return n.c.alone(n.now); };
        auto only = [](Net& n) { n.login(0, ONE); n.asks(n.c.epoch()); };
        {
            Net n;
            check("alone: nobody yet", !one(n));
            n.begin(0, ONE); const bool waits = !one(n); n.ready(ONE); n.asks(n.c.epoch());
            check("... one account, from its READY on", waits && one(n));
            n.c.closed(n.at, n.now); n.resume(1, ONE);
            check("... it resumes", one(n));
            n.begin(1, ONE); const bool again = !one(n); n.ready(ONE);
            check("... signs in again on top: not until READY", again && one(n));
            n.c.closed(n.at + 1, n.now); n.begin(2, ONE); n.ready(ONE); n.beats({2}, 400); n.asks(n.c.epoch());
            check("... over a new connection", one(n));
            n.now += 3'600'000; n.beats({2}, 200); n.asks(n.c.epoch());
            check("... the computer slept, and the same connection goes on", one(n) && !n.c.mixed());
            n.c.closed(n.at + 2, n.now); n.now += 3'600'000; n.quiet(400); n.resume(3, ONE); n.beats({3}, 200); n.asks(n.c.epoch());
            check("... comes back after a long sleep", one(n) && !n.c.mixed());
            n.send(4, 2, "{\"server_id\":\"1\"}"); n.send(4, 0, "{}"); n.c.closed(n.at + 4, n.now);
            n.c.closed(n.at + 3, n.now); n.begin(5, ONE); n.c.closed(n.at + 5, n.now); const bool cut = !one(n); n.login(6, ONE); n.beats({6}, 200); n.asks(n.c.epoch());
            check("... a sign-in that is cut off, and the next one", cut && one(n) && !n.c.mixed());
            check("... and a voice connection doesn't matter", one(n));
        }
        {
            Net n; only(n);
            n.begin(1, TWO); const bool waits = !one(n) && !n.c.mixed(); n.ready(TWO);
            check("another known account: no, for good", waits && !one(n) && n.c.mixed());
            n.c.closed(n.at + 1, n.now); n.beats({0}, 200); n.asks(n.c.epoch());
            check("... also once it is gone", n.may() && !one(n));
        }
        {
            Net n; only(n);
            n.c.closed(n.at, n.now); n.login(1, TWO); n.beats({1}, 200); n.asks(n.c.epoch(), 1);
            check("... and one after the other", n.may() && !one(n) && n.c.mixed());
        }
        {
            Net n; only(n);
            n.begin(1, ONE); const bool waits = !one(n); n.ready(ONE); n.asks(n.c.epoch());
            check("a second connection: not until READY says it is the same account", waits && one(n) && !n.c.mixed());
            n.begin(2, TWO); const bool second = !one(n) && !n.c.mixed(); n.c.closed(n.at + 2, n.now); n.beats({0, 1}, 200); n.asks(n.c.epoch());
            check("... one that ends without READY: no, for good", second && n.may() && !one(n) && n.c.mixed());
        }
        {
            Net n; only(n);
            n.begin(1, TWO); n.beats({0, 1}, 60); n.c.closed(n.at + 1, n.now); n.beats({0}, 200); n.asks(n.c.epoch(), 1);
            check("one beside it signs in, leaves, and its client asks later: no, for good", !one(n) && n.c.mixed());
        }
        {
            Net n; only(n);
            n.begin(1, TWO); n.beats({0, 1}, 200);
            check("a READY that wasn't seen: no", !one(n));
            n.c.closed(n.at, n.now); n.beats({1}, 200); n.asks(n.c.epoch(), 1);
            check("... nor when that one is left", !one(n));
            n.c.closed(n.at + 1, n.now); n.login(2, ONE); n.beats({2}, 200); n.asks(n.c.epoch());
            check("... nor for the first one after it", n.may() && !one(n) && n.c.mixed());
        }
        {
            Net n; only(n);
            n.send(1, 6, "{\"token\":\"x\",\"session_id\":\"of somebody\",\"seq\":5}"); n.beats({0, 1}, 80);
            check("a session that nobody knows: no", !one(n) && !n.c.mixed());
            n.c.closed(n.at + 1, n.now); n.beats({0}, 200); n.asks(n.c.epoch());
            check("... for good once it ends", n.may() && !one(n) && n.c.mixed());
        }
        {
            Net n;
            n.beats({0}, 200); n.asks(n.c.epoch());
            check("a login from before the hooks: no", n.may() && !one(n));
            n.login(1, ONE); n.beats({1}, 200); n.asks(n.c.epoch());
            check("... for good once it ends, whoever signs in then", n.may() && !one(n) && n.c.mixed());
            Net r;
            r.ready(ONE); r.beats({0}, 80); r.asks(r.c.epoch());
            check("a login that wasn't seen, but its READY was: alone", one(r));
            Net u;
            u.begin(0, NOBODY); u.ready(NOBODY); u.asks(u.c.epoch());
            check("a READY that doesn't say whose it is: no", !one(u));
        }
        {
            Net n;
            n.begin(0, ONE); n.begin(1, ONE); n.ready(ONE); const bool half = !one(n); n.ready(ONE); n.asks(n.c.epoch());
            check("two connections of the same account: once both had their READY", half && one(n));
        }
    }
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}

// Two accounts come and go: everything Connections says, after each step.
static std::string story() {
    Net n;
    std::string out;
    auto say = [&] {
        const uint64_t ask = n.c.may_ask(n.now);
        out += std::to_string(n.c.accounts()) + "," + std::to_string((int)n.c.held(n.now)) + "," + std::to_string(n.may()) + "," + std::to_string(ask) + "," + std::to_string(n.c.epoch()) + "," + std::to_string(n.c.nameless())
             + (n.c.maybe(100000000000000001ull) ? "a" : "") + (n.c.maybe(100000000000000002ull) ? "b" : "") + (n.c.known(100000000000000001ull, n.now).latest ? "l" : "") + ";";
    };
    n.begin(0, ONE); say(); n.ready(ONE); say(); n.asks(n.c.epoch()); say();
    n.begin(1, TWO); say(); n.ready(TWO); say(); n.beats({0, 1}, 80); say();
    n.c.closed(n.at, n.now); n.resume(2, ONE); say(); n.c.closed(n.at + 1, n.now); n.beats({2}, 80); say(); n.asks(n.c.epoch(), 1); say();
    n.begin(3, ONE); n.begin(4, TWO); say(); n.ready(TWO); say(); n.ready(ONE); say(); n.beats({3, 4}, 200); say();
    n.c.closed(n.at + 3, n.now); n.resume(5, TWO); say(); n.c.closed(n.at + 4, n.now); n.beats({5}, 120); say();
    n.asks(n.c.epoch(), 2); n.begin(5, ONE); say(); n.ready(ONE); say();
    return out;
}
