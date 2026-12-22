// When a plugin keybind's queued Reply / Edit may run (ui/click_actions.cpp). A keypress that
// opened a jump to a message asks for `settle` ms, so the reply or edit starts in the view the jump
// opened. The wait is a deadline, not a per-press delay: a later press (a held key repeats about
// every 30 ms) waits for it too instead of running at once while the jump still loads, and a later
// jump moves it further out. Each queue replaces the last (one keypress's commands are pending).
#pragma once
#include <algorithm>
#include <cstdint>

struct KeySettle {
    uint64_t until = 0;    // no queued command runs before this (the last jump's settle)
    uint64_t posted = 0;   // a delayed mouse move is already on its way for this time
    static constexpr uint64_t kNone = ~0ull;

    // A keypress at `now` queued commands (`settle` > 0: it opened a jump, capped at 2 s). Returns
    // when they may run; *post_in is how long to wait before posting the mouse move that runs them:
    // 0 now, kNone when a move already posted for then (or later) will find them.
    uint64_t queue(uint64_t now, unsigned settle, uint64_t* post_in) {
        // (std::max): <windows.h> defines min and max macros.
        if (settle) until = (std::max)(until, now + (std::min)(settle, 2000u));
        uint64_t at = (std::max)(now, until);
        if (at == now) *post_in = 0;
        else if (posted >= at) *post_in = kNone;
        else { posted = at; *post_in = at - now; }
        return at;
    }
};

// Waits until `now()` reads `at` or later, so a mouse move posted after it finds the commands due:
// key_move checks GetTickCount64, which steps every 15.6 ms or so, and Sleep(n) can return before
// it has stepped past `at` (the move then came early, was skipped, and nothing posted another).
// Gives up after `max_naps` naps (a clock that never gets there), returning whether it got there.
template <class Now, class Nap>
bool key_settle_wait(uint64_t at, Now now, Nap nap, unsigned max_naps = 200) {
    for (unsigned i = 0; i < max_naps; i++) {
        uint64_t t = now();
        if (t >= at) return true;
        nap(at - t);
    }
    return now() >= at;
}
