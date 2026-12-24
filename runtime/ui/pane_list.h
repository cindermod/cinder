// The chat panes Cinder has seen, with the channel each shows (ui/click_actions.cpp): a thread open
// beside its channel is a pane of its own, and an edit or reply must start in the message's own pane.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

// Whether a value read from Phoenix can be a Discord id: its top 42 bits are milliseconds since
// 2015, from Discord's launch to well ahead.
inline bool plausible_snowflake(uint64_t id) {
    uint64_t ms = id >> 22;
    return ms >= 1000ull * 60 * 60 * 24 * 30 && ms <= 1000ull * 60 * 60 * 24 * 365 * 40;
}

struct PaneList {
    static constexpr size_t kMax = 8, kHandle = 0x20;
    // view: the pane itself (ChatPaneView), to ask it again what it shows. It may be gone by then.
    struct Pane { uint64_t channel; uint8_t handle[kHandle]; const void* view; } panes[kMax] = {};   // newest first; channel 0: none

    // The pane `handle` shows `channel` now: what was known of either is replaced.
    void note(uint64_t channel, const uint8_t handle[kHandle], const void* view) {
        if (!channel) return;
        if (panes[0].channel == channel && memcmp(panes[0].handle, handle, kHandle) == 0 && panes[0].view == view) return;
        Pane next[kMax] = {};
        next[0].channel = channel;
        memcpy(next[0].handle, handle, kHandle);
        next[0].view = view;
        size_t n = 1;
        for (const Pane& p : panes)
            if (p.channel && p.channel != channel && memcmp(p.handle, handle, kHandle) != 0 && n < kMax) next[n++] = p;
        memcpy(panes, next, sizeof panes);
    }
    // The pane that shows `channel`, asked again now: shows(view) is the channel a pane shows, 0 when that can't be
    // told. A pane that went on to a channel without a message box isn't noted again. False (and `handle` as it was)
    // when none is known for certain.
    template <class Shows>
    bool find(uint64_t channel, uint8_t handle[kHandle], Shows shows) const {
        for (const Pane& p : panes)
            if (channel && p.channel == channel && shows(p.view) == channel) { memcpy(handle, p.handle, kHandle); return true; }
        return false;
    }
};
