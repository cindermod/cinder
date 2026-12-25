// ui/text_pool.h: the texts of plugins' elements. One plugin with ever-changing text must not blank what the others show.
#include <cstdio>
#include <string>
#include "ui/text_pool.h"

static int bad = 0, total = 0;
static void check(const char* what, bool ok) {
    total++;
    printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) bad++;
}

int main() {
    TextPool pool(100000);
    const char* name = pool.get("a name");
    check("a text is kept, and the same one each time", name && std::string(name) == "a name" && pool.get("a name") == name);
    int shown = 0;
    while (shown < 1000000 && pool.get("a clock: " + std::to_string(shown))) shown++;
    check("there is a limit", shown > 1000 && shown < 2000);
    check("what is known is still shown", pool.get("a name") == name && pool.get("a clock: 0"));
    check("and nothing new", !pool.get("another name"));
    TextPool small(1000);
    check("a very long text has no room, a short one after it does", !small.get(std::string(5000, 'x')) && small.get("x"));
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
