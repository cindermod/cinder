// ui/chat_panes.h: which chat pane is the one in use, with a thread open beside its channel.
#include <cstdio>
#include "ui/chat_panes.h"

static int bad = 0;
static void check(const char* what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }

int main() {
    const int a = 1, b = 2, c = 3;   // three panes' places in memory
    const std::string none, hi = "hi";
    {
        ChatPanes p;
        uint64_t now = 5000;
        check("the first pane is the one in use", p.draw(&a, 10, &none, now).report);
        check("drawn again: nothing new", !p.draw(&a, 10, &none, now += 16).report);
        check("a thread opens beside it", p.draw(&b, 11, &none, now += 16).report);
        int reports = 0;
        for (int i = 0; i < 1000; i++) {   // as Windows draws them: both, over and over
            reports += p.draw(&a, 10, &none, now += 8).report;
            reports += p.draw(&b, 11, &none, now += 8).report;
        }
        int again = 0;
        for (int i = 0; i < 2; i++) {   // an unread count in the title, before either pane is drawn
            p.title_changed();
            again += p.draw(i ? &a : &b, i ? 10 : 11, &none, now += 8).report;
            again += p.draw(i ? &b : &a, i ? 11 : 10, &none, now += 8).report;
        }
        check("another title with both there: the one in use says so again, whichever is drawn first", again == 2 && p.panes[p.used].channel == 11);
        check("both drawn in turns, 1000 times: nobody is told anything", reports == 0 && p.panes[p.used].channel == 11);
        for (int i = 0; i < 20; i++) reports += p.draw(&a, 10, &none, now += 16).report;   // a sticker moves in the channel
        reports += p.draw(&b, 11, &none, now += 16).report;
        check("one of them drawn a few times alone: still nothing", reports == 0);
        check("somebody types in the channel's box", p.draw(&a, 10, &hi, now += 16).report && p.panes[p.used].channel == 10);
        check("... and the thread stays as it was", !p.draw(&b, 11, &none, now += 16).in_use);
        check("pointing at a button of the thread's", p.use(p.find(11), false) && p.panes[p.used].text == none);
        reports = 0;
        for (int i = 0; i < 100; i++) {
            reports += p.use(p.find(11), false);
            reports += p.draw(&a, 10, &hi, now += 8).report;
            reports += p.draw(&b, 11, &none, now += 8).report;
        }
        check("... and while it stays there: once", reports == 0);
        check("a click there says more than pointing, once", p.use(p.find(11), true) && !p.use(p.find(11), true) && !p.use(p.find(11), false) && !p.pointed);
        check("pointing at the channel's and typing in it", p.use(p.find(10), false) && p.draw(&a, 10, &none, now += 8).report && !p.pointed);
        p.draw(&a, 10, &hi, now += 8);
        p.use(p.find(11), true);
        p.draw(&b, 11, &none, now += 8);
        check("its text is the one in use, the channel's is kept", p.panes[p.find(10)].text == hi);
        // the thread is closed, which nothing says
        for (int i = 0; i < 3; i++) p.draw(&a, 10, &hi, now += 16);
        check("just after: not yet", p.panes[p.used].channel == 11);
        ChatPanes::Draw d = p.draw(&a, 10, &hi, now += 1000);
        check("a second later a redraw is asked for, once", d.ask && !d.report && !p.draw(&a, 10, &hi, now += 16).ask);
        check("no answer: the channel is the one in use", p.draw(&a, 10, &hi, now += 300).report && p.panes[p.used].channel == 10);
        check("... and the thread is forgotten", p.find(11) == -1);
        check("it was only still: drawn again it is known, and no news", !p.draw(&b, 11, &hi, now += 16).report && p.find(11) >= 0);
    }
    {
        ChatPanes p;
        uint64_t now = 5000;
        p.draw(&a, 10, &none, now);
        check("another channel in the same pane", p.draw(&a, 12, &none, now += 16).report);
        check("a pane in the place of a closed one", p.draw(&a, 13, nullptr, now += 16).report && !p.draw(&a, 13, nullptr, now += 16).report);
        p.title_changed();
        check("back from Friends to the same channel: told again, once", p.draw(&a, 13, &none, now += 16).report && !p.draw(&a, 13, &none, now += 16).report);
        p.draw(&b, 14, &none, now += 16);
        p.title_changed();
        p.draw(&a, 13, &none, now += 16);
        check("back to a pane that was kept: a redraw is asked for", p.draw(&a, 13, &none, now += 16).ask);
        check("... and the other one isn't drawn", p.draw(&a, 13, &none, now += 300).report);
        p.draw(&b, 14, &none, now += 5000);
        p.draw(&b, 14, &none, now += 16);
        p.title_changed();
        check("... or after a while, with its first draw", p.draw(&a, 13, &none, now += 5000).report);
    }
    {
        ChatPanes p;
        uint64_t now = 5000;
        p.draw(&a, 10, &none, now);
        for (int i = 0; i < 40; i++) p.draw((const char*)&c + i * 64, 100 + i, &none, now += 16);
        const uint16_t last = p.panes[p.used].opened;
        const int place = p.used;
        p.draw(p.panes[place].key, 500, &none, now += 16);
        check("another channel in a pane's place is another opening", !p.is(place, last) && p.is(place, (uint16_t)(last + 1)) && !p.is(-1, 0) && !p.is(4, 0));
        p.draw(p.panes[place].key, 139, &none, now += 16);
        check("more panes than places: the newest is in use", p.panes[p.used].channel == 139 && p.find(10) == -1 && p.find(139) == p.used);
        check("no channel is none", p.find(0) == -1 && !p.use(-1, true) && !p.use(ChatPanes::kMax, true));
    }
    {
        ChatPanes p;   // the channel is still, and the cursor blinks in the thread beside it, which isn't the one in use
        uint64_t now = 5000;
        p.draw(&a, 10, &none, now);
        p.draw(&b, 11, &none, now += 16);
        p.use(p.find(10), true);
        int asks = 0, reports = 0;
        for (int i = 0; i < 1200; i++) {   // ten minutes
            ChatPanes::Draw d = p.draw(&b, 11, &none, now += 500);
            asks += d.ask; reports += d.report;
            if (d.ask) {   // the redraw draws both
                reports += p.draw(&b, 11, &none, now += 16).report;
                reports += p.draw(&a, 10, &none, now).report;
            }
        }
        check("a still pane stays the one in use, and is asked for ever less often", reports == 0 && p.panes[p.used].channel == 10 && asks > 5 && asks < 20);
    }
    return bad != 0;
}
