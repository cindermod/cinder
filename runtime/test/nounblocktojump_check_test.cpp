// NoUnblockToJump's answer (plugins/noUnblockToJump/check.h), as native.cpp gives it to every jump:
// a made-up 0x40-byte answer and a stand-in for Phoenix's check that records its calls. Run from
// runtime/:  sh test/nounblocktojump_check_test.sh  or  test\nounblocktojump_check_test.cmd
#include <cstdio>
#include <cstring>
#include <cstdint>
#include "plugins/noUnblockToJump/check.h"

static int fails = 0, total = 0;
template <class T>
static void check(const char* name, const T& got, const T& want) {
    total++;
    if (!(got == want)) { fails++; printf("FAIL %s\n", name); }
    else printf("PASS %s\n", name);
}

struct Answer { uint64_t tag; unsigned char rest[0x38]; };
static uint64_t tag_of(const Answer& a) { return a.tag; }

int main() {
    int store, message;
    int calls = 0;
    void *seen_out = nullptr, *seen_store = nullptr, *seen_message = nullptr;
    // Phoenix's check as a stand-in: answers Blocked (with a name pointer after the tag).
    auto phoenix = [&](void* out, void* s, void* m) -> void* {
        calls++; seen_out = out; seen_store = s; seen_message = m;
        auto* a = static_cast<Answer*>(out);
        a->tag = 0x8000000000000001ull;
        std::memset(a->rest, 0x11, sizeof a->rest);
        return out;
    };

    // On: allowed, Phoenix's check not asked, nothing after the tag touched.
    Answer a;
    std::memset(&a, 0xAA, sizeof a);
    void* r = nutj::answer(true, &a, &store, &message, phoenix);
    check("on: answers allowed", tag_of(a), uint64_t{0x8000000000000000ull});
    check("on: returns out", r, (void*)&a);
    check("on: Phoenix's check is not asked", calls, 0);
    unsigned char untouched[sizeof a.rest];
    std::memset(untouched, 0xAA, sizeof untouched);
    check("on: nothing after the tag is written", std::memcmp(a.rest, untouched, sizeof untouched), 0);

    // On, over an answer that already said Blocked: allowed all the same.
    a.tag = 0x8000000000000001ull;
    nutj::answer(true, &a, &store, &message, phoenix);
    check("on: over a Blocked answer, allowed", tag_of(a), uint64_t{0x8000000000000000ull});

    // Off: Phoenix's check, once, with the same arguments; its answer and return unchanged.
    std::memset(&a, 0xAA, sizeof a);
    r = nutj::answer(false, &a, &store, &message, phoenix);
    check("off: Phoenix's check asked once", calls, 1);
    check("off: with the same arguments", (seen_out == &a && seen_store == &store && seen_message == &message), true);
    check("off: its answer stays (Blocked)", tag_of(a), uint64_t{0x8000000000000001ull});
    check("off: its return is returned", r, (void*)&a);

    // Off, Phoenix returning something else: passed through as is.
    int elsewhere;
    auto other = [&](void*, void*, void*) -> void* { return &elsewhere; };
    check("off: any return passed through", nutj::answer(false, &a, &store, &message, other), (void*)&elsewhere);

    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
