// ui/key_settle.h: when a keybind's queued Reply / Edit runs after a jump (ui/click_actions.cpp).
// Run from runtime/: sh test/key_settle_test.sh
#include <cstdio>
#include "ui/key_settle.h"

static int fails = 0, total = 0;
static void check(const char* name, unsigned long long got, unsigned long long want) {
    total++;
    if (got != want) { fails++; printf("FAIL %s: got %llu, want %llu\n", name, got, want); }
    else printf("PASS %s\n", name);
}

int main() {
    const uint64_t N = KeySettle::kNone;
    uint64_t in = 0;
    {
        KeySettle k;
        check("no jump: runs now", k.queue(1000, 0, &in), 1000);
        check("... and the move is posted now", in, 0);
    }
    {
        // Ctrl+Up held: the 11th press jumps (settle 400), the next presses come every 30 ms.
        KeySettle k;
        check("the jumping press runs after its settle", k.queue(1000, 400, &in), 1400);
        check("... a move posted in 400 ms", in, 400);
        check("the next press (no jump) waits for the same settle", k.queue(1030, 0, &in), 1400);
        check("... and posts nothing more (the first move finds it)", in, N);
        check("a press later in the settle: still then", k.queue(1390, 0, &in), 1400);
        check("... nothing more posted", in, N);
        check("a press after the settle: now", k.queue(1400, 0, &in), 1400);
        check("... posted now", in, 0);
        check("well after: now", k.queue(5000, 0, &in), 5000);
        check("... posted now", in, 0);
    }
    {
        KeySettle k;
        k.queue(1000, 400, &in);
        check("a second jump inside the settle moves the deadline out", k.queue(1200, 400, &in), 1600);
        check("... and posts a move for then", in, 400);
        check("a press after it waits for the later one", k.queue(1300, 0, &in), 1600);
        check("... nothing more posted", in, N);
    }
    {
        KeySettle k;
        k.queue(1000, 400, &in);
        check("a jump with a shorter settle doesn't pull the deadline in", k.queue(1100, 100, &in), 1400);
        check("... nothing more posted", in, N);
    }
    {
        KeySettle k;
        check("a settle over 2 s is capped", k.queue(1000, 60000, &in), 3000);
        check("... posted in 2 s", in, 2000);
    }
    printf("\n%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
