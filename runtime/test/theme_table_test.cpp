// ui/theme_table.h: the colour table behind a theme handle, and that nothing is written to memory
// that isn't writable. A wrong write ends this test with a fault, which counts as a failure.
#include <cstdio>
#include <cstring>
#include "ui/theme_table.h"

void vp_log(const char*, ...) {}

static int n, bad;
static void check(const char* name, bool ok) { n++; if (!ok) bad++; printf("%s %s\n", ok ? "PASS" : "FAIL", name); }

alignas(4096) static uint8_t g_mem[8 * 4096];
static const char* const kText = "a constant, in memory that can only be read";

int main() {
    using namespace theme_table;
    const size_t off = 0x60, bytes = 764 * 4;
    uint8_t* p = g_mem + 64;
    LONG64 count = 5;
    memcpy(p, &count, 8);
    auto now = [&] { LONG64 c; memcpy(&c, p, 8); return c; };

    check("tag 0 is the table itself", at(0, p, off) == (uint32_t*)p);
    check("tag 1 lies behind the count and the definition's start", at(1, p, off) == (uint32_t*)(p + 0x70));
    check("tag 2 lies behind the count", at(2, p, off) == (uint32_t*)(p + 0x10));
    check("an unknown tag has no table", !at(3, p, off) && !at(~0ull, p, off));
    check("no pointer, no table", !at(0, nullptr, off) && !at(1, nullptr, off));

    alignas(8) uint8_t outer[0x20] = {}, middle[0x20] = {};
    auto lead = [](uint8_t* from, uint64_t tag, uint8_t* to) { memcpy(from + 0x10, &tag, 8); memcpy(from + 0x18, &to, 8); };
    lead(outer, 3, middle);
    lead(middle, 2, p);
    uint64_t tag = 3;
    uint8_t* q = outer;
    follow(tag, q);
    check("a handle that leads to others ends at the last one", tag == 2 && q == p && at(tag, q, off) == (uint32_t*)(p + 0x10));
    tag = 1; q = p;
    follow(tag, q);
    check("any other handle stays what it is", tag == 1 && q == p);
    lead(outer, 3, outer);
    tag = 3; q = outer;
    follow(tag, q);
    check("one that leads to itself ends, without a table", tag == 3 && !at(tag, q, off));

    check("writable memory is pinned once per call", pin(1, p, off, bytes) && now() == 6 && pin(2, p, off, bytes) && now() == 7);
    check("tag 0 has no count to add to", !pin(0, p, off, bytes) && now() == 7);
    check("an unknown tag changes nothing", !pin(3, p, off, bytes) && now() == 7);
    check("a table that doesn't fit into the memory changes nothing", !pin(1, p, off, (size_t)1 << 40) && now() == 7);
    check("a crooked address changes nothing", !pin(1, p + 1, off, bytes) && now() == 7);

    uint8_t* text = (uint8_t*)(((uintptr_t)kText + 7) & ~(uintptr_t)7);
    check("read-only memory is refused, not written", !pin(2, text, off, 8));
    check("memory nobody owns is refused", !pin(1, (uint8_t*)0x1000, off, bytes));
    check("an address no program has is refused", !pin(1, (uint8_t*)0xfffffffffffff000ull, off, bytes));

    // Pages that differ are separate regions, though all of them can be written.
    DWORD old = 0;
    check("a table over two writable regions is pinned", VirtualProtect(g_mem + 4096, 4096, PAGE_EXECUTE_READWRITE, &old) &&
          writable(g_mem + 4000, 200) && pin(1, p, 4096, bytes) && now() == 8);
    check("not when one of them can only be read", VirtualProtect(g_mem + 4096, 4096, PAGE_READONLY, &old) &&
          !writable(g_mem + 4000, 200) && writable(g_mem + 3000, 1096) && !pin(1, p, 4096, bytes) && now() == 8);
    VirtualProtect(g_mem + 4096, 4096, PAGE_READWRITE, &old);
    check("or at the end of all memory", !writable((void*)~(uintptr_t)100, 200));
    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
