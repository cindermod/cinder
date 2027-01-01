// core/seh.h's fault guard on Linux (CinderFaultGuard, platform/linux/win32.cpp): a fault, a C++
// exception or a Rust panic inside SEH_TRY lands in SEH_EXCEPT, and a value computed in the guard comes out defined either way when
// the guarded work follows the rule in seh.h (its locals inside the guard, results returned from
// it). Faults are real: reads of a PROT_NONE page. Built at -O2 with -Werror=clobbered by
// test/seh_test.sh, so the guards written here (the pattern the runtime uses) also build clean.
#include <windows.h>
#include <csignal>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#include <pthread.h>
#include <atomic>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <mutex>
#include <new>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <unwind.h>
#include <vector>
#include "core/js_lock.h"
#include "core/seh.h"

static std::string g_log;   // the last line
static std::atomic<int> g_lines{0};
void vp_log(const char* fmt, ...) {
    char line[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    if (g_lines.fetch_add(1) < 5) g_log = line;   // (later ones come from several threads)
}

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

// ---- exceptions and panics

std::atomic<int> g_destroyed{0};
struct Counted { ~Counted() { g_destroyed++; } };

__attribute__((noinline)) int throws(int depth) {
    Counted c;
    if (depth) return throws(depth - 1) + 1;
    throw std::runtime_error("made up");
}

// What Rust's std makes of a panic!: its class, a cleanup that ends the process (only Rust may end a panic), the address
// of a static of that std, and the Box<dyn Any> with the message.
struct Panic {
    _Unwind_Exception header;
    const void* canary;
    void* data;
    void* const* vtable;
};
std::atomic<int> g_live_panics{0}, g_messages_dropped{0};
std::mutex g_kept_mu;
std::set<Panic*> g_kept;   // the live ones: LeakSanitizer finds them here, and free_kept() ends them
void free_kept() {
    for (Panic* p : g_kept) { free(p->data); ::operator delete(p, std::align_val_t(16)); }
    g_kept.clear();
}
void end_the_process(_Unwind_Reason_Code, _Unwind_Exception*) {
    printf("FAIL Rust panics must be rethrown, aborting\n");
    fflush(stdout);
    _exit(3);
}
void drop_message(void*) { g_messages_dropped++; }
void* const kMessageVtable[4] = {(void*)&drop_message, (void*)16, (void*)8, nullptr};
const char kCanary = 0;

__attribute__((noinline)) int panics(int depth) {
    Counted c;
    if (depth) return panics(depth - 1) + 1;
    auto* p = new (std::align_val_t(16)) Panic{};
    memcpy(&p->header.exception_class, "MOZ\0RUST", 8);
    p->header.exception_cleanup = &end_the_process;
    p->canary = &kCanary;
    p->data = malloc(16);
    p->vtable = kMessageVtable;
    g_live_panics++;
    { std::lock_guard<std::mutex> lk(g_kept_mu); g_kept.insert(p); }
    const int why = _Unwind_RaiseException(&p->header);   // comes back only when nobody stops it
    printf("FAIL nobody stops the panic: %d\n", why);
    g_failed++;
    return why;
}
struct Box { void* data; void* const* vtable; };
Box rust_cleanup(_Unwind_Exception* e) {   // std::panicking::catch_unwind::cleanup
    Panic* p = (Panic*)e;
    Box b{p->data, p->vtable};
    { std::lock_guard<std::mutex> lk(g_kept_mu); g_kept.erase(p); }
    ::operator delete(p, std::align_val_t(16));
    g_live_panics--;
    return b;
}

template <class F>
__attribute__((noinline)) DWORD code_of(F&& f) {   // 0: it ended by itself
    SEH_TRY { f(); return 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return GetExceptionCode(); }
}

// The fallback after an exception is not guarded by its own block: a fault there goes to the next guard, once.
int fault_in_fallback(const uint8_t* bad) {
    SEH_TRY {
        SEH_TRY { throws(1); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { *(const volatile uint8_t*)bad; return 1; }
        return 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 2; }
}

// (no UBSan here: libstdc++ gives a catch of __forced_unwind& a null reference, which it reports)
__attribute__((no_sanitize("undefined"))) void* leaves_the_thread(void* after) {
    Counted c;
    SEH_TRY { pthread_exit(nullptr); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { *(bool*)after = true; }
    *(bool*)after = true;
    return nullptr;
}

void exceptions() {
    g_destroyed = 0;
    check(code_of([] { throws(8); }) == CINDER_EXCEPTION && g_destroyed == 9, "a C++ exception is stopped, its frames' destructors ran");
    check(g_log.find("a C++ exception St13runtime_error stopped at ") != g_log.npos && g_log.find("made up") == g_log.npos,
          "the log names its type, not its text");
    check(std::uncaught_exceptions() == 0 && !std::current_exception(), "nothing is being thrown or handled after it");
    check(cinder_guard_depth() == 0, "the guard is gone after it");

    // Without Phoenix's cleanup: the panic stays in memory, the process goes on.
    g_destroyed = 0;
    int stopped = 0;
    for (int i = 0; i < 5; i++) stopped += code_of([] { panics(8); }) == CINDER_EXCEPTION;
    check(stopped == 5 && g_destroyed == 45, "five Rust panics in a row are stopped, their frames' destructors ran");
    check(g_live_panics == 5 && g_log.find("its memory stays") != g_log.npos, "without Rust's cleanup their memory stays");

    // With it. The std's static and what frees the panic have to lie in Phoenix's image (here: this program).
    const uintptr_t here = (uintptr_t)&kCanary, code = (uintptr_t)&end_the_process;
    cinder_panic_cleanup((void*)&rust_cleanup, (void*)((here < code ? here : code)), (void*)((here < code ? code : here) + 1));
    for (int i = 0; i < 5; i++) stopped += code_of([] { panics(3); }) == CINDER_EXCEPTION;
    check(stopped == 10 && g_live_panics == 5 && g_messages_dropped == 5, "with Rust's cleanup a panic is ended and its message freed");
    cinder_panic_cleanup((void*)&rust_cleanup, (void*)16, (void*)32);   // Phoenix's image is elsewhere
    const int live = g_live_panics;
    check(code_of([] { panics(3); }) == CINDER_EXCEPTION && g_live_panics == live + 1 && g_messages_dropped <= 6,
          "a panic of another Rust library is not given to Phoenix's cleanup");

    check(fault_in_fallback(boundary()) == 2, "a fault in the fallback after an exception goes to the guard outside");
    // A guard that ended with an exception in a callee leaves the outer one in place.
    check(code_of([] {
              if (code_of([] { panics(2); }) != CINDER_EXCEPTION || cinder_guard_depth() != 1) return;
              *(const volatile uint8_t*)boundary();
          }) == EXCEPTION_ACCESS_VIOLATION, "after a stopped panic the outer guard still catches a fault");

    pthread_t t;
    bool after = false;
    g_destroyed = 0;
    pthread_create(&t, nullptr, leaves_the_thread, &after);
    pthread_join(t, nullptr);
    check(!after && g_destroyed == 1, "pthread_exit inside a guard ends the thread");

    std::atomic<int> ok{0};
    std::vector<std::thread> threads;
    for (int k = 0; k < 8; k++)
        threads.emplace_back([&, k] {
            for (int i = 0; i < 500; i++) {
                DWORD c = code_of([&] {
                    if ((i + k) % 4 == 0) throws(3);
                    if ((i + k) % 4 == 1) panics(3);
                    if ((i + k) % 4 == 2) *(const volatile uint8_t*)boundary();
                });
                const DWORD want[4] = {CINDER_EXCEPTION, CINDER_EXCEPTION, EXCEPTION_ACCESS_VIOLATION, 0};
                ok += c == want[(i + k) % 4] && cinder_guard_depth() == 0;
            }
        });
    for (auto& th : threads) th.join();
    check(ok == 4000, "exceptions, panics and faults on eight threads at once each end in their own guard");
    free_kept();
}

// ---- the JS lock (core/js_lock.h), as core/js.cpp sets it up
JsLock g_js;

void locks() {
    js_guard_depth = &cinder_guard_depth;
    cinder_guard_on_stop([](int depth) { g_js.abandon_inside(depth); });
    auto free_for_others = [] {
        bool got = false;
        std::thread([&] { got = g_js.lock_for(2000); if (got) g_js.unlock(); }).join();
        return got;
    };

    // An exception runs the destructors: the lock is let go by them, and JS goes on.
    code_of([] { std::lock_guard<JsLock> lk(g_js); throws(2); });
    check(free_for_others() && !g_js.dead(), "an exception lets the JS lock go and leaves JS alone");

    // A fault in a read while JS is running further out: the lock stays with who has it.
    g_js.lock();
    code_of([] { *(const volatile uint8_t*)boundary(); });
    code_of([] { code_of([] { *(const volatile uint8_t*)boundary(); }); });
    check(!g_js.dead(), "a fault under the lock, but not inside JS, changes nothing");
    g_js.unlock();
    check(free_for_others(), "the lock is let go as usual after it");

    // A fault inside JS, two deep, below another guard: given back by the block that ended, however deep it is.
    code_of([] {
        inner(g_page);
        code_of([] {
            std::lock_guard<JsLock> a(g_js);
            SEH_TRY { std::lock_guard<JsLock> b(g_js); *(const volatile uint8_t*)boundary(); }
            SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { check(g_js.dead(), "a fault inside JS marks it dead"); }
            check(cinder_guard_depth() == 2 && g_js.try_lock(), "the outer level is still held, by its owner");
            g_js.unlock();
        });
    });
    check(free_for_others(), "and let go when that one leaves");
    code_of([] { std::lock_guard<JsLock> a(g_js); std::lock_guard<JsLock> b(g_js); *(const volatile uint8_t*)boundary(); });
    check(free_for_others(), "a fault two locks deep lets both go: another thread gets the lock");
    cinder_guard_on_stop(nullptr);

    // An exception through QuickJS's frames: JS is marked dead before the lock is free.
    JsLock fresh;
    code_of([&] { std::lock_guard<JsLock> lk(fresh); js_inside(fresh, [] { return throws(1); }); });
    check(fresh.dead() && fresh.try_lock(), "an exception out of a call into JS marks it dead");
    fresh.unlock();
    JsLock well;
    check(js_inside(well, [] { return 7; }) == 7 && !well.dead(), "a call that comes back doesn't");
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
            // These children test the default action after Cinder's guard. An inherited
            // handler (e.g. ASan) would exit with its own status instead of SIGSEGV.
            if (how < kAbort && signal(SIGSEGV, SIG_DFL) == SIG_ERR) _exit(2);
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

    exceptions();
    locks();

    printf("%s\n", g_failed ? "FAILED" : "all passed");
    return g_failed ? 1 : 0;
}
