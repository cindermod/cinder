#pragma once
// When to redraw an open modal for things that change on their own (pictures arriving, a component
// rendered again), see ui/modal.cpp: at once for the first, then at most every kGapMs however many
// come, and once more after the last. Nothing while no modal is open. No Win32 here, so a test can
// run it (test/refresh_gate_test.cpp).
#include <atomic>
#include <cstdint>

struct RefreshGate {
    static constexpr uint64_t kGapMs = 500;   // a full redraw can take tens of ms on the UI thread

    // Any thread: true when the caller has to wake the UI thread (none is on its way there yet).
    bool ask(bool open) { return open && !pending.exchange(true); }
    // UI thread, woken: how long to wait before the redraw, 0: now.
    uint64_t wait(uint64_t now) const { return drawn && now - last < kGapMs ? kGapMs - (now - last) : 0; }
    // UI thread, right before the redraw: what changes from here on asks again.
    void begin(uint64_t now) { last = now; drawn = true; pending = false; }
    // The modal closed, or the UI thread could not be woken.
    void drop() { pending = false; }

private:
    std::atomic<bool> pending{false};
    uint64_t last = 0;    // UI thread
    bool drawn = false;   // UI thread
};

// UI thread only. A key and the first wheel turn can share a posted message.
// Refresh the cached view once per burst, keeping the lighter frames in between.
struct WheelRefresh {
    void note(uint64_t now) {
        if (!turned || now - last >= RefreshGate::kGapMs) requested = true;
        last = now;
        turned = true;
    }
    bool take() {
        const bool redraw = requested;
        requested = false;
        return redraw;
    }

private:
    uint64_t last = 0;
    bool turned = false, requested = false;
};
