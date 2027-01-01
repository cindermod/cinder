// core/drawn_messages.h: which messages were drawn last. Run from runtime/: sh test/drawn_messages_test.sh
#include <cstdio>
#include "core/drawn_messages.h"

static int failed = 0;
static void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    failed += !ok;
}

int main() {
    DrawnMessages d;
    check(d.last().empty(), "none at first");
    check(d.seen(1), "a new message: JS is told");
    check(!d.seen(2) && !d.seen(3), "once, until it asks");
    check(d.last() == std::vector<uint64_t>({3, 2, 1}), "the one drawn last is first");
    bool told = false;
    for (int frame = 0; frame < 100; frame++) for (uint64_t id : {1, 2, 3}) told |= d.seen(id);
    check(!told, "the same rows in every frame: nothing to tell");
    d.seen(1);
    check(d.last() == std::vector<uint64_t>({1, 3, 2}), "drawn again: first again");
    check(d.seen(4), "told again about a new one after JS asked");
    d.last();
    for (int frame = 0; frame < 100; frame++) for (uint64_t id : {2, 3, 4}) d.seen(id);
    check(d.seen(1), "one that comes back on screen: JS is told");
    d.last();
    for (uint64_t id = 100; id < 100 + DrawnMessages::kKept; id++) d.seen(id);
    const auto ids = d.last();
    check(ids.size() == DrawnMessages::kKept && ids.front() == 99 + DrawnMessages::kKept && ids.back() == 100, "only the last ones are kept");
    return failed ? 1 : 0;
}
