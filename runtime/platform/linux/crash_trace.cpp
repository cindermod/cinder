// Writes what crashed Discord to cindercore.log, as core/crashlog.cpp does on Windows: the kind of fault, module + offset,
// the registers and the return addresses on the stack. Phoenix's own crash reports are off while Cinder runs
// (core/vpcore.cpp), so without this a crash that a hook caused leaves nothing.
//
// This runs in the signal handler of a thread that may hold any lock, with a broken heap and little stack left. So: only
// system calls that are allowed there, everything in static memory, no stdio, no malloc, no lock. The modules come from
// /proc/self/maps, read at that moment: that needs no list kept up to date, and no lock of the dynamic linker's.
//
// Places are named, not values: a module and the offset in it, a number under 0x10000 (null, or an offset from it), and of
// anything else only whether there is memory. What lies in a register can be somebody's text, and people share this log.
// Only a file that holds code is named, never another one that is mapped (a picture, a font).
// Some compilers (Ubuntu's) put in forms of memmove and read that check a size and end the program when it is wrong. In the
// handler of a crash that would hide the crash itself.
#undef _FORTIFY_SOURCE
#include "platform/linux/crash_trace.h"
#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <poll.h>
#include <sys/syscall.h>
#include <ucontext.h>
#include <unistd.h>

#if defined(__SANITIZE_ADDRESS__)
#define NO_ASAN __attribute__((no_sanitize("address")))   // it reads the whole stack
#else
#define NO_ASAN
#endif

