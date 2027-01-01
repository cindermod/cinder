#pragma once
// Whether Cinder saw the start of Discord's gateway session, and whether that session asked for
// everything. READY carries the servers, channels, members, roles and the user's settings that
// plugins build their state from. Two ways it goes wrong at start:
// - missed: Discord's READY was handled before Cinder's gateway hooks were in; the first event Cinder
//   sees is a later one, and the plugins work without that data until the next READY.
// - partial: READY came, but its IDENTIFY left with Phoenix's cached versions (it went out before the
//   hook that changes it was in, or nothing changed it): Discord then leaves out what it thinks the
//   client has, most channels among it (core/identify_state.h identify_full changes it).
// Fed every inbound event name in order, and the kind of the last IDENTIFY that left
// (core/gateway_events.cpp); pure, so test/ready_watch_test.cpp runs it without Discord.
#include <string>

// What the last IDENTIFY the main gateway sent asked for (core/identify_state.h tells it from the
// frame). unknown: this platform's outgoing frames aren't watched, no verdict; none: no IDENTIFY
// passed the hook (it left before it was in); all: everything, as a client without a cache;
// cached: Phoenix's cached versions.
enum class SessionAsk { unknown, none, all, cached };

class ReadyWatch {
public:
    enum class State { waiting, seen, partial, missed };   // (partial: the last READY was)
    enum class Change {
        none,
        seen,            // the session's READY, complete
        partial,         // a READY whose IDENTIFY kept the cached versions (also of a later session)
        missed,          // the session began before the hooks: told once
        seen_again,      // after a miss or a partial one, a new session's READY, complete
        partial_again,   // after a miss, a new session's READY, but partial
    };

    // t: the dispatch's event name ("(no t)" for frames without one: HELLO, heartbeat ACKs).
    // ask: the last IDENTIFY's kind at the moment this event came.
    Change feed(const std::string& t, SessionAsk ask = SessionAsk::unknown) {
        if (t == "(no t)" || t.empty()) return Change::none;
        if (t == "READY") {
            const State was = state_;
            const bool part = ask == SessionAsk::none || ask == SessionAsk::cached;
            state_ = part ? State::partial : State::seen;
            without_initial_guild_ = was == State::waiting && !initial_guild_;
            initial_guild_ = false;
            if (was == State::missed) return part ? Change::partial_again : Change::seen_again;
            if (was == State::waiting) return part ? Change::partial : Change::seen;
            if (part) return Change::partial;   // a later session's READY
            return was == State::partial ? Change::seen_again : Change::none;
        }
        if (state_ != State::waiting) return Change::none;
        // 2.0.101989 sends one INITIAL_GUILD before READY: still waiting for it.
        if (t == "INITIAL_GUILD") { initial_guild_ = true; return Change::none; }
        // The first dispatch isn't READY: Discord's session began before the hooks. A RESUMED first
        // is the same (this process never saw the session it resumes).
        state_ = State::missed;
        return Change::missed;
    }

    State state() const { return state_; }
    // The first READY came without an INITIAL_GUILD before it. Only a hint (builds before 2.0.101989
    // send none): on one that does, the hooks may have gone in between the two.
    bool without_initial_guild() const { return without_initial_guild_; }

private:
    State state_ = State::waiting;
    bool initial_guild_ = false, without_initial_guild_ = false;
};
