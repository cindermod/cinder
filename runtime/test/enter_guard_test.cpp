// core/enter_guard.h: what stays in the message box while JavaScript gives no answer.
#include "core/enter_guard.h"
#include <cstdio>

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    const std::vector<std::string> names{"tenor", "create friend invite", "tags"};
    for (const char* t : {"/tenor", "/tenor cat", "/tenor\ncat", "  /tenor cat", "\n\n\t /tenor", "/create friend invite", "/create friend invite now",
                          "/tags delete x", "\xC2\xA0/tenor cat", "/tenor\xE3\x80\x80" "cat", "                              /tenor cat"})
        { CHECK(enter_names_command(names, t)); if (!enter_names_command(names, t)) printf("  %s\n", t); }
    // Discord's own commands, a longer name, a path, a command in the middle: not Cinder's
    for (const char* t : {"", "/", "/gif cat", "/tenors", "/tenorcat", "/create friend", "tenor cat", "look: /tenor cat", "//tenor", "/ tenor", "/Tenor"})
        { CHECK(!enter_names_command(names, t)); if (enter_names_command(names, t)) printf("  %s\n", t); }
    CHECK(!enter_names_command({}, "/tenor cat"));
    CHECK(!enter_names_command({""}, "/ x"));

    // Discord counts characters, not bytes
    CHECK(enter_characters("") == 0);
    CHECK(enter_characters("abc") == 3);
    CHECK(enter_characters("\xE3\x81\x82\xC3\xA9" "a\xF0\x9F\x98\x80") == 4);

    // one limit for all questions of one Enter
    EnterWait w;
    CHECK(w.left(10000) == 2000);
    w.waited(10000, 11500);
    CHECK(w.left(11600) == 500);        // the next question, 100 ms later
    w.waited(11600, 12100);
    CHECK(w.left(12100) == 1);          // used up: the third doesn't wait
    CHECK(w.left(12101 + EnterWait::kSameEnterMs) == 2000);   // another Enter
    printf("enter_guard: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