namespace {

constexpr int kMaxRegions = 16384, kMaxModules = 1024, kNameSize = 48;
constexpr int kMaxTraces = 8;           // different places; a program can use such signals on purpose and go on
constexpr int kStackWords = 4096, kStackShown = 32;
constexpr uintptr_t kSmall = 0x10000;

int g_fd = -1;
long g_utc_offset = 0;                  // localtime() isn't allowed in a signal handler
std::atomic<int> g_busy{0};             // the thread that is writing
uintptr_t g_seen[kMaxTraces];           // where: a handler after ours may let the same instruction fault again
int g_nseen = 0;

struct Region { uintptr_t lo, hi; int16_t module; bool r, x; };
struct Module { uintptr_t base; uint64_t id; bool code; char name[kNameSize]; };
Region g_regions[kMaxRegions];
Module g_modules[kMaxModules];
int g_nregions = 0, g_nmodules = 0;
char g_maps[65536];

// ---- one line of the log, written with one write()
char g_line[1024];
size_t g_len = 0;
void put(char c) { if (g_len + 1 < sizeof g_line) g_line[g_len++] = c; }
void put(const char* s) { while (*s) put(*s++); }
void put_dec(uint64_t v, int width = 1) {
    char b[24];
    int n = 0;
    do { b[n++] = (char)('0' + v % 10); v /= 10; } while (v);
    while (n < width) b[n++] = '0';
    while (n) put(b[--n]);
}
void put_hex(uint64_t v) {
    char b[20];
    int n = 0;
    do { b[n++] = "0123456789abcdef"[v & 15]; v >>= 4; } while (v);
    put("0x");
    while (n) put(b[--n]);
}
// "12:34:56.789 crash? ", as every line of the log begins.
void begin_line() {
    timespec now{};
    clock_gettime(CLOCK_REALTIME, &now);
    const uint64_t day = (uint64_t)(((now.tv_sec + g_utc_offset) % 86400 + 86400) % 86400);
    g_len = 0;
    put_dec(day / 3600, 2); put(':'); put_dec(day / 60 % 60, 2); put(':'); put_dec(day % 60, 2);
    put('.'); put_dec((uint64_t)now.tv_nsec / 1000000, 3);
    put(" crash? ");
}
void end_line() {
    g_line[g_len++] = '\n';   // (put leaves room for it)
    for (size_t at = 0; at < g_len;) {
        const ssize_t n = write(g_fd, g_line + at, g_len - at);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return;
        at += (size_t)n;
    }
}

// ---- /proc/self/maps: "lo-hi rwxp offset major:minor inode   path"
uint64_t hex(const char*& p, const char* end) {
    uint64_t v = 0;
    for (; p < end; p++) {
        const int d = *p >= '0' && *p <= '9' ? *p - '0' : *p >= 'a' && *p <= 'f' ? *p - 'a' + 10 : -1;
        if (d < 0) break;
        v = v << 4 | (unsigned)d;
    }
    return v;
}
void maps_line(const char* p, const char* end) {
    if (g_nregions >= kMaxRegions) return;
    Region& g = g_regions[g_nregions];
    g.lo = hex(p, end);
    if (p >= end || *p++ != '-') return;
    g.hi = hex(p, end);
    if (end - p < 6 || g.hi <= g.lo) return;
    g.r = p[1] == 'r';
    g.x = p[3] == 'x';
    p += 6;
    const uint64_t offset = hex(p, end);
    uint64_t id = 0x14650fb0739d0383ull;      // the file: device and inode
    for (int field = 0; field < 2; field++) {
        while (p < end && *p == ' ') p++;
        for (; p < end && *p != ' '; p++) id = (id ^ (unsigned char)*p) * 1099511628211ull;
    }
    while (p < end && *p == ' ') p++;
    g.module = -1;
    if (p < end) {
        const Module* last = g_nmodules ? &g_modules[g_nmodules - 1] : nullptr;
        if (*p == '[') id ^= g.lo;              // "[vdso]", "[stack]": no file, each its own
        if ((!last || last->id != id || !offset) && g_nmodules < kMaxModules) {
            Module& m = g_modules[g_nmodules++];
            m.base = g.lo - offset;
            m.id = id;
            m.code = false;
            const char* name = p;
            for (const char* c = p; c < end; c++) if (*c == '/') name = c + 1;
            int n = 0;
            for (; name < end && *name != ' ' && n < kNameSize - 1; name++)
                m.name[n++] = *name > ' ' && *name < 127 ? *name : '?';
            m.name[n] = 0;
            last = &m;
        }
        if (last && last->id == id) {
            g.module = (int16_t)(last - g_modules);
            g_modules[g.module].code |= g.x;
        }
    }
    g_nregions++;
}
void read_maps() {
    g_nregions = g_nmodules = 0;
    const int fd = open("/proc/self/maps", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    size_t have = 0;
    for (;;) {
        const ssize_t n = read(fd, g_maps + have, sizeof g_maps - have);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        have += (size_t)n;
        const char *p = g_maps, *end = g_maps + have;
        while (const char* nl = (const char*)memchr(p, '\n', (size_t)(end - p))) { maps_line(p, nl); p = nl + 1; }
        have = (size_t)(end - p);
        if (have == sizeof g_maps) break;       // no such line
        memmove(g_maps, p, have);
    }
    close(fd);
}
const Region* region_of(uintptr_t a) {
    int lo = 0, hi = g_nregions;
    while (lo < hi) {
        const int mid = (lo + hi) / 2;
        if (g_regions[mid].hi <= a) lo = mid + 1; else hi = mid;
    }
    return lo < g_nregions && g_regions[lo].lo <= a ? &g_regions[lo] : nullptr;
}

void put_place(uintptr_t a) {
    if (a < kSmall) return put_hex(a);
    if (!g_nregions) return put("?");
    const Region* g = region_of(a);
    if (g && g->module >= 0 && g_modules[g->module].code) {
        put(g_modules[g->module].name); put('+'); put_hex(a - g_modules[g->module].base);
    } else put(!g || !g->r ? "not readable" : g->x ? "code in no file" : "readable");   // (a hook's trampoline is such code)
}

// Whether a is where a call returns to: in code, right after a call instruction. What else points into code is mostly not.
bool returns_here(uintptr_t a) {
    const Region* g = region_of(a);
    if (a < kSmall || !g || !g->x || !g->r || a - g->lo < 8) return false;
#if defined(__x86_64__)
    const uint8_t* p = (const uint8_t*)a;
    if (p[-5] == 0xE8) return true;             // call rel32
    auto indirect = [&](int n) { return p[-n] == 0xFF && (p[-n + 1] & 0x38) == 0x10; };   // call [..] or a register
    return indirect(2) || indirect(3) || indirect(4) || indirect(6) || indirect(7);
#else
    return true;
#endif
}

NO_ASAN void put_stack(uintptr_t sp) {
    sp = (sp + 7) & ~(uintptr_t)7;
    const Region* g = region_of(sp);
    // The stack ran out: it points below the stack, and the newest calls are at its end.
    if (!g || !g->r) {
        for (int i = 0; i < g_nregions; i++)
            if (g_regions[i].lo > sp && g_regions[i].r) { g = &g_regions[i]; break; }
        if (!g || !g->r || g->lo <= sp || g->lo - sp > (1u << 20)) return;
        sp = g->lo;
    }
    const uintptr_t* word = (const uintptr_t*)sp;
    const uintptr_t words = (g->hi - sp) / sizeof *word;
    for (uintptr_t i = 0, shown = 0; i < words && i < (uintptr_t)kStackWords && shown < (uintptr_t)kStackShown; i++) {
        const uintptr_t v = word[i];
        if (!returns_here(v)) continue;
        begin_line();
        put("  stack["); put_dec(i); put("] "); put_place(v);
        end_line();
        shown++;
    }
}

const char* name_of(int sig) {
    switch (sig) {
        case SIGSEGV: return "SIGSEGV";
        case SIGBUS: return "SIGBUS";
        case SIGILL: return "SIGILL";
        case SIGFPE: return "SIGFPE";
        case SIGABRT: return "SIGABRT";
        default: return "a signal";
    }
}

void write_trace(int sig, const siginfo_t* info, const ucontext_t* c, uintptr_t pc, pid_t tid) {
    read_maps();
    begin_line();
    put(name_of(sig));
    const bool sent = info->si_code == SI_USER || info->si_code == SI_TKILL || info->si_code == SI_QUEUE;
    if (sent) put(info->si_pid == getpid() ? " (Discord stopped itself)" : " (sent by another program)");
    put(" at "); put_place(pc);
    put(tid == getpid() ? " main thread" : " another thread"); put(" tid="); put_dec((uint64_t)tid);
    if (!g_nregions) put(" (/proc/self/maps can't be read: no places)");
    end_line();
#if defined(__x86_64__)
    const greg_t* r = c->uc_mcontext.gregs;
    if (!sent && (sig == SIGSEGV || sig == SIGBUS)) {
        begin_line();
        const greg_t err = r[REG_ERR];
        put(err & 16 ? "  running: " : err & 2 ? "  writing: " : "  reading: ");
        // (the processor doesn't say which address it was then)
        if (info->si_code == SI_KERNEL && !info->si_addr) put("an address that can't exist");
        else put_place((uintptr_t)info->si_addr);
        if (sig == SIGBUS && info->si_code == BUS_ADRERR) put(" (the mapped file ends before it)");
        end_line();
    }
    static const struct { const char* name; int at; } regs[] = {
        {"rdi", REG_RDI}, {"rsi", REG_RSI}, {"rdx", REG_RDX}, {"rcx", REG_RCX}, {"r8", REG_R8}, {"r9", REG_R9},
        {"rax", REG_RAX}, {"rbx", REG_RBX}, {"rbp", REG_RBP}, {"r10", REG_R10}, {"r11", REG_R11}, {"r12", REG_R12},
        {"r13", REG_R13}, {"r14", REG_R14}, {"r15", REG_R15}};
    begin_line();
    for (int i = 0; i < 15; i++) {   // (the first six are the arguments, at a function's start)
        if (i == 6) { end_line(); begin_line(); }
        put(i % 6 ? ", " : i < 12 ? "  " : ", ");
        put(regs[i].name); put(' '); put_place((uintptr_t)r[regs[i].at]);
    }
    end_line();
    put_stack((uintptr_t)r[REG_RSP]);
#endif
}

void on_unguarded(int sig, const siginfo_t* info, const void* context) {
    const pid_t tid = (pid_t)syscall(SYS_gettid);
    const int kept_errno = errno;
    int nobody = 0;
    // A second thread that crashes waits: passed on, its signal would end the program in the middle of the first one's lines.
    for (int waited = 0; !g_busy.compare_exchange_strong(nobody, tid); nobody = 0) {
        if (nobody == tid || (waited += 10) > 2000) { errno = kept_errno; return; }   // (this very code crashed)
        poll(nullptr, 0, 10);
    }
    const auto* c = (const ucontext_t*)context;
#if defined(__x86_64__)
    const uintptr_t pc = (uintptr_t)c->uc_mcontext.gregs[REG_RIP];
#else
    const uintptr_t pc = 0;
#endif
    bool seen = g_nseen >= kMaxTraces;
    for (int i = 0; i < g_nseen; i++) seen |= g_seen[i] == pc;
    if (!seen) {
        g_seen[g_nseen++] = pc;
        write_trace(sig, info, c, pc, tid);
    }
    g_busy.store(0);
    errno = kept_errno;
}
}  // namespace

void cinder_crash_trace_to(int fd) {
    const time_t now = time(nullptr);
    tm t{};
    if (localtime_r(&now, &t)) g_utc_offset = t.tm_gmtoff;
    g_fd = fd;
    __atomic_store_n(&cinder_unguarded_fault, fd < 0 ? nullptr : &on_unguarded, __ATOMIC_RELEASE);
}

int cinder_log_fd();   // core/vpcore.cpp
void crashlog_install() { cinder_crash_trace_to(cinder_log_fd()); }
