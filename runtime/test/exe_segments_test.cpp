// platform/linux/win32.cpp's cinder_exe_readable against this test's own image: true exactly where
// /proc/self/maps has a readable mapping of it, false in the gaps between its segments (the test is
// linked with a large max-page-size so that there are gaps). Built and run by test/exe_segments_test.sh.
#include <windows.h>
#include <cstdio>
#include <cstdint>
#include <unistd.h>

void vp_log(const char*, ...) {}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static bool mapped_readable(uintptr_t p) {
    FILE* f = fopen("/proc/self/maps", "r");
    char line[512];
    bool r = false;
    while (f && fgets(line, sizeof line, f)) {
        unsigned long a, b;
        char perms[8];
        if (sscanf(line, "%lx-%lx %7s", &a, &b, perms) == 3 && p >= a && p < b) { r = perms[0] == 'r'; break; }
    }
    if (f) fclose(f);
    return r;
}

int main() {
    uintptr_t lo = (uintptr_t)cinder_exe_lo(), hi = (uintptr_t)cinder_exe_hi();
    uintptr_t page = (uintptr_t)sysconf(_SC_PAGESIZE);
    CHECK(lo && hi > lo);
    CHECK(cinder_exe_readable((const void*)&main, 16));
    int gaps = 0, pages = 0, wrong = 0;
    for (uintptr_t p = lo; p < hi; p += page) {
        bool m = mapped_readable(p), r = cinder_exe_readable((const void*)p, 1);
        pages++;
        gaps += !m;
        // A page the segments cover is mapped; a page they don't may still be mapped as the tail of
        // the page before (segments end mid-page), never claimed readable when it is not.
        if (r && !m) wrong++;
    }
    printf("image %#lx-%#lx: %d pages, %d unmapped; claimed readable but unmapped: %d\n", (unsigned long)lo,
           (unsigned long)hi, pages, gaps, wrong);
    CHECK(gaps > 0);   // the test's link must leave a gap, or it checks nothing
    CHECK(wrong == 0);
    CHECK(!cinder_exe_readable((const void*)hi, 1));
    CHECK(!cinder_exe_readable((const void*)(hi - 1), 2));
    CHECK(!cinder_exe_readable((const void*)UINTPTR_MAX, 2));
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
