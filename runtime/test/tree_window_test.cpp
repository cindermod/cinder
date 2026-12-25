// How high a plugin's window may be (ui/tree_window.h). Run from runtime/:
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
    printf("%d failed\n", fails);
    return fails != 0;
}
