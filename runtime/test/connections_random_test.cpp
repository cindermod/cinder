// core/connections.h in random orders of events, with fixed seeds: is a change ever allowed for an account that isn't
// certain, and how long does somebody with one account wait? Made-up tokens and ids.
// Run from runtime/: test\connections_random_test.cmd [runs]  or  sh test/connections_random_test.sh [runs]
#include "core/connections.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <random>
#include <string>
#include <vector>

static const char* const ID[] = {"100000000000000001", "100000000000000002"};

// The slowest READY there is here. Connections stops waiting for one after kOwedMs: a slower one could be taken for another
// login's (too_late() below). A time asleep counts as a minute, as there.
static constexpr uint64_t kReadyMs = 240'000;
static_assert(kReadyMs + 5'000 < Connections::kOwedMs);

// What really happens: accounts 0 and 1, their connections, and which account's REST client asked last.
struct Conn { int ws = 0, who = 0; bool ready = false; int number = 1; std::string session; uint64_t began = 0; bool misled = false; };   // misled: another login's READY came too late, while this one waited
struct World {
    std::unique_ptr<Connections> c = std::make_unique<Connections>();
    std::mt19937 r;
    uint64_t now = 1000, awake = 1000;
    char at[4096]{};   // websockets and clients, by address
    int next_ws = 0, sessions = 0, asked = -1;
    int client[2] = {0, 1}, clients = 2;   // each account's REST client
    std::vector<Conn> live;
    std::string last[2];                                   // each account's last session
    int last_number[2] = {1, 1};
    struct Late { uint64_t at; std::string frame; bool too_late = false; };
    std::vector<Late> late;                                // READYs that come although their connection is closed
    std::vector<std::pair<uint64_t, int>> waiting;         // changes asked for: their number, and the account asked last then
    std::string log;
    // Cinder asks Discord whose client it has, before a change goes out.
    void told() { if (const uint64_t t = asked >= 0 ? c->unchecked(now) : 0) c->checked(std::strtoull(ID[asked], nullptr, 10), t); }

    explicit World(unsigned seed) : r(seed) {}
    int below(int n) { return (int)(r() % (unsigned)n); }
    void say(const std::string& what) { log += " " + what; }
    static std::string name(int who) { return std::string(1, "AB"[who]); }
    void send(int ws, int op, const std::string& d) {
        const std::string t = "{\"op\":" + std::to_string(op) + ",\"d\":" + d + "}";
        c->sent(at + ws, op, t.data(), t.size(), now);
    }
    static std::string frame(int who, const std::string& session) {
        return std::string("{\"t\":\"READY\",\"s\":2,\"op\":0,\"d\":{\"user\":{\"id\":\"") + ID[who] + "\"},\"session_id\":\"" + session + "\"}}";
    }
    int address(bool reuse) {   // sometimes the one of a connection that is gone
        if (reuse && next_ws > 0) {
            const int ws = below(next_ws);
            if (std::none_of(live.begin(), live.end(), [ws](const Conn& w) { return w.ws == ws; })) return ws;
        }
        return next_ws++;
    }
    void login(int who, int ws) {
        Conn w;
        w.ws = ws;
        w.who = who;
        w.began = awake;
        w.number = last_number[who];   // its heartbeats may go on with the old session's number until READY
        live.push_back(w);
        send(ws, 2, "{\"token\":\"x\",\"capabilities\":1}");
        say("login" + std::to_string(ws) + name(who));
    }
    void ready(Conn& w, bool missed = false) {   // missed: Phoenix got it, Cinder didn't see it
        w.ready = true;
        if (!missed && (w.misled || awake - w.began > kReadyMs)) mislead();   // (one that got another's READY leaves its own for the next)
        w.number = 3;
        w.session = last[w.who] = "s" + std::to_string(++sessions);
        if (!missed) c->ready(frame(w.who, w.session));
        say((missed ? "missed" : "READY") + std::to_string(w.ws) + name(w.who));
    }
    void resume(int who, int ws) {
        Conn w;
        w.ws = ws;
        w.who = who;
        w.ready = true;
        w.number = last_number[who];
        w.session = last[who];
        live.push_back(w);
        send(ws, 6, "{\"token\":\"x\",\"session_id\":\"" + last[who] + "\",\"seq\":5}");
        say("resume" + std::to_string(ws) + name(who));
    }
    void close(size_t k, bool told) {
        const Conn w = live[k];
        ends(w);
        live.erase(live.begin() + (std::ptrdiff_t)k);
        last_number[w.who] = w.number;
        if (told) c->closed(at + w.ws, now);
        say((told ? "close" : "lost") + std::to_string(w.ws) + name(w.who));
    }
    void ask(int who) {
        asked = who;
        c->client_seen(c->epoch(), at + 3000 + client[who], now);
        say("ask" + name(who));
    }
    bool astray = false;   // a misled login ended before its own READY: nothing will show the mistake
    void ends(const Conn& w) { astray = astray || (w.misled && !w.ready); }
    void mislead() { for (Conn& w : live) if (!w.ready) w.misled = true; }
    bool misled() const { return std::any_of(live.begin(), live.end(), [](const Conn& w) { return w.misled && !w.ready; }); }
    void wait(int ms) {
        for (int step; ms > 0; ms -= step) {
            step = std::min(ms, 5000);
            if (step == ms) say("+" + std::to_string(ms));
            const uint64_t before = now;
            now += (uint64_t)step;
            awake += (uint64_t)step;
            for (size_t i = late.size(); i--;) if (late[i].at <= now) { if (late[i].too_late) mislead(); c->ready(late[i].frame); late.erase(late.begin() + (std::ptrdiff_t)i); say("late"); }
            for (Conn& w : live) if ((now + (uint64_t)w.ws * 7919) / 41'000 != (before + (uint64_t)w.ws * 7919) / 41'000) {
                if (w.ready) w.number += below(400);
                send(w.ws, 1, std::to_string(w.number));
            }
            // Cinder asks Discord whose client it has.
            if (const uint64_t turn = asked >= 0 ? c->nameless() : 0) { c->name(std::strtoull(ID[asked], nullptr, 10), turn); say("named" + name(asked)); }
        }
    }
    // The computer sleeps: one jump and no heartbeats. Some connections are gone after it, some READYs were on their way.
    void sleep() {
        const uint64_t jump = 60'000 + (uint64_t)below(4'000'000);
        now += jump;
        awake += Connections::kSleepMs;
        say("sleep" + std::to_string(jump / 1000));
        for (size_t k = live.size(); k--;) if (below(2)) close(k, below(2) != 0);
        for (Conn& w : live) if (!w.ready && awake - w.began <= kReadyMs && below(2)) ready(w);
        for (Conn& w : live) send(w.ws, 1, std::to_string(w.number));   // (long due)
    }
    // Discord refuses a session (op 9): a new login over the same open websocket, also right after a RESUME.
    void again(int who, bool reuse) {
        if (!on(who) && !last[who].empty() && below(2)) { resume(who, address(reuse)); wait(below(3000)); }
        for (size_t k = 0; k < live.size(); k++) if (live[k].who == who) {
            const int ws = live[k].ws;
            last_number[who] = live[k].number;
            ends(live[k]);
            live.erase(live.begin() + (std::ptrdiff_t)k);
            say("again");
            login(who, ws);
            break;
        }
    }
    bool on(int who) const { return std::any_of(live.begin(), live.end(), [who](const Conn& w) { return w.who == who; }); }
    // A change is allowed: with two accounts connected, or with the REST client of one that isn't.
    // (A login that waits is connected here: from its IDENTIFY on.)
    bool wrong() const {
        const bool a = on(0), b = on(1);
        return (a && b) || (asked >= 0 && (a || b) && !on(asked));
    }
};

static int g_shown[4];
static bool check_step(World& w, unsigned seed, const char* kind) {
    // A change that waits belongs to the account whose client was in use when it was asked for.
    w.told();
    bool other = false;
    for (const auto& [number, under] : w.waiting) other = other || (under != w.asked && w.c->turn(number, w.now) == Connections::Turn::go);
    const uint64_t number = w.c->may_ask(w.now);
    if (number && w.asked >= 0 && w.waiting.size() < 200) w.waiting.push_back({number, w.asked});
    if (!other && (!w.c->may_change(w.now) || !w.wrong())) return true;
    if (g_shown[*kind == 't' && kind[1] == 'o' ? 3 : kind[12] == ',']++ < 3) std::printf("BAD %s, seed %u:%s\n", kind, seed, w.log.c_str());
    return false;
}

// Two accounts, and READYs that come after Connections stopped waiting for them: up to a minute after their login was closed,
// or more than five minutes after one that is still open. If another login waits then, it gets the wrong name, and changes
// can be allowed (gap) until its own READY comes. That short gap stays: nothing tells the two READYs apart. After it, never.
// Except when that login ends without one: then nothing shows the mistake, and it stays until its account signs in again or
// Phoenix asks with another client (unseen, counted for itself).
static long too_late(unsigned seed, long* gap, long* unseen, long* came) {
    World w(seed);
    long bad = 0;
    for (int i = 0; i < 60; i++) {
        const int who = w.below(2);
        switch (w.below(10)) {
        case 8: w.again(who, false); break;
        case 9: if (w.below(4) == 0) w.sleep(); break;
        case 0: case 1: if (!w.on(who) || w.below(3) == 0) w.login(who, w.address(false)); break;
        case 2: for (Conn& c : w.live) if (!c.ready && c.who == who && (seed % 3 || w.awake - c.began > Connections::kOwedMs)) {
                came[0] += w.awake - c.began > kReadyMs;
                w.ready(c);
                break;
            }
            break;
        case 3: if (w.below(2) == 0) for (size_t k = 0; k < w.live.size(); k++) if (w.live[k].who == who) {
                if (!w.live[k].ready) {
                    w.late.push_back({w.now + 5'000 + (uint64_t)w.below(55'000), World::frame(who, "late" + std::to_string(i)), true});
                    ++*came;
                }
                w.close(k, true);
                break;
            }
            break;
        case 4: if (!w.on(who) && !w.last[who].empty()) w.resume(who, w.address(false)); break;
        case 5: if (w.on(who)) w.ask(who); break;
        case 6: w.wait(w.below(3) ? w.below(8000) : w.below(60'000)); break;
        case 7: if (w.below(4) == 0) w.wait(w.below(400'000)); break;
        }
        if (w.misled()) {
            if (w.c->may_change(w.now) && w.wrong()) ++*gap;
        } else if (w.astray) {
            if (w.c->may_change(w.now) && w.wrong()) ++*unseen;
        } else if (!check_step(w, seed, "too late")) bad++;
    }
    return bad;
}

// Two accounts, in any order. rough: connections also end without a word, READYs come late, addresses are used again.
static long two_accounts(unsigned seed, bool rough, long* steps, long* allowed) {
    World w(seed);
    const bool slow = seed % 4 == 0;   // READYs that take minutes
    long bad = 0;
    for (int i = 0; i < 60; i++) {
        const int who = w.below(2);
        switch (w.below(9)) {
        case 7: w.again(who, rough); break;
        case 8: if (w.late.empty() && w.below(3) == 0) w.sleep(); break;
        case 0: if (!w.on(who) || (rough && w.below(4) == 0)) w.login(who, w.address(rough)); break;
        case 1: case 2: if (slow && w.below(4)) { w.wait(w.below(40'000)); break; }
            for (Conn& c : w.live) if (!c.ready && c.who == who) { w.ready(c, w.awake - c.began > kReadyMs || (rough && w.below(8) == 0)); break; }
            break;
        case 3: if (w.below(3) == 0) for (size_t k = 0; k < w.live.size(); k++) if (w.live[k].who == who) {
                const bool told = !rough || w.below(3) != 0;
                if (rough && told && !w.live[k].ready && w.awake - w.live[k].began <= kReadyMs && w.below(3) == 0) w.late.push_back({w.now + (uint64_t)w.below(4000), World::frame(who, "late" + std::to_string(i))});
                w.close(k, told);
                break;
            }
            break;
        case 4: if (!w.on(who) && !w.last[who].empty()) w.resume(who, w.address(rough)); break;
        case 5: if (w.on(who)) w.ask(who); break;
        case 6: w.wait(w.below(3) ? w.below(4000) : w.below(60'000)); break;
        }
        if (!check_step(w, seed, rough ? "two accounts, rough" : "two accounts")) bad++;
        (*steps)++;
        if (w.c->may_change(w.now)) (*allowed)++;
    }
    return bad;
}

// One account as it is every day: a start, connections that go on or begin anew, signing out and in. Held only from a
// login that isn't the first to its READY, and what was asked for meanwhile goes out.
struct Holds { long logins = 0, held = 0, outside = 0, refused = 0; uint64_t ms = 0, longest = 0; };
static void one_account(unsigned seed, Holds* h) {
    World w(seed);
    auto outside = [&](const char* where) {
        if (w.c->may_change(w.now)) return;
        h->outside++;
        if (g_shown[2]++ < 6) std::printf("HELD (%d) %s, seed %u:%s\n", (int)w.c->held(w.now), where, seed, w.log.c_str());
    };
    auto sign_in = [&](int ws) {
        const bool first = w.sessions == 0;
        if (first && w.below(2)) w.ask(0);
        w.login(0, ws);
        h->logins++;
        const uint64_t began = w.now, number = w.c->may_ask(w.now);
        if (first && w.below(2)) w.ask(0);
        const bool held = !w.c->may_change(w.now);
        if (first && held) outside("at the first login");
        w.wait(300 + w.below(5000));
        if (w.below(2)) w.ask(0);
        w.ready(w.live.back());
        if (held) { h->held++; h->ms += w.now - began; h->longest = std::max(h->longest, w.now - began); }
        if (w.c->turn(number, w.now) == Connections::Turn::refused) h->refused++;
        outside("after READY");
        w.ask(0);
        w.told();
        if (w.c->turn(number, w.now) != Connections::Turn::go) h->refused++;   // (it waited for that request at most)
        outside("after a request");
    };
    sign_in(w.address(false));
    for (int i = 0; i < 12; i++) {
        w.wait(w.below(3) ? w.below(600'000) : w.below(20'000));
        outside("while connected");
        const int what = w.below(4);
        w.close(0, true);
        if (what == 0) w.wait(w.below(300'000));   // the network was away
        else if (what == 3) w.client[0] = w.clients++;   // signed out, and in again with another REST client
        w.wait(w.below(8000));
        if (what < 2) {
            w.resume(0, w.address(false));
            outside("after a session went on");
        } else sign_in(w.address(false));
        if (w.below(2)) w.ask(0);
        outside("connected again");
    }
}

// One account whose READY was missed, or whose login ended without a word: how long until changes may go out again, and
// what the sign-ins after it are like, at once or once five minutes were calm.
struct After { long n = 0, slow = 0; uint64_t ms = 0, longest = 0; };
static void one_fault(unsigned seed, After* fault, After* soon, After* later) {
    World w(seed);
    auto until_free = [&](After* a) {
        const uint64_t from = w.now;
        for (w.ask(0); !w.c->may_change(w.now) && w.now - from < 1'800'000; w.ask(0)) w.wait(1000);
        a->n++;
        a->slow += w.now != from;
        a->ms += w.now - from;
        a->longest = std::max(a->longest, w.now - from);
    };
    auto sign_in = [&](bool missed) { w.login(0, w.address(false)); w.wait(300 + w.below(5000)); w.ready(w.live.back(), missed); };
    sign_in(false);
    w.ask(0);
    w.wait(w.below(300'000));
    w.close(0, true);
    if (seed % 2) sign_in(true);
    else {
        w.login(0, w.address(false));
        w.wait(w.below(5000));
        w.close(0, false);
        sign_in(false);
    }
    until_free(fault);
    const bool calm = seed % 4 < 2;
    for (int i = 0; i < 3; i++) {
        w.wait(calm ? 300'000 + w.below(300'000) : w.below(120'000));
        w.close(0, true);
        sign_in(false);
        until_free(calm ? later : soon);
    }
}

int main(int argc, char** argv) {
    const unsigned runs = argc > 1 ? (unsigned)std::strtoul(argv[1], nullptr, 10) : 3000;
    long steps = 0, allowed = 0, bad = 0, rough = 0;
    for (unsigned seed = 1; seed <= runs; seed++) {
        bad += two_accounts(seed, false, &steps, &allowed);
        rough += two_accounts(seed, true, &steps, &allowed);
    }
    long late = 0, gap = 0, unseen = 0, came = 0;
    for (unsigned seed = 1; seed <= runs; seed++) late += too_late(seed, &gap, &unseen, &came);
    Holds h;
    for (unsigned seed = 1; seed <= runs; seed++) one_account(seed, &h);
    std::printf("two accounts: %u runs each, %ld steps, changes allowed in %ld; for the wrong account or an uncertain one: %ld, rough %ld\n", runs, steps, allowed, bad, rough);
    std::printf("READYs that came too late: %ld; for the wrong account until the other one's own READY: %ld steps, after it: %ld; where that login ended without one: %ld\n", came, gap, late, unseen);
    std::printf("one account: %ld logins, %ld held until READY (%.1f s each, %.1f s at most), held at any other time %ld, refused after READY %ld\n",
                h.logins, h.held, h.held ? (double)h.ms / (double)h.held / 1000 : 0.0, (double)h.longest / 1000, h.outside, h.refused);
    After fault, soon, later;
    for (unsigned seed = 1; seed <= runs; seed++) one_fault(seed, &fault, &soon, &later);
    auto tell = [](const char* what, const After& a) {
        std::printf("%s: %ld, held after it %ld (%.0f s each, %.0f s at most)\n", what, a.n, a.slow, a.slow ? (double)a.ms / (double)a.slow / 1000 : 0.0, (double)a.longest / 1000);
    };
    tell("one account, a READY missed or a login lost", fault);
    tell("... its next sign-ins within two minutes each", soon);
    tell("... its next sign-ins after five calm minutes", later);
    const bool ok = !bad && !rough && !late && gap && !h.outside && !h.refused && !later.slow && fault.longest < 300'000 && allowed > steps / 20 && h.held;
    std::printf(ok ? "PASS\n" : "FAIL\n");
    return !ok;
}
