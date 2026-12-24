// core/guarded.h: strings copied from memory that may not be there. The faults are real: reads of a
// page nobody may read, in this program's own memory.
#include "core/guarded.h"
#include <cstdio>

void vp_log(const char*, ...) {}

static int bad = 0, total = 0;
static void check(const char* what, bool ok) {
    total++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
}

int main() {
#ifdef __linux__
    cinder_fault_handler_install();
#endif
    // Two readable pages, then one nobody can read.
    const size_t kPage = 4096;
    char* mem = (char*)VirtualAlloc(nullptr, 3 * kPage, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!mem) return 2;
    memset(mem, 'x', 2 * kPage);
    DWORD old;
    if (!VirtualProtect(mem + 2 * kPage, kPage, PAGE_NOACCESS, &old)) return 2;

    const size_t kMax = 1 << 20;
    {
        std::string s = "before";
        check("readable bytes are copied", guarded_string(mem, 2 * kPage, kMax, &s) && s == std::string(2 * kPage, 'x'));
        check("nothing is an empty string", guarded_string(nullptr, 0, kMax, &s) && s.empty());
    }
    {   // each string is destroyed here: that is where a half-made one faults again
        std::string s(100, 'y');
        check("a length past the end: false and empty", !guarded_string(mem, 3 * kPage, kMax, &s) && s.empty());
    }
    {
        std::string s;
        check("no memory at all", !guarded_string((const void*)8, 5000, kMax, &s) && s.empty());
    }
    {
        std::string s;
        check("a length that can't be one", !guarded_string(mem, ~(size_t)0 / 2, kMax, &s) && s.empty());
        check("over the limit", !guarded_string(mem, 2 * kPage, kPage, &s) && s.empty());
    }
    {   // the first and the last page can be read, the one between them can't
        char* gap = (char*)VirtualAlloc(nullptr, 3 * kPage, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        std::string s;
        check("a hole in the middle", gap && VirtualProtect(gap + kPage, kPage, PAGE_NOACCESS, &old) &&
                                          !guarded_string(gap, 3 * kPage, kMax, &s) && s.empty());
    }
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
