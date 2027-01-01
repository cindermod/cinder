// core/rest_sent.h: how long the body of a request stays where Discord reads it. Run from runtime/:
//   test\rest_sent_test.cmd (MSVC) or sh test/rest_sent_test.sh (Linux, macOS)
#include "core/rest_sent.h"
#include <cstdio>
#include <cstring>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main() {
    RestSentKept kept;
    auto sent = [](const char* body) { return std::make_unique<RestSent>(RestSent{body, ""}); };
    uint64_t now = 1000;
    for (int status : {200, 201, 204}) kept.over(sent("{}"), status, now);
    CHECK(kept.count() == 0);
    kept.over(sent(""), 0, now);   // (a GET has nothing to keep)
    CHECK(kept.count() == 0);
    // no answer, and refusals that can come before all of it was read. A short body too, which is inside its std::string
    const char* at[3];
    int i = 0;
    for (int status : {0, 413, 500}) {
        auto s = sent("{}");
        at[i++] = s->body.data();
        kept.over(std::move(s), status, now);
    }
    CHECK(kept.count() == 3);
    for (const char* p : at) CHECK(!std::strcmp(p, "{}"));   // (still there, at the same place)
    now += RestSentKept::kKeptMs - 1;
    kept.over(sent("x"), 200, now);
    CHECK(kept.count() == 3);
    kept.over(sent("x"), 0, now);
    now++;
    kept.over(sent("x"), 200, now);
    CHECK(kept.count() == 1);      // the last one's time isn't up
    now += RestSentKept::kKeptMs;
    kept.over(sent(""), 200, now);
    CHECK(kept.count() == 0);
    std::printf(g_fail ? "rest_sent_test: %d of %d checks failed\n" : "rest_sent_test: ok (%d checks)\n", g_fail ? g_fail : g_checks, g_checks);
    return g_fail ? 1 : 0;
}
