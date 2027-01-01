// core/page_title.h: which window's title says what is open. Build and run test/page_title_test.sh from runtime/.
#include <cstdio>
#include "core/page_title.h"

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

int main() {
    int a, b;
    bool open = true;
    auto alive = [&](void*) { return open; };
    PageWindow w;
    check("the updater's title is not a page", !w.take(&b, L"Discord Updater", alive) && !w.main);
    check("an empty title is not one", !w.take(&b, L"", alive));
    check("the end alone is not one", !page_title_ours(L" - Discord"));
    check("a channel", w.take(&a, L"#general | server - Discord", alive));
    check("a page without a name", w.take(&a, L"Discord", alive));
    check("another window's title is left alone", !w.take(&b, L"Call - Discord", alive));
    check("the main one still counts", w.take(&a, L"Friends - Discord", alive));
    open = false;
    check("once it is gone, the next one is the main one", w.take(&b, L"Friends - Discord", alive) && w.main == &b);
    if (!g_bad) printf("ALL PASS\n");
    return g_bad ? 1 : 0;
}
