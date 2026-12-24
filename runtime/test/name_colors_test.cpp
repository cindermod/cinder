// ui/name_colors.h: how long a name keeps the colour a plugin gave it, and that another server has its own.
// sh test/name_colors_test.sh (from runtime).
#include "ui/name_colors.h"
#include <cstdio>

static int bad = 0, all = 0;
static void check(const char* what, int32_t got, int32_t want) {
    all++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %d\n    want %d\n", what, got, want);
}

int main() {
    NameColors colors;
    uint64_t now = 100000, open = 1;
    int asked = 0;
    auto guild = [&] { return open; };
    auto says = [&](int32_t c) { return [&asked, c](int32_t* rgb) { asked++; *rgb = c; return true; }; };
    auto busy = [&](int32_t*) { asked++; return false; };
    auto get = [&](auto ask, const char* kind = "mention") { return colors.get(kind, "Alice", now, guild, ask); };

    check("no answer yet", get(busy), -1);
    check("an answer", get(says(5)), 5);
    now += 2999;
    asked = 0;
    check("kept for 3 s", get(says(6)), 5);
    check("... without asking", asked, 0);
    check("another kind of name is another one", get(busy, "roleHeader"), -1);
    now += 1;
    check("then asked again, and kept while there is no answer", get(busy), 5);
    now += 6999;
    check("... until it is 10 s old", get(busy), 5);
    now += 1;
    check("... not longer", get(busy), -1);

    check("server 1", get(says(5)), 5);
    open = 2;
    check("another server: not the colour of the one before", get(busy), -1);
    check("... it has its own", get(says(7)), 7);
    open = 0;
    check("no server", get(busy), -1);
    open = 1;
    check("back in the first one", get(busy), 5);

    now += 3000;
    check("another server is opened while a plugin is asked: no old colour", get([&](int32_t*) { open = 2; return false; }), -1);
    open = 1;
    check("... and an answer isn't kept for either", get([&](int32_t* rgb) { open = 2; *rgb = 9; return true; }), 9);
    check("... server 2", get(busy), 7);
    open = 1;
    check("... server 1", get(busy), 5);
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
