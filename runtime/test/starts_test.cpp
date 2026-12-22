// core/starts.h: when Cinder turns itself off after Discord ended right after starting, and when not.
#include "core/starts.h"
#include <cstdio>

using namespace starts;

static int g_failed = 0;
#define CHECK(x) do { if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); ++g_failed; } } while (0)

// The file between two starts, as it really goes: written and read back.
static State again(const State& s) { return parse(text(s)); }

int main() {
    const std::string K = "discord|1.2", S = "100";

    // two bad starts in a row: the third runs without Cinder, and so do later ones, also after a new sign-in
    State a = begin({}, K, S);
    CHECK(a.open && !a.off && a.bad == 0);
    State b = begin(again(a), K, S);
    CHECK(b.open && !b.off && b.bad == 1);
    State c = begin(again(b), K, S);
    CHECK(c.off && !c.open);
    CHECK(begin(again(c), K, S).off);
    CHECK(begin(again(c), K, "200").off);

    // until Discord or Cinder changes, or the file goes away ("Try Cinder again")
    CHECK(!begin(again(c), "discord|1.3", S).off && begin(again(c), "discord|1.3", S).bad == 0);
    CHECK(!begin(parse(""), K, S).off);

    // a good start, or Discord closed by itself, in between: from zero
    State g = begin(again(good(again(b))), K, S);
    CHECK(g.open && g.bad == 0 && !begin(again(g), K, S).off);

    // a normal quit twice within the time never counts
    State q = begin({}, K, S);
    for (int i = 0; i < 5; i++) q = begin(again(good(q)), K, S);
    CHECK(!q.off && q.bad == 0);

    // shutdown or power cut right after starting, day after day: never counts
    State d = begin({}, K, "1");
    for (int i = 2; i < 9; i++) d = begin(again(d), K, std::to_string(i));
    CHECK(!d.off && d.bad == 0);
    // one bad start, a new sign-in, one bad start: not two in a row
    CHECK(!begin(again(begin(again(b), K, "200")), K, "200").off);

    // a damaged or foreign file never turns Cinder off
    const std::string t = text(c);
    CHECK(parse(t).off);
    for (size_t n = 0; n < t.size(); n++) CHECK(!parse(t.substr(0, n)).off);
    CHECK(!parse("off 1\n" + t).off);
    CHECK(!parse("cinder-starts 2\n" + t.substr(t.find('\n') + 1)).off);
    CHECK(parse("cinder-starts 1\nkey k\nsession s\nbad 99999999999\nopen 1\noff 0\n").key.empty());
    CHECK(parse("cinder-starts 1\nkey k\nsession s\nbad -1\nopen 1\noff 0\n").key.empty());
    CHECK(parse("cinder-starts 1\nkey k\nsession s\nbad 1\nopen yes\noff 0\n").key.empty());
    CHECK(parse(std::string("cinder-starts 1\0\nkey k\n", 23)).key.empty());

    for (uint32_t c : {3u, 101u, 0xC0000005u, 0xC0000409u, 0x80000003u}) CHECK(crash_exit(c));
    for (uint32_t c : {0u, 1u, 2u, 100u, 0x7fffffffu}) CHECK(!crash_exit(c));

    printf(g_failed ? "%d checks failed\n" : "starts: ok\n", g_failed);
    return g_failed != 0;
}
