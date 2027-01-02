// core/ready_watch.h: whether the session's READY was seen and complete, from the event names in
// order and what the last IDENTIFY asked for.
//   test\ready_watch_test.cmd (MSVC) or sh test/ready_watch_test.sh (Linux, macOS)
#include "core/ready_watch.h"
#include <cstdio>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
using C = ReadyWatch::Change;
using S = ReadyWatch::State;
using A = SessionAsk;

int main() {
    {   // in time: HELLO and ACKs have no name, READY comes first
        ReadyWatch w;
        CHECK(w.feed("(no t)") == C::none && w.state() == S::waiting);
        CHECK(w.feed("READY") == C::seen && w.state() == S::seen);
        CHECK(w.feed("READY_SUPPLEMENTAL") == C::none);
        CHECK(w.feed("MESSAGE_CREATE") == C::none && w.state() == S::seen);
    }
    {   // the hooks came after READY: the first event seen is a later one, told once
        ReadyWatch w;
        CHECK(w.feed("READY_SUPPLEMENTAL") == C::missed && w.state() == S::missed);
        CHECK(w.feed("PRESENCE_UPDATE") == C::none);
        CHECK(w.feed("MESSAGE_CREATE") == C::none && w.state() == S::missed);
        // a new session (reconnect, or the recovery): its READY puts it right
        CHECK(w.feed("READY") == C::seen_again && w.state() == S::seen);
        CHECK(w.feed("READY") == C::none);
    }
    {   // a resume of a session this process never saw is a miss too
        ReadyWatch w;
        CHECK(w.feed("RESUMED") == C::missed);
    }
    {   // after a READY seen, a later reconnect's RESUMED or READY changes nothing to tell
        ReadyWatch w;
        w.feed("READY");
        CHECK(w.feed("RESUMED") == C::none);
        CHECK(w.feed("READY") == C::none && w.state() == S::seen);
    }
    {   // 2.0.101989: one INITIAL_GUILD before READY (seen on a healthy start): still waiting, no miss
        ReadyWatch w;
        CHECK(w.feed("INITIAL_GUILD", A::all) == C::none && w.state() == S::waiting);
        CHECK(w.feed("READY", A::all) == C::seen && !w.without_initial_guild());
    }
    {   // INITIAL_GUILD, then a later event than READY: READY was missed in between
        ReadyWatch w;
        CHECK(w.feed("INITIAL_GUILD") == C::none);
        CHECK(w.feed("READY_SUPPLEMENTAL") == C::missed && w.state() == S::missed);
    }
    {   // READY without an INITIAL_GUILD before it: complete, with the hint (older builds send none)
        ReadyWatch w;
        CHECK(w.feed("READY", A::all) == C::seen && w.without_initial_guild());
    }
    {   // partial: the IDENTIFY kept the cached versions, or left before the outgoing hook was in
        ReadyWatch w;
        CHECK(w.feed("INITIAL_GUILD", A::cached) == C::none);
        CHECK(w.feed("READY", A::cached) == C::partial && w.state() == S::partial);
        CHECK(w.feed("MESSAGE_CREATE", A::cached) == C::none);
        // a new session asks for everything: its READY is complete, which is told once (cinder --status said partial)
        CHECK(w.feed("READY", A::all) == C::seen_again && w.state() == S::seen);
        CHECK(w.feed("READY", A::all) == C::none);
        // a later session whose IDENTIFY wasn't changed is told again
        CHECK(w.feed("READY", A::cached) == C::partial);
    }
    {
        ReadyWatch w;
        CHECK(w.feed("READY", A::none) == C::partial);
    }
    {   // this platform doesn't watch outgoing frames: no verdict on what READY holds
        ReadyWatch w;
        CHECK(w.feed("READY", A::unknown) == C::seen);
    }
    {   // missed, then a new session: complete or partial depending on its IDENTIFY
        ReadyWatch w;
        CHECK(w.feed("PRESENCE_UPDATE", A::none) == C::missed);
        CHECK(w.feed("READY", A::cached) == C::partial_again && w.state() == S::partial);
        CHECK(w.feed("READY", A::all) == C::seen_again && w.state() == S::seen);
        ReadyWatch v;
        CHECK(v.feed("PRESENCE_UPDATE", A::none) == C::missed);
        CHECK(v.feed("READY", A::all) == C::seen_again);
    }
    {   // empty names (nothing to read) are not events
        ReadyWatch w;
        CHECK(w.feed("") == C::none && w.state() == S::waiting);
    }
    std::printf(g_fail ? "ready_watch_test: %d of %d checks failed\n" : "ready_watch_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
