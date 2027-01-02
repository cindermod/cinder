// The search on the Plugins page (ui/plugin_search.h).
#include "ui/plugin_search.h"
#include <cstdio>

using plugin_search::place;

static int fails = 0;
static void check(const char* what, int got, int want) {
    if (got != want) fails++;
    printf("%s: %s\n", got == want ? "PASS" : "FAIL", what);
}

int main() {
    const char* other = "Adds a button to copy user's mention on the user context menu, works best with ValidUser.";
    check("the plugin with that name", place("ValidUser", "Choose Fix Unknown Mentions", "validuser"), 0);
    check("one that only mentions it comes after", place("CopyUserMention", other, "validuser"), 2);
    check("part of a name comes before a description", place("ValidUser", "", "valid"), 1);
    check("capitals don't matter", place("ValidUser", "", "VALIDUSER"), 0);
    check("not found", place("ValidUser", "Choose Fix Unknown Mentions", "spotify"), -1);
    check("nothing typed: no order of its own", place("ValidUser", nullptr, ""), place("CopyUserMention", other, ""));
    check("no description", place("ValidUser", nullptr, "spotify"), -1);
    printf("%d failed\n", fails);
    return fails != 0;
}
