// ui/entity_slot.h: which of App's entity slots hold an entity. Built and run by test/entity_slot_test.sh.
#include <cstdio>
#include "ui/entity_slot.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

struct Slot { uint32_t empty, gen; const void *data, *vtable; };
struct Ref { uint64_t count; uint32_t gen, pad; };
static_assert(sizeof(Slot) == 24 && sizeof(Ref) == 16);

static bool taken(const Slot& s, const Ref& r) { return entity_slot_taken((const uint8_t*)&s, (const uint8_t*)&r); }

int main() {
    int thing = 0;
    Slot s{0, 5, &thing, &thing};
    Ref r{3, 5, 0};
    CHECK(taken(s, r));

    r.count = 0;   // no handle left: being released
    CHECK(!taken(s, r));

    // Released, as Phoenix does it: data and vtable stay, the count's place gets the next empty slot's index.
    s.empty = 1;
    r = {17, 6, 0};
    CHECK(s.data && s.vtable && !taken(s, r));

    // The index is another entity's, which is still being made: counted, but not in its slot yet.
    r = {1, 7, 0};
    CHECK(!taken(s, r));
    s.empty = 0;   // the slot not emptied, for the generation alone
    CHECK(!taken(s, r));

    // And there.
    s.gen = 7;
    CHECK(taken(s, r));

    // Its data is lent to an update.
    s.empty = 1;
    CHECK(!taken(s, r));

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
