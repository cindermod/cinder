// core/seh.h's fault guard on Linux (CinderFaultGuard, platform/linux/win32.cpp): a fault inside
// SEH_TRY lands in SEH_EXCEPT, and a value computed in the guard comes out defined either way when
// the guarded work follows the rule in seh.h (its locals inside the guard, results returned from
// it). Faults are real: reads of a PROT_NONE page. Built at -O2 with -Werror=clobbered by
// test/seh_test.sh, so the guards written here (the pattern the runtime uses) also build clean.
#include <windows.h>
#include <csignal>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "core/seh.h"

void vp_log(const char*, ...) {}

namespace {

int g_failed = 0;
void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) g_failed++;
}

// A readable page followed by an unreadable one: bytes run up to the boundary, then fault.
uint8_t* g_page = nullptr;
size_t g_size = 0;
uint8_t* boundary() { return g_page + g_size; }

// The pattern of characterCounter's utf16_units: a sum over bytes, its accumulator inside the
// guard. n bytes ending past the readable page fault partway.
bool sum_bytes(const uint8_t* p, size_t n, uint64_t* out) {
    SEH_TRY {
        uint64_t sum = 0;
        for (size_t i = 0; i < n; i++) sum += p[i];
        *out = sum;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// A guard in its own function that returns its result (display_name's find_run): the caller's
// local is assigned after the guard, so it is defined after a fault.
const uint8_t* find_byte(const uint8_t* p, size_t n, uint8_t b) {
    SEH_TRY {
        for (size_t i = 0; i < n; i++)
            if (p[i] == b) return p + i;
        return nullptr;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

// A fault in a function the guard calls, frames deep.
__attribute__((noinline)) uint8_t read_deep(const volatile uint8_t* p, int depth) {
    return depth ? read_deep(p, depth - 1) : *p;
}
int fault_in_callee(const uint8_t* p) {
    SEH_TRY { return read_deep(p, 8); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}

// The filter expression runs on the fault, as on Windows: records the code.
int fault_code(const uint8_t* p, DWORD* code) {
    SEH_TRY { return *(const volatile uint8_t*)p; }
    SEH_EXCEPT((*code = GetExceptionCode(), EXCEPTION_EXECUTE_HANDLER)) {}
    return -1;
}

// Nested guards: 2 if the inner one caught its fault, a second inner guard ended without one, and
// the outer one then caught a later fault in its own body (each inner guard was popped off the
// thread's guard stack when it ended); 0 or 1 if a step went wrong.
int inner(const uint8_t* p) {
    SEH_TRY { return *(const volatile uint8_t*)p; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}
int outer(const uint8_t* bad) {
    SEH_TRY {
        if (inner(bad) != -1) return 0;
        if (inner(g_page) != g_page[0]) return 0;   // a guard that ends without a fault
        *(const volatile uint8_t*)bad;   // must land in this guard's except
        return 1;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 2; }
}

}  // namespace

int main() {
    cinder_fault_handler_install();
    g_size = (size_t)sysconf(_SC_PAGESIZE);
    void* m = mmap(nullptr, 2 * g_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (m == MAP_FAILED || mprotect((uint8_t*)m + g_size, g_size, PROT_NONE) != 0) {
        printf("FAIL mmap\n");
        return 1;
    }
    g_page = (uint8_t*)m;
    memset(g_page, 1, g_size);

    uint64_t sum = 7;
    check(sum_bytes(g_page, g_size, &sum) && sum == g_size, "a guard without a fault returns its result");
    sum = 7;
    check(!sum_bytes(boundary() - 16, 64, &sum) && sum == 7, "a fault partway: false, the output untouched");
    // Repeated faults: the handler runs with SA_NODEFER, so a second fault is not blocked.
    int caught = 0;
    for (int i = 0; i < 100; i++) caught += !sum_bytes(boundary() - 1, 2, &sum);
    check(caught == 100, "100 faults in a row are all caught");

    g_page[100] = 9;
    check(find_byte(g_page, g_size, 9) == g_page + 100, "found before the boundary");
    const uint8_t* hit = g_page;   // overwritten with the guard's result: defined after the fault
    hit = find_byte(boundary() - 8, 16, 9);
    check(hit == nullptr, "a fault while searching: the caller's local is the except's null");

    check(fault_in_callee(boundary()) == -1, "a fault eight frames into a callee is caught");
    DWORD code = 0;
    check(fault_code(boundary(), &code) == -1 && code == EXCEPTION_ACCESS_VIOLATION,
          "the filter sees EXCEPTION_ACCESS_VIOLATION");
    check(outer(boundary()) == 2, "nested guards: each fault lands in the innermost live guard");

    // cinder_before_crash (the log's last lines): called for a fault that ends the process, before it does, and
    // not for one that a guard catches. A fault in it ends the process too, instead of calling it for ever.
    // abort() is no fault: a guard doesn't catch it, and a handler that somebody else installed still runs.
    enum { kFault, kFaultTwice, kAbort, kAbortHandled };
    const char* const what[] = {"before a crash: called once, not for a caught fault", "a fault in what runs before a crash still ends the process",
                                "before abort() too, also inside a guard", "and somebody else's handler for it runs after that"};
    for (int how : {kFault, kFaultTwice, kAbort, kAbortHandled}) {
        int said[2];
        if (pipe(said) != 0) { check(false, "pipe"); break; }
        static int to;
        static const uint8_t* bad;
        to = said[1];
        bad = boundary();
        fflush(stdout);
        pid_t p = fork();
        if (p == 0) {
            if (how == kFaultTwice) cinder_before_crash([] { if (write(to, "x", 1) == 1) (void)*(const volatile uint8_t*)bad; });
            else cinder_before_crash([] { (void)!write(to, "x", 1); });
            if (how == kAbortHandled) signal(SIGABRT, [](int) { (void)!write(to, "h", 1); });
            inner(boundary());
            if (write(to, "-", 1) != 1) _exit(0);
            if (how >= kAbort) { SEH_TRY { abort(); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { (void)!write(to, "caught", 6); } }
            else (void)*(const volatile uint8_t*)bad;
            _exit(0);
        }
        close(said[1]);
        char got[8] = {};
        size_t n = 0;
        for (ssize_t k; n < sizeof got - 1 && (k = read(said[0], got + n, sizeof got - 1 - n)) > 0;) n += (size_t)k;
        close(said[0]);
        int st = 0;
        waitpid(p, &st, 0);
        check(strcmp(got, how == kAbortHandled ? "-xh" : "-x") == 0 && WIFSIGNALED(st) && WTERMSIG(st) == (how >= kAbort ? SIGABRT : SIGSEGV), what[how]);
    }

    printf("%s\n", g_failed ? "FAILED" : "all passed");
    return g_failed ? 1 : 0;
}
