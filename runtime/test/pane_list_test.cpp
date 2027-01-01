// ui/pane_list.h: which chat pane a message click's edit or reply goes to (ui/click_actions.cpp).
// Run from runtime/: sh test/pane_list_test.sh
#include <cstdio>
#include <string>
#include "ui/pane_list.h"

static int fails = 0, total = 0;
static void check(const char* name, bool ok) {
    total++;
    if (!ok) fails++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}
struct Handle { uint8_t b[PaneList::kHandle]; };
static Handle handle(uint8_t n) { Handle h; memset(h.b, n, sizeof h.b); return h; }
// The pane found for a channel by its number, 0 when none.
static int found(const PaneList& l, uint64_t channel) {
    Handle h = handle(0);
    return l.find(channel, h.b) ? h.b[0] : 0;
}

int main() {
    PaneList l;
    check("nothing known", !found(l, 1) && !found(l, 0));
    l.note(10, handle(1).b);
    l.note(20, handle(2).b);
    check("a channel and its thread, side by side", found(l, 10) == 1 && found(l, 20) == 2 && !found(l, 30));
    l.note(30, handle(1).b);
    check("a pane that switched channels is not the old one's", found(l, 30) == 1 && !found(l, 10) && found(l, 20) == 2);
    l.note(30, handle(3).b);
    check("a channel opened in another pane", found(l, 30) == 3);
    l.note(0, handle(4).b);
    check("a pane without a channel is not kept", !found(l, 0) && found(l, 30) == 3);
    for (int i = 0; i < 20; i++) l.note(100 + i, handle((uint8_t)(100 + i)).b);
    check("the newest 8 are kept", found(l, 119) == 119 && found(l, 112) == 112 && !found(l, 111) && !found(l, 30));
    Handle h = handle(7);
    check("not found leaves the handle alone", !l.find(5, h.b) && h.b[0] == 7);

    RowPanes r;
    r.note(1, handle(1).b);
    r.note(2, handle(2).b);
    for (int i = 0; i < 1500; i++) r.note(1000 + i, handle(3).b);
    Handle g = handle(9);
    check("each message's own pane", r.find(1, g.b) && g.b[0] == 1 && r.find(2, g.b) && g.b[0] == 2 && r.find(2499, g.b) && g.b[0] == 3);
    r.note(1, handle(4).b);
    check("drawn in another pane since", r.find(1, g.b) && g.b[0] == 4);
    for (int i = 0; i < 3000; i++) r.note(5000 + i, handle(3).b);
    check("old ones go, and not found leaves the handle alone", !r.find(2, g.b) && g.b[0] == 4 && r.now.size() + r.before.size() <= 2048);

    // Reply and Edit: the message's own pane, and the one drawn last when that is closed.
    const Handle own = handle(1), last = handle(2);
    std::string tried;
    int closed = 0, forgotten = 0;
    const auto go = [&](const uint8_t* mine, const uint8_t* newest) {
        tried.clear();
        return run_in_pane(mine, newest, [&](const uint8_t* p) { tried += (char)('0' + p[0]); return p[0] == closed ? kPaneGone : (uintptr_t)0; },
                           [&] { forgotten++; r.forget(1); });
    };
    check("its own pane, and no other", go(own.b, last.b) == 0 && tried == "1" && !forgotten);
    check("not drawn: the one drawn last", go(nullptr, last.b) == 0 && tried == "2");
    check("none at all", go(nullptr, nullptr) == kNoPane && tried.empty());
    closed = 1;
    r.note(1, own.b);
    check("its pane is closed: forgotten, and the one drawn last", go(own.b, last.b) == 0 && tried == "12" && forgotten == 1 && !r.find(1, g.b));
    check("the same one isn't tried twice", go(own.b, own.b) == kPaneGone && tried == "1");
    check("closed, and there is no other", go(own.b, nullptr) == kPaneGone && tried == "1");
    closed = 2;
    check("the one drawn last is closed: one try", go(nullptr, last.b) == kPaneGone && tried == "2");

    {
        const float left[4] = {500, 667, 190, 32}, right[4] = {1030, 667, 190, 32}, head[4] = {500, 89, 200, 32};
        ChatAreas a;
        const auto press = [&](float x, float y) {
            a.header(head, 1);
            a.layer(true, 1);
            a.row((const float[4]){375, 300, 426, 60}, true, x, y, 1);
            a.row((const float[4]){801, 300, 464, 60}, true, x, y, 1);
            return std::array<int, 2>{a.press(left, x, y), a.press(right, x, y)};
        };
        const std::array<int, 2> first{ChatAreas::kIn, ChatAreas::kNo}, second{ChatAreas::kNo, ChatAreas::kIn}, none{};
        check("the edge between two chats that touch", press(800.5f, 690) == first && press(801, 690) == second);
        check("the outer edges", press(375, 690) == first && press(374, 690) == none && press(1264, 690) == second && press(1265, 690) == none);
        check("from the header down", press(400, 80) == first && press(400, 60) == none && press(900, 200) == second);
        a.header(head, 5);
        a.row((const float[4]){375, 300, 426, 60}, false, 400, 320, 5);   // a menu is over the message, and takes the press
        a.header(head, 900);
        a.row((const float[4]){375, 300, 426, 60}, true, 400, 320, 900);
        check("a press that a menu took says nothing about the next", a.press(left, 400, 320) == ChatAreas::kIn);
        a.layer(true, 1000);
        a.row((const float[4]){375, 300, 426, 60}, true, 400, 320, 1001);
        check("the clock ticks while the press goes round", a.press(left, 400, 690) == ChatAreas::kIn);
        a.reach[0] = a.reach[1] = false;
        const auto under = [&](float x, float y, uint64_t at) {   // nothing feels the press, and no message is there
            a.row((const float[4]){801, 300, 464, 60}, false, x, y, at);
            return std::array<int, 2>{a.press(left, x, y), a.press(right, x, y)};
        };
        check("nothing feels it, and no layer has been felt there: not certain in that chat", under(900, 690, 20) == std::array<int, 2>{ChatAreas::kNo, ChatAreas::kUnsure} && under(900, 500, 21) == std::array<int, 2>{ChatAreas::kNo, ChatAreas::kUnsure});
        a.layer(true, 30);
        check("a layer feels it between two messages", a.press(right, 900, 500) == ChatAreas::kIn);
        check("from then on a press there that nothing feels is a menu's, in the box it still isn't certain", under(900, 500, 40) == none && under(900, 690, 41)[1] == ChatAreas::kUnsure);
        a.layer(true, 50);
        a.press(left, 400, 690);
        check("and in the box", under(900, 690, 60) == none);
        ChatAreas wide;   // the thread was closed, and the channel is as wide as both
        wide.row((const float[4]){801, 300, 464, 60}, true, 0, 0, 1);
        wide.press(left, 0, 0);
        wide.layer(true, 2);
        wide.row((const float[4]){375, 300, 890, 60}, true, 900, 690, 2);
        check("a closed chat's place is the other's", wide.press((const float[4]){1030, 667, 190, 32}, 900, 690) == ChatAreas::kIn && wide.spans[1].right == 0);
        ChatAreas no;
        no.start(1);
        check("no rows and no header: only a press beside the boxes, and not certain", no.press(left, 460, 690) == ChatAreas::kUnsure && no.press(left, 460, 300) == ChatAreas::kNo);
    }

    check("message ids", plausible_snowflake(200000000000000001ull) && plausible_snowflake(175928847299117063ull));
    check("no ids: small numbers, pointers, all ones", !plausible_snowflake(0) && !plausible_snowflake(48) &&
          !plausible_snowflake(0x7f1234567890ull) && !plausible_snowflake(~0ull));
    printf("%d/%d\n", total - fails, total);
    return fails ? 1 : 0;
}
