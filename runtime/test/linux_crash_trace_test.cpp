// platform/linux/crash_trace.cpp: what a crash leaves in the log on Linux, with real crashes, each in a process of its own.
// The lines name places, not values: registers, the stack and the address get made-up data, none of it may be in them.
// Run by test/linux_crash_trace_test.sh.
#include <windows.h>
#include "core/seh.h"
#include "platform/linux/crash_trace.h"
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>

void vp_log(const char*, ...) {}
static int g_fd = -1;
int cinder_log_fd() { return g_fd; }
void crashlog_install();

static int g_checks = 0, g_fail = 0;
static std::string g_log, g_what;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d (%s): %s\n%s\n", __LINE__, g_what.c_str(), #c, g_log.c_str()); } } while (0)
static bool has(const std::string& s) { return g_log.find(s) != std::string::npos; }
static int count(const std::string& s) { int n = 0; for (size_t at = 0; (at = g_log.find(s, at)) != std::string::npos; at += s.size()) n++; return n; }

static std::string g_exe;   // this program's name: what the lines call it
static std::string g_dir;

// Runs fn in a child, as in Discord: Cinder's handler first, then the log. Its log is in g_log after it; returns how it ended.
template <class Fn> static int run(const char* what, Fn fn, void (*before)() = nullptr, bool kill_it = false) {
    g_what = what;
    const std::string path = g_dir + "/log";
    unlink(path.c_str());
    fflush(stdout);
    int ready[2];
    if (pipe(ready)) return -1;
    const pid_t child = fork();
    if (!child) {
        const rlimit no_dump{1, 1};   // (1, not 0: a core dump that goes to a program ignores 0)
        setrlimit(RLIMIT_CORE, &no_dump);
        g_fd = open(path.c_str(), O_RDWR | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
        if (before) before();
        cinder_fault_handler_install();
        crashlog_install();
        (void)!write(ready[1], "x", 1);
        fn();
        _exit(0);
    }
    char c;
    (void)!read(ready[0], &c, 1);
    if (kill_it) { usleep(20000); kill(child, SIGABRT); }
    int st = 0;
    waitpid(child, &st, 0);
    close(ready[0]); close(ready[1]);
    g_log.clear();
    if (FILE* f = fopen(path.c_str(), "rb")) {
        char b[4096];
        for (size_t n; (n = fread(b, 1, sizeof b, f)) > 0;) g_log.append(b, n);
        fclose(f);
    }
    return st;
}
static bool died(int st, int sig) { return WIFSIGNALED(st) && WTERMSIG(st) == sig; }

__attribute__((noinline)) static int read_at(const volatile int* p) { return *p; }
__attribute__((noinline)) static void write_at(volatile int* p) { *p = 1; }
__attribute__((noinline)) static int caller(const int* p) { int v = read_at(p); asm volatile("" ::: "memory"); return v + 1; }
static volatile int g_sink;

static bool leaks(uint64_t v) {
    char hex[17], text[9] = {};
    snprintf(hex, sizeof hex, "%016llx", (unsigned long long)v);
    memcpy(text, &v, 8);
    const std::string h = hex;
    for (const std::string& half : {h.substr(0, 8), h.substr(8), std::string(text, 4), std::string(text + 4, 4)})
        if (g_log.find(half) != std::string::npos) return true;
    return false;
}

static int g_told = 0;
static void* g_told_at = nullptr;
static sigjmp_buf g_back;
static void theirs(int, siginfo_t* i, void*) { g_told++; g_told_at = i->si_addr; siglongjmp(g_back, 1); }
static void theirs_then_default(int sig, siginfo_t*, void*) { signal(sig, SIG_DFL); }   // as Rust's stack overflow handler
static void set_theirs(int sig, void (*fn)(int, siginfo_t*, void*)) {
    struct sigaction a = {};
    a.sa_sigaction = fn;
    a.sa_flags = SA_SIGINFO | SA_ONSTACK | SA_NODEFER;
    sigaction(sig, &a, nullptr);
}
static void own_stack() {
    stack_t s = {};
    s.ss_size = 32768;
    s.ss_sp = mmap(nullptr, s.ss_size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    sigaltstack(&s, nullptr);
}
__attribute__((noinline)) static int deep(int n) {
    volatile char pad[512];
    pad[n & 511] = (char)n;
    return n ? deep(n + 1) + pad[(n * 7) & 511] : 0;
}

int main(int, char** argv) {
    const char* slash = strrchr(argv[0], '/');
    g_exe = slash ? slash + 1 : argv[0];
    char dir[] = "/tmp/cinder-crash-trace.XXXXXX";
    if (!mkdtemp(dir)) return 1;
    g_dir = dir;
    int st;

    // the fault, where it was, and who called
    st = run("a read", [] { g_sink = caller((const int*)0x18); });
    CHECK(died(st, SIGSEGV));
    CHECK(count("crash? SIGSEGV at " + g_exe + "+0x") == 1 && has(" main thread tid=") && has("crash?   reading: 0x18\n"));
    CHECK(has("rdi 0x18, rsi ") && has(", r15 "));
    CHECK(has("crash?   stack[") && has("] " + g_exe + "+0x"));
    CHECK(g_log.size() > 12 && g_log[2] == ':' && g_log[5] == ':' && g_log[8] == '.' && g_log.substr(12, 8) == " crash? ");
    CHECK(g_log.back() == '\n');
    const std::string shown = g_log;
    st = run("a write", [] { write_at((volatile int*)0x20); });
    CHECK(died(st, SIGSEGV) && has("crash?   writing: 0x20\n"));
    st = run("a jump", [] { ((void (*)())0x30)(); });
    CHECK(died(st, SIGSEGV) && has("crash? SIGSEGV at 0x30 ") && has("running: 0x30\n") && has("stack[0] " + g_exe));
    st = run("no such instruction", [] { __builtin_trap(); });
    CHECK(died(st, SIGILL) && has("crash? SIGILL at " + g_exe + "+0x") && !has("reading") && !has("running"));

    // an abort: how a Rust panic that can't go on, std::terminate and glibc end a program; a guard doesn't catch it
    st = run("an abort", [] { SEH_TRY { abort(); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { _exit(3); } });
    CHECK(died(st, SIGABRT) && count("crash? SIGABRT (Discord stopped itself) at ") == 1 && has("] " + g_exe + "+0x"));
    st = run("sent from outside", [] { for (;;) pause(); }, nullptr, true);
    CHECK(died(st, SIGABRT) && has("crash? SIGABRT (sent by another program) at "));

    // Cinder's own guarded reads are no crash
    st = run("a guarded read", [] {
        for (int i = 0; i < 100; i++) SEH_TRY { g_sink = read_at((const int*)0x18); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    });
    CHECK(WIFEXITED(st) && WEXITSTATUS(st) == 0 && g_log.empty());

    // whoever handled it before still does, installed before Cinder or after it
    st = run("a handler from before", [] {
        if (!sigsetjmp(g_back, 1)) g_sink = read_at((const int*)0x40);
        _exit(g_told == 1 && g_told_at == (void*)0x40 ? 7 : 8);
    }, [] { set_theirs(SIGSEGV, theirs); });
    CHECK(WIFEXITED(st) && WEXITSTATUS(st) == 7 && has("reading: 0x40\n"));
    st = run("a handler from after", [] {
        set_theirs(SIGSEGV, theirs);
        set_theirs(SIGABRT, theirs);
        for (int i = 0; i < 50; i++) if (!sigsetjmp(g_back, 1)) g_sink = read_at((const int*)0x40);
        if (!sigsetjmp(g_back, 1)) write_at((volatile int*)0x44);
        if (!sigsetjmp(g_back, 1)) abort();
        _exit(g_told == 52 ? 7 : 8);
    });
    CHECK(WIFEXITED(st) && WEXITSTATUS(st) == 7);
    CHECK(count("crash? SIGSEGV at ") == 2 && count("crash? SIGABRT") == 1);   // each place once
    st = run("one that sets the default and goes back", [] { set_theirs(SIGSEGV, theirs_then_default); g_sink = read_at((const int*)0x40); });
    CHECK(died(st, SIGSEGV) && count("crash? SIGSEGV at ") == 1);

    // the stack ran out: the handler has its own, and the lines start at the newest calls
    st = run("no stack left", [] { own_stack(); g_sink = deep(1); });
    CHECK(died(st, SIGSEGV) && has("crash? SIGSEGV at " + g_exe + "+0x") && count("] " + g_exe + "+0x") > 20);

    // two at once: both are written, one after the other, then the program ends
    st = run("two threads", [] {
        std::thread a([] { write_at((volatile int*)0x50); }), b([] { g_sink = read_at((const int*)0x54); });
        a.join(); b.join();
    });
    CHECK(died(st, SIGSEGV) && has(" another thread tid=") && (has("0x50\n") || has("0x54\n")));
    for (size_t at = 0; at < g_log.size(); at = g_log.find('\n', at) + 1) CHECK(g_log.compare(at + 12, 8, " crash? ") == 0);

    // nothing that lies in a register or on the stack, nor the address
    static uint64_t data[26];
    const char* abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    for (int i = 0; i < 26; i++) for (int k = 0; k < 8; k++) ((char*)&data[i])[k] = abc[(i * 11 + k * 7 + 3) % 64];
    g_log = std::string((const char*)&data[2], 8);
    CHECK(leaks(data[2]) && !leaks(data[3]));   // what leaks() must find
    st = run("made-up data", [] {
        asm volatile("mov %0, %%r15\n mov $400, %%ecx\n"
                     "1: mov %%ecx, %%eax\n xor %%edx, %%edx\n mov $26, %%ebx\n div %%ebx\n push (%%r15,%%rdx,8)\n dec %%ecx\n jnz 1b\n"
                     "mov (%%r15), %%rdi\n mov 8(%%r15), %%rsi\n mov 16(%%r15), %%rdx\n mov 24(%%r15), %%rcx\n mov 32(%%r15), %%r8\n"
                     "mov 40(%%r15), %%r9\n mov 48(%%r15), %%rax\n mov 56(%%r15), %%rbx\n mov 64(%%r15), %%rbp\n mov 72(%%r15), %%r10\n"
                     "mov 80(%%r15), %%r11\n mov 88(%%r15), %%r12\n mov 96(%%r15), %%r13\n mov 104(%%r15), %%r14\n mov 112(%%r15), %%r15\n"
                     "mov (%%rdi), %%rdi\n" :: "r"(data) : "memory");
    });
    CHECK(died(st, SIGSEGV) && has("reading: an address that can't exist\n") && has("rdi not readable, "));
    for (uint64_t v : data) CHECK(!leaks(v));
    st = run("half a value", [] { g_sink = read_at((const int*)(uintptr_t)(uint32_t)data[0]); });   // as a 32-bit register has it
    CHECK(died(st, SIGSEGV) && has("reading: not readable\n") && has("rdi not readable, ") && !leaks((uint32_t)data[0] | data[1] << 32));

    // a file that is only read isn't named; memory is only "readable"
    static const std::string secret = g_dir + "/alice-holiday.png";
    if (FILE* f = fopen(secret.c_str(), "wb")) { for (int i = 0; i < 5000; i++) fputc('x', f); fclose(f); }
    st = run("a mapped picture", [] {
        const int fd = open(secret.c_str(), O_RDONLY);
        volatile char* p = (volatile char*)mmap(nullptr, 5000, PROT_READ, MAP_PRIVATE, fd, 0);
        static char* heap = (char*)malloc(100);
        asm volatile("mov %1, %%rsi\n movb $1, (%0)\n" :: "D"(p), "r"(heap) : "rsi", "memory");
    });
    CHECK(died(st, SIGSEGV) && has("writing: readable\n") && has("rdi readable, rsi readable, ") && !has("alice"));
    st = run("a mapped file that ends", [] {
        const int fd = open(secret.c_str(), O_RDONLY);
        const int* p = (const int*)mmap(nullptr, 65536, PROT_READ, MAP_PRIVATE, fd, 0);
        g_sink = read_at(p + 4000);
    });
    CHECK(died(st, SIGBUS) && has("crash? SIGBUS at ") && has("(the mapped file ends before it)\n") && !has("alice"));

    // code outside every file (a hook's trampoline)
    st = run("a trampoline", [] {
        auto* code = (uint8_t*)mmap(nullptr, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        const uint8_t ud2[] = {0x0f, 0x0b};
        memcpy(code, ud2, 2);
        ((void (*)())code)();
    });
    CHECK(died(st, SIGILL) && has("crash? SIGILL at code in no file ") && has("stack[0] " + g_exe));

    // no log: nothing written, the program ends as before
    st = run("no log", [] { cinder_crash_trace_to(-1); g_sink = read_at((const int*)0x18); });
    CHECK(died(st, SIGSEGV) && g_log.empty());

    unlink(secret.c_str());
    unlink((g_dir + "/log").c_str());
    rmdir(dir);
    if (getenv("SHOW")) printf("%s", shown.c_str());
    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
