// core/kept_frames.h: a frame Discord may still read from stays, the big old ones go.
#include "core/kept_frames.h"
#include <algorithm>
#include <cstdio>
#include <vector>

static int bad = 0;
static void check(const char* what, bool pass) { printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }

int main() {
    constexpr size_t MB = 1u << 20;
    const std::string ready(12 * MB, 'r');
    {   // a day with ten new sessions, and an edit every ten seconds
        KeptFrames k;
        size_t most = 0, sum = 0;
        uint64_t now = 1000;
        for (int session = 0; session < 10; session++) {
            k.keep(ready, now);
            for (int i = 0; i < 60; i++) { now += 10000; k.forget(now); k.keep(std::string(3000, 'e'), now); }
            most = std::max(most, k.bytes()); sum += ready.size() + 60 * 3000;
        }
        printf("     ten sessions rewrote %.1f MB of frames; kept at the end of one: %.1f MB at most\n", (double)sum / 1e6, (double)most / 1e6);
        check("a READY is given back once its event is long handled", most <= 4 * MB + 3000);
    }
    {
        KeptFrames k;
        const std::string* a = k.keep(ready, 1000);
        const std::string* b = k.keep(ready, 100000);
        k.forget(121000);
        check("for two minutes nothing goes, whatever its size", k.count() == 2 && a->size() == ready.size());
        k.forget(121001);
        check("then the oldest goes, and only that", k.count() == 1 && b->size() == ready.size() && k.bytes() == ready.size());
        check("the frame just before, again: it stays two minutes more", k.again(b, 100000, 200000) && (k.forget(320000), k.count() == 1));
        k.forget(320001);
        check("and then goes as well", k.count() == 0 && k.bytes() == 0 && !k.again(b, 100000, 320001));
    }
    {
        KeptFrames k;
        std::vector<const std::string*> at;
        for (int i = 0; i < 1000; i++) at.push_back(k.keep(std::to_string(i), 1000));
        k.forget(100000000);
        bool same = k.count() == 1000;
        for (int i = 0; i < 1000; i++) same &= *at[(size_t)i] == std::to_string(i);
        check("small frames stay as long as they are small, where they were", same);
        for (int i = 0; i < 5000; i++) k.keep("x", 1000);
        check("4096 at most", k.count() == 4096 && k.bytes() == 4096);
    }
    {
        KeptFrames k;
        const std::string* a = k.keep("a", 1000);
        const std::string* b = nullptr;
        for (int i = 0; i < 100000 && b != a; i++) b = k.keep("b", 2000);
        printf("     a dropped frame's address %s used again\n", b == a ? "was" : "wasn't");
        check("another frame at a dropped one's address isn't that one", !k.again(a, 1000, 2000) && (b != a || k.again(b, 2000, 2000)));
    }
    return bad != 0;
}
