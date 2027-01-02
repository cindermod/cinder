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

// Where the chats are, for a press anywhere in one: the element around a chat is Phoenix's. A chat's message rows are as
// wide as it, its box's buttons stay in the box's first line, nothing of the chat is below the box, and the chats' headers
// are as high as the channel's. Every listener gets a press twice: first all of them ("capture"), then again ("bubble").
// A menu of Discord's lets a press through to them, but what is under it isn't hovered: each box has a layer without
// a look that reaches over the whole chat, and a press that no layer and no row feels is one on something over them.
struct ChatAreas {
    struct Span { float left = 0, right = 0; } spans[4];
    float head_top = 0, head_bottom = 0;   // both 0: no header seen
    bool open = false;                     // a layer or a row feels the press: nothing is over the chat there
    bool covered = false;                  // the press is over a row, which says it isn't pressed: something is over it
    bool reach[2] = {};                    // a layer has felt a press in the messages / in the box: it isn't clipped there
    bool felt = false;                     // a layer, this time
    bool told = true;                      // the last press went round already. (One that a menu took never does)
    uint64_t at = 0;                       // when it was (ms; the clock may tick while it goes round)
    enum Hit { kNo, kIn, kUnsure };

    void start(uint64_t now) {
        if (told || now - at > 50) open = covered = felt = told = false;
        at = now;
    }
    void header(const float b[4], uint64_t now) {
        start(now);
        if (b[3] > 0) { head_top = b[1] - b[3] / 2; head_bottom = b[1] + b[3] * 1.5f; }
    }
    void layer(bool hovered, uint64_t now) {
        start(now);
        if (hovered) open = felt = true;
    }
    void row(const float b[4], bool hovered, float x, float y, uint64_t now) {
        start(now);
        if (!(b[2] > 0)) return;   // (not a number either)
        const float right = b[0] + b[2];
        if (x >= b[0] && x < right && y >= b[1] && y < b[1] + b[3] && y >= head_bottom) (hovered ? open : covered) = true;
        Span next[4];
        next[0] = {b[0], right};
        int n = 1;   // a span it crosses is an older one: the window or the chat beside it changed
        for (const Span& s : spans)
            if (s.right > s.left && (s.right <= b[0] || s.left >= right) && n < 4) next[n++] = s;
        memcpy(spans, next, sizeof spans);
    }
    // Whether the press is in the chat whose box has its buttons at `bar` {x, y, w, h}. kUnsure: it is beside the boxes'
    // buttons, and this chat has no rows to say how wide it is. Or nothing felt it, and no layer has been felt there yet.
    Hit press(const float bar[4], float x, float y) {
        told = true;
        const bool box = y >= bar[1] - bar[3] / 2;
        if (!box && (head_bottom <= 0 || y < head_top)) return kNo;
        if (felt) reach[box] = true;
        if (!open && (covered || reach[box])) return kNo;
        bool other = false;
        for (const Span& s : spans) {
            if (!(s.right > s.left)) continue;
            const bool in = x >= s.left && x < s.right;
            if (bar[0] >= s.left && bar[0] + bar[2] <= s.right) return !in ? kNo : open ? kIn : kUnsure;
            other |= in;
        }
        return box && !other ? kUnsure : kNo;
    }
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
