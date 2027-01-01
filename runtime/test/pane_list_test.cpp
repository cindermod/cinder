// ui/pane_list.h: which chat pane a message click's edit or reply goes to (ui/click_actions.cpp).
// Run from runtime/: sh test/pane_list_test.sh
#include <cstdio>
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

    check("message ids", plausible_snowflake(200000000000000001ull) && plausible_snowflake(175928847299117063ull));
    check("no ids: small numbers, pointers, all ones", !plausible_snowflake(0) && !plausible_snowflake(48) &&
          !plausible_snowflake(0x7f1234567890ull) && !plausible_snowflake(~0ull));
    printf("%d/%d\n", total - fails, total);
    return fails ? 1 : 0;
}
