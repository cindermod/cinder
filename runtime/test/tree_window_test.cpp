// How high a plugin's window may be and which background it gets (ui/tree_window.h). Run from runtime/:
// sh test/tree_window_test.sh  or  test\tree_window_test.cmd
#include <cstdio>
#include "ui/tree_window.h"

static int fails = 0;
static void check(const char* name, bool ok) {
    fails += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

int main() {
    check("a low window: 96 px are left around it", window_max_height(600) == 504);
    check("a high window", window_max_height(1440) == 1344);
    check("never less than 240 px", window_max_height(300) == 240);
    check("Discord's height isn't known: no limit", window_max_height(0) == 0);

    const uint32_t own = 0x313338ff;
    check("a black theme", window_background(0x000000ff, own) == 0x000000ff);
    check("the dark theme", window_background(0x393a41ff, own) == 0x393a41ff);
    check("a light theme: its own", window_background(0xffffffff, own) == own);
    check("a light grey: its own", window_background(0xe3e5e8ff, own) == own);
    check("a see-through colour: its own", window_background(0x00000080, own) == own);
    printf("%d failed\n", fails);
    return fails != 0;
}
