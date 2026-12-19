// Process exit with Cinder's worker threads waiting: core/deferred.cpp's worker is detached and
// waits on its condition variable for good. On Linux exit() runs static destructors, and
// destroying a condition variable that has a waiter blocks forever on newer glibc, so a static
// one would hang the process (Discord, on quit). Built and run by test/exit_test.sh, which fails
// if this does not exit in time.
#include <cstdio>
#include "core/deferred.h"
#include "core/log.h"

void vp_log(const char*, ...) {}

int main() {
    int ran = 0;
    cinder_defer([&] { ran++; });
    cinder_defer([&] { ran++; });
    cinder_defer_drain();   // both done; the worker now waits for more
    printf("%s deferred jobs ran (%d/2)\n", ran == 2 ? "PASS" : "FAIL", ran);
    return ran == 2 ? 0 : 1;   // static destructors run after this
}
