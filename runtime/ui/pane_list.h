// The chat panes Cinder has seen, with the channel each shows (ui/click_actions.cpp): a thread open
// beside its channel is a pane of its own, and an edit or reply must start in the message's own pane.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <unordered_map>
#include <array>

// Whether a value read from Phoenix can be a Discord id: its top 42 bits are milliseconds since
// 2015, from Discord's launch to well ahead.
inline bool plausible_snowflake(uint64_t id) {
    uint64_t ms = id >> 22;
    return ms >= 1000ull * 60 * 60 * 24 * 30 && ms <= 1000ull * 60 * 60 * 24 * 365 * 40;
}

struct PaneList {
    static constexpr size_t kMax = 8, kHandle = 0x20;
    struct Pane { uint64_t channel; uint8_t handle[kHandle]; } panes[kMax] = {};   // newest first; channel 0: none

    // The pane `handle` shows `channel` now: what was known of either is replaced.
    void note(uint64_t channel, const uint8_t handle[kHandle]) {
        if (!channel) return;
        if (panes[0].channel == channel && memcmp(panes[0].handle, handle, kHandle) == 0) return;
        Pane next[kMax] = {};
        next[0].channel = channel;
        memcpy(next[0].handle, handle, kHandle);
        size_t n = 1;
        for (const Pane& p : panes)
            if (p.channel && p.channel != channel && memcmp(p.handle, handle, kHandle) != 0 && n < kMax) next[n++] = p;
        memcpy(panes, next, sizeof panes);
    }
    // The pane that shows `channel`; false (and `handle` as it was) when none is known.
    bool find(uint64_t channel, uint8_t handle[kHandle]) const {
        for (const Pane& p : panes)
            if (channel && p.channel == channel) { memcpy(handle, p.handle, kHandle); return true; }
        return false;
    }
};

// The chat pane each message was last drawn in, for the systems where a row says its pane but not its channel (Windows).
struct RowPanes {
    static constexpr size_t kMost = 1024;   // twice: the newest, and those before them
    using Handle = std::array<uint8_t, PaneList::kHandle>;
    std::unordered_map<uint64_t, Handle> now, before;
    void note(uint64_t message, const uint8_t handle[PaneList::kHandle]) {
        if (now.size() >= kMost && !now.count(message)) { before = std::move(now); now.clear(); }
        memcpy(now[message].data(), handle, PaneList::kHandle);
    }
    // False (and `handle` as it was) when the message wasn't drawn.
    bool find(uint64_t message, uint8_t handle[PaneList::kHandle]) const {
        for (const auto* rows : {&now, &before})
            if (auto it = rows->find(message); it != rows->end()) { memcpy(handle, it->second.data(), PaneList::kHandle); return true; }
        return false;
    }
    void forget(uint64_t message) { now.erase(message); before.erase(message); }
};

// Runs a command on a message in its own pane (`own`, nullptr when that isn't known), else in the one drawn last (`last`,
// nullptr for none). run(pane) gives 0 for done and kPaneGone when that pane is closed: then forget() is called, and the
// one drawn last gets one try, unless it is the same. kNoPane: there is none to try.
constexpr uintptr_t kPaneGone = 1, kNoPane = (uintptr_t)-3;
template <class Run, class Forget>
uintptr_t run_in_pane(const uint8_t* own, const uint8_t* last, Run&& run, Forget&& forget) {
    if (!own) return last ? run(last) : kNoPane;
    const uintptr_t rc = run(own);
    if (rc != kPaneGone) return rc;
    forget();
    return last && memcmp(own, last, PaneList::kHandle) != 0 ? run(last) : rc;
}
