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
// A pane, as far as it is asked: the channel it shows now.
static uint64_t views[256];
static void note(PaneList& l, uint64_t channel, uint8_t n) {
    views[n] = channel;
    l.note(channel, handle(n).b, &views[n]);
}
// The pane found for a channel by its number, 0 when none.
static int found(const PaneList& l, uint64_t channel) {
    Handle h = handle(0);
    return l.find(channel, h.b, [](const void* view) { return *(const uint64_t*)view; }) ? h.b[0] : 0;
}

int main() {
    PaneList l;
    check("nothing known", !found(l, 1) && !found(l, 0));
    note(l, 10, 1);
    note(l, 20, 2);
    check("a channel and its thread, side by side", found(l, 10) == 1 && found(l, 20) == 2 && !found(l, 30));
    note(l, 30, 1);
    check("a pane that switched channels is not the old one's", found(l, 30) == 1 && !found(l, 10) && found(l, 20) == 2);
    note(l, 30, 3);
    check("a channel opened in another pane", found(l, 30) == 3);
    note(l, 0, 4);
    check("a pane without a channel is not kept", !found(l, 0) && found(l, 30) == 3);
    for (int i = 0; i < 20; i++) note(l, 100 + i, (uint8_t)(100 + i));
    check("the newest 8 are kept", found(l, 119) == 119 && found(l, 112) == 112 && !found(l, 111) && !found(l, 30));
    Handle h = handle(7);
    check("not found leaves the handle alone", !l.find(5, h.b, [](const void*) { return (uint64_t)5; }) && h.b[0] == 7);
    views[119] = 7;
    check("a pane that went on without being noted again is not taken", !found(l, 119) && !found(l, 7) && found(l, 118) == 118);
    views[118] = 0;
    check("nor one that can't say what it shows", !found(l, 118));

    check("message ids", plausible_snowflake(200000000000000001ull) && plausible_snowflake(175928847299117063ull));
    check("no ids: small numbers, pointers, all ones", !plausible_snowflake(0) && !plausible_snowflake(48) &&
          !plausible_snowflake(0x7f1234567890ull) && !plausible_snowflake(~0ull));
    printf("%d/%d\n", total - fails, total);
    return fails ? 1 : 0;
}
