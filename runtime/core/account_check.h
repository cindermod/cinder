#pragma once
// For a test with two accounts (CINDER_DIAG=1): are the two numbers Phoenix keeps its notice bar by (core/notice.cpp:
// a, b) the shown account? Yes and no only: none of the numbers is ever in the answer.
#include <cstdint>
#include <cstdio>
#include <string>
#include "core/connections.h"

class AccountCheck {
public:
    // The bar is drawn for (a, b): the line for the log, "" when nothing changed since the last one.
    std::string drawn(uint64_t a, uint64_t b, Connections& who, uint64_t now_ms) {
        const Connections::Known ka = who.known(a, now_ms), kb = who.known(b, now_ms);
        const int accounts = who.accounts();
        const unsigned now = (ka.connected ? 1 : 0) | (ka.latest ? 2 : 0) | (kb.connected ? 4 : 0) | (kb.latest ? 8 : 0) | (unsigned)accounts << 4;
        const bool other = seen_ && (a != a_ || b != b_);
        // Two windows are drawn in turns: the one before the last comes back at once.
        const bool turns = other && a == before_a_ && b == before_b_ && now_ms - changed_ < 1000;
        if (other) { before_a_ = a_; before_b_ = b_; changed_ = now_ms; }
        a_ = a; b_ = b;
        if (seen_ && !other && now == state_) return {};
        if (turns && turns_ && now_ms - said_ < 10000) { state_ = now; return {}; }   // (every frame, else)
        turns_ = turns;
        seen_ = true; state_ = now; said_ = now_ms;
        char line[320];
        snprintf(line, sizeof line, "account check: %d connected; a is a connected account: %s, the last one signed in: %s; b: %s, %s; "
                 "changed: %s; two at once: %s; %lld ms after the last sign-in",
                 accounts, yes(ka.connected), yes(ka.latest), yes(kb.connected), yes(kb.latest), yes(other), yes(turns), (long long)ka.since_login_ms);
        return line;
    }

private:
    static const char* yes(bool b) { return b ? "yes" : "no"; }
    bool seen_ = false, turns_ = false;
    unsigned state_ = 0;
    uint64_t a_ = 0, b_ = 0, before_a_ = 0, before_b_ = 0, changed_ = 0, said_ = 0;
};
