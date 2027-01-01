// Which chat pane is the one in use (ui/ui_inject.cpp). A thread open beside its channel is a second pane, and both are
// drawn, in turns or together. Cinder's message box, buttons and open channel belong to one of them: to the pane that came
// last, then to the one somebody types in, clicks in or points at. Drawing alone never moves them, or each draw would ask
// for the next. Pointing is less than the rest: it says whose buttons and menus are meant, and not which channel is open.
#pragma once
#include <cstdint>
#include <string>

struct ChatPanes {
    static constexpr int kMax = 4;
    static constexpr uint64_t kGoneMs = 1000;   // not drawn for so long while another one is: closed, or left alone
    struct Pane {
        const void* key = nullptr;   // where the pane is in memory; a closed one's place can be taken by the next
        uint64_t channel = 0, drawn = 0;
        std::string text;            // its message box
        int alone = 0;               // draws since the one in use was drawn
        bool gone = false;           // closed, as far as one can tell. Its place stays known, so that a late draw is no news
    } panes[kMax];
    int used = -1;
    bool pointed = false;   // the one in use is only pointed at so far
    bool moved = false;   // another page was opened (the window's title): the pane that shows now says so, old or not

    struct Draw { int slot; bool in_use, report; };   // report: another pane or channel is in use now, or `moved`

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
        if (fresh) p = {key, channel, now, {}, 0, false};
        p.gone = false;
        if (text && p.text != *text) p.text = *text;
        p.drawn = now;
        if (at == used && !fresh) {
            for (Pane& other : panes) other.alone = 0;
            const bool again = moved || (typed && pointed);
            if (typed) pointed = false;
            moved = false;
            return {at, true, again};
        }
        p.alone++;
        const bool left = used >= 0 && now - panes[used].drawn >= kGoneMs;
        if (!fresh && !typed && !back && !(p.alone >= 2 && (moved || used < 0 || left))) return {at, false, false};
        if (left && at != used) {
            panes[used].gone = true;
            panes[used].text.clear();
        }
        take(at);
        return {at, true, true};
    }
    // The window has another title: maybe another page. Draws from before don't count for who shows now.
    void title_changed() {
        moved = true;
        for (Pane& p : panes) p.alone = 0;
    }
    // Somebody points at the pane in place `slot`, or (click) clicks in it. False: nothing new, or there is none.
    bool use(int slot, bool click) {
        if (slot < 0 || slot >= kMax || !panes[slot].key || (slot == used && !(click && pointed))) return false;
        if (slot != used) take(slot);
        pointed = !click;
        return true;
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
        for (Pane& p : panes) p.alone = 0;
    }
};
