// core/notice_turns.h: the plugins' notices while Cinder's own, about a question, is in the bar. None of them may be lost.
//   test\notice_turns_test.cmd (MSVC) or sh test/notice_turns_test.sh (Linux, macOS)
#include "core/notice_turns.h"
#include <cstdio>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    using Seen = std::vector<int>;
    Seen seen;
    const auto show = [&](int what) { return [&seen, what] { seen.push_back(what); }; };
    NoticeTurns t;
    CHECK(!t.up() && !t.wait(1, show(1)) && seen.empty());      // the caller shows it
    t.end();
    CHECK(seen.empty());

    t.begin();
    CHECK(t.up() && t.wait(2, show(2)) && t.wait(3, show(3)) && t.wait(4, show(4)) && seen.empty());
    t.end();
    CHECK((seen == Seen{2, 3, 4}) && !t.up());                  // each of them, in their order
    t.end();
    CHECK(seen.size() == 3 && !t.wait(5, show(5)));             // once

    seen.clear();
    t.begin();
    CHECK(t.wait(2, show(2)) && t.wait(3, show(3)) && t.wait(4, show(4)) && t.wait(2, show(20)));
    t.drop(3);                                                  // taken back while it waited
    t.drop(9);
    t.end();
    CHECK((seen == Seen{20, 4}));                               // said again with another text: once, with the new one

    seen.clear();                                               // one that is shown may bring another
    t.begin();
    CHECK(t.wait(6, [&] { seen.push_back(6); if (!t.wait(7, show(7))) seen.push_back(8); }));
    t.end();
    CHECK((seen == Seen{6, 8}));
    std::printf(g_fail ? "notice_turns_test: %d of %d checks failed\n" : "notice_turns_test: ok (%d checks)\n",
                g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
