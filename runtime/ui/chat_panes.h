// Which chat pane is the one in use (ui/ui_inject.cpp). A thread open beside its channel is a second pane, and both are
// drawn, in turns or together. Cinder's message box, buttons and open channel belong to one of them: to the pane that came
// last, then to the one somebody types in, clicks in or points at. Drawing alone never moves them, or each draw would ask
// for the next. Pointing is less than the rest: it says whose buttons and menus are meant, and not which channel is open.
#pragma once
#include <cstdint>
#include <string>

struct ChatPanes {
    static constexpr int kMax = 4;
    static constexpr uint64_t kGoneMs = 1000;    // not drawn for so long while another one is: closed, or only still
    static constexpr uint64_t kAnswerMs = 300;   // ... and not drawn so long after a redraw was asked for either: closed
    static constexpr uint64_t kAskMost = 60'000;
    struct Pane {
        const void* key = nullptr;   // where the pane is in memory; a closed one's place can be taken by the next
        uint64_t channel = 0, drawn = 0;
        std::string text;            // its message box
        int alone = 0;               // draws since the one in use was drawn
        bool gone = false;           // closed, as far as one can tell. Its place stays known, so that a late draw is no news
        uint16_t opened = 0;         // another number each time another pane or channel takes the place
    } panes[kMax];
    int used = -1;
    bool pointed = false;   // the one in use is only pointed at so far
    bool moved = false;     // another page was opened (the window's title): the pane that shows now says so, old or not
    uint64_t asked = 0, wait = kGoneMs;   // when a redraw was asked for, 0: not now. The next time it waits longer

    // report: another pane or channel is in use now, or `moved`. ask: a redraw has to show whether the one in use is there
    // typed: in the box of the one in use
    struct Draw { int slot; bool in_use, report, ask, typed = false; };

    // The pane `key` is drawn with `channel` open. text: what its message box has, nullptr when that isn't known.
    Draw draw(const void* key, uint64_t channel, const std::string* text, uint64_t now) {
        int at = 0;
        for (int i = 0; i < kMax; i++) {
            if (panes[i].key == key) { at = i; break; }
            if (i != used && (at == used || panes[i].drawn < panes[at].drawn)) at = i;   // else the oldest place
        }
        Pane& p = panes[at];
        const bool fresh = p.key != key || p.channel != channel, typed = !fresh && !p.gone && text && p.text != *text;
        const bool back = moved && now - p.drawn >= kGoneMs;
        if (fresh) p = {key, channel, now, {}, 0, false, (uint16_t)(p.opened + 1)};
        p.gone = false;
        if (text && p.text != *text) p.text = *text;
        p.drawn = now;
        if (at == used && !fresh) {
            for (Pane& other : panes) other.alone = 0;
            if (asked) wait = wait * 2 < kAskMost ? wait * 2 : kAskMost;   // it was only still
            asked = 0;
            const bool again = moved || (typed && pointed);
            if (typed) pointed = false;
            moved = false;
            return {at, true, again, false, typed};
        }
        p.alone++;
        if (fresh || typed || back || used < 0) { take(at); return {at, true, true, false}; }
        if (p.alone < 2) return {at, false, false, false};
        if (!asked) {
            if (!moved && now - panes[used].drawn < wait) return {at, false, false, false};
            asked = now;
            return {at, false, false, true};
        }
        if (now - asked < kAnswerMs) return {at, false, false, false};
        panes[used].gone = true;
        panes[used].text.clear();
        take(at);
        return {at, true, true, false};
    }
    // The window has another title: maybe another page. Draws from before don't count for who shows now.
    void title_changed() {
        moved = true;
        asked = 0;
        for (Pane& p : panes) p.alone = 0;
    }
    // Whether the pane in place `slot` is still the one that had the number `opened`.
    bool is(int slot, uint16_t opened) const { return slot >= 0 && slot < kMax && panes[slot].key && panes[slot].opened == opened; }
    // Somebody points at the pane in place `slot`, or (click) clicks in it. False: nothing new, or there is none.
    bool use(int slot, bool click) {
        if (slot < 0 || slot >= kMax || !panes[slot].key || (slot == used && !(click && pointed))) return false;
        if (slot != used) take(slot);
        pointed = !click;
        return true;
    }
    // Whether more than one is open, as far as one can tell.
    bool several() const {
        int n = 0;
        for (const Pane& p : panes) n += p.key && !p.gone;
        return n > 1;
    }
    // Where a pane with this channel is, -1 for none.
    int find(uint64_t channel) const {
        if (used >= 0 && panes[used].channel == channel) return used;
        int at = -1;
        for (int i = 0; i < kMax; i++)
            if (channel && !panes[i].gone && panes[i].channel == channel && (at < 0 || panes[i].drawn > panes[at].drawn)) at = i;
        return at;
    }

private:
    void take(int slot) {
        used = slot;
        moved = pointed = false;
        asked = 0;
        wait = kGoneMs;
        for (Pane& p : panes) p.alone = 0;
    }
};
