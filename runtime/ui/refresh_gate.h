#pragma once
// When to redraw an open modal for things that change on their own (pictures arriving, a component
// rendered again), see ui/modal.cpp: at once for the first, then at most every kGapMs however many
// come, and once more after the last. Nothing while no modal is open. No Win32 here, so a test can
// run it (test/refresh_gate_test.cpp).
// The bar over a message has one too (modal_refresh_bar): its frames must never follow from one another without a pause.
#include <atomic>
#include <cstdint>

struct RefreshGate {
    static constexpr uint64_t kGapMs = 500;   // a full redraw can take tens of ms on the UI thread

    explicit RefreshGate(uint64_t ms = kGapMs) : gap(ms) {}

    // Any thread: true when the caller has to wake the UI thread (none is on its way there yet).
    bool ask(bool open) { return open && !pending.exchange(true); }
    // UI thread, woken: how long to wait before the redraw, 0: now.
    uint64_t wait(uint64_t now) const { return drawn && now - last < gap ? gap - (now - last) : 0; }
    // UI thread, right before the redraw: what changes from here on asks again.
    void begin(uint64_t now) { last = now; drawn = true; pending = false; }
    // The modal closed, or the UI thread could not be woken.
    void drop() { pending = false; }

private:
    const uint64_t gap;
    std::atomic<bool> pending{false};
    uint64_t last = 0;    // UI thread
    bool drawn = false;   // UI thread
};

// A row asks plugins while Phoenix draws it, and never waits: while JS is busy (a plugin that is just being switched on) it
// keeps what it had. Phoenix's cached lists don't ask again by themselves, so such a miss asks for one more redraw, at
// most kTries for each change, and none for what can wait (presences, which come all the time).
struct DecoRetry {
    static constexpr int kTries = 5;
    // Any thread: something changed that has to show, from generation gen on.
    void changed(uint32_t gen) { forced = gen; tries = 0; }
    // UI thread: a row got no answer and shows one from generation had (0: none). True: draw again.
    bool missed(uint32_t had) { return had < forced.load() && tries.fetch_add(1) < kTries; }

private:
    std::atomic<uint32_t> forced{0};
    std::atomic<int> tries{0};
};

// Phoenix keeps the rows of the server's member list for as long as the list has the same key (ui/member_row.cpp). Another
// one has every row on the screen ask plugins again: at once for the first kBurst changes (a plugin is switched, rows that
// found JS busy), then once every kEveryMs, as somebody in a big server always joins or leaves a call. The last one counts.
struct RowsKey {
    static constexpr int kBurst = 6;
    static constexpr uint64_t kEveryMs = 3000;
    // Any thread: what plugins show in rows changed.
    void changed() { wanted.fetch_add(1); }
    // UI thread, while the list is made: its key. wait: how long until it has to be made again for a change that is held back, 0: not.
    uint32_t take(uint64_t now, uint64_t& wait) {
        const uint32_t want = wanted.load();
        wait = 0;
        if (want == taken) return key;
        if (const uint64_t more = (now - since) / kEveryMs; left + more >= (uint64_t)kBurst) { left = kBurst; since = now; }
        else { left += (int)more; since += more * kEveryMs; }
        if (!left) { wait = kEveryMs - (now - since); return key; }
        left--;
        taken = want;
        return ++key;
    }

private:
    std::atomic<uint32_t> wanted{0};
    uint32_t taken = 0, key = 0;   // UI thread, as the rest
    int left = kBurst;
    uint64_t since = 0;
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
