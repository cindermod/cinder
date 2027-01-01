// ui/refresh_gate.h: an open modal is redrawn at once for the first change, then at most every
// kGapMs, once more after the last, and never while none is open. The loop below does what
// ui/modal.cpp does with its message and its timer.
//   sh test/refresh_gate_test.sh   (from runtime/)
#include "ui/refresh_gate.h"
#undef NDEBUG
#include <cassert>
#include <cstdio>
#include <vector>

struct Ui {
    RefreshGate gate{RefreshGate::kGapMs};
    bool open = true;
    bool posted = false;
    uint64_t timer = 0;   // when it fires, 0: none
    std::vector<uint64_t> redraws;
    int posts = 0;

    void change() { if (gate.ask(open)) { posted = true; posts++; } }
    void close() { open = false; timer = 0; gate.drop(); }
    void woken(uint64_t now) {
        if (!open) { gate.drop(); return; }
        if (uint64_t wait = gate.wait(now)) { timer = now + wait; return; }
        gate.begin(now);
        redraws.push_back(now);
    }
    void tick(uint64_t now) {
        if (posted) { posted = false; woken(now); }
        if (timer && now >= timer) { timer = 0; woken(now); }
    }
};

int main() {
    {   // a plugin is switched on while its rows are drawn: they ask again, but not for ever
        DecoRetry r;
        assert(!r.missed(0));             // nothing has changed yet
        r.changed(7);
        assert(r.missed(6) && r.missed(0));
        assert(!r.missed(7) && !r.missed(9));   // has this change already: only a presence since
        for (int i = 2; i < DecoRetry::kTries; i++) assert(r.missed(6));
        assert(!r.missed(6));
        r.changed(8);                     // the next change starts over
        assert(r.missed(7));
    }
    {   // the bar over a message, when each of its frames asks for the next one: five a second, never more
        RefreshGate gate{200};
        int frames = 0;
        uint64_t timer = 0;
        gate.ask(true);
        for (uint64_t t = 1; t <= 10000; t++) {
            if (t != 1 && t != timer) continue;
            if (const uint64_t wait = gate.wait(t)) { timer = t + wait; continue; }
            gate.begin(t);
            frames++;
            assert(gate.ask(true) && !gate.ask(true));
            timer = t + 1;
        }
        printf("a bar that always asks again: %d frames in 10 s\n", frames);
        assert(frames == 50);
    }
    {   // one picture: at once
        Ui ui;
        ui.change();
        ui.tick(10);
        assert(ui.redraws == std::vector<uint64_t>{10});
        for (uint64_t t = 11; t < 5000; t++) ui.tick(t);
        assert(ui.redraws.size() == 1);   // and nothing more by itself
    }
    {   // 240 pictures in 3 seconds
        Ui ui;
        uint64_t last = 0;
        for (uint64_t t = 1; t < 6000; t++) {
            if (t <= 3000 && t % 12 == 0) { ui.change(); last = t; }
            ui.tick(t);
        }
        printf("240 changes in 3 s: %zu redraws, %d wake-ups\n", ui.redraws.size(), ui.posts);
        assert(ui.redraws.size() <= 8);
        for (size_t i = 1; i < ui.redraws.size(); i++) assert(ui.redraws[i] - ui.redraws[i - 1] >= RefreshGate::kGapMs);
        assert(ui.redraws.back() >= last && ui.redraws.back() <= last + RefreshGate::kGapMs);   // the last one shows
    }
    {   // closed: nothing, also for one that was waiting, and it works again when the next one opens
        Ui ui;
        ui.change(); ui.tick(100);
        ui.change(); ui.tick(150);
        assert(ui.timer);
        ui.close();
        for (uint64_t t = 151; t < 3000; t++) { if (t % 100 == 0) ui.change(); ui.tick(t); }
        assert(ui.redraws.size() == 1 && ui.posts == 2);
        ui.open = true;
        ui.change(); ui.tick(3000);
        assert(ui.redraws.size() == 2 && ui.redraws.back() == 3000);
    }
    {   // closed between the change and the UI thread waking
        Ui ui;
        ui.change();
        ui.open = false;
        ui.tick(5);
        assert(ui.redraws.empty());
        ui.open = true;
        ui.change(); ui.tick(6);
        assert(ui.redraws.size() == 1);
    }
    {   // a change during the redraw asks again
        Ui ui;
        ui.change(); ui.tick(1);
        ui.change();
        for (uint64_t t = 2; t < 1000; t++) ui.tick(t);
        assert(ui.redraws.size() == 2);
    }
    {
        WheelRefresh wheel;
        assert(!wheel.take());   // key alone
        wheel.note(0); wheel.note(1);
        assert(wheel.take() && !wheel.take());
        for (uint64_t t = 2; t < 1000; t++) { wheel.note(t); assert(!wheel.take()); }
        wheel.note(999 + RefreshGate::kGapMs);
        assert(wheel.take());
        wheel = {};
        wheel.note(1000 + RefreshGate::kGapMs);
        assert(wheel.take());   // another window
    }
    puts("refresh gate ok");
}
