// What cindercore.log says about a crash: the signal, the thread, and where it was, as offsets into Phoenix,
// Cinder and the system's libraries, which `addr2line` and a map turn into functions. Cinder turns
// Phoenix's own crash reports off (core/vpcore.cpp), so without this nothing is left of one.
//
// It runs in the signal handler, on the thread's small alternate stack, while any lock may be held: no
// allocation, no stdio, no vp_log, no dladdr. Only system calls, and buffers that are there already.
// People share the log, so nothing from memory goes in: no register, no value on the stack, and an
// address only when it is close to null.
#include "platform/linux/crash_log.h"
#include <atomic>
#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <ucontext.h>
#include <unistd.h>

uint8_t* cinder_exe_lo();   // platform/linux/win32.cpp
uint8_t* cinder_exe_hi();

namespace {
int g_fd = -1;
long g_utc_offset = 0;              // localtime() isn't safe in a handler
uintptr_t g_exe_lo = 0, g_exe_hi = 0;

struct Line {
    char text[1200];
    size_t n = 0;
    void put(char c) { if (n < sizeof text - 1) text[n++] = c; }
    void put(const char* s) { while (*s) put(*s++); }
    void number(uint64_t v, unsigned base, int width = 1) {
        char d[24];
        int k = 0;
        do { d[k++] = "0123456789abcdef"[v % base]; v /= base; } while (v || k < width);
        while (k) put(d[--k]);
    }
    void hex(uint64_t v) { put("0x"); number(v, 16); }
    void time() {
        timespec t;
        clock_gettime(CLOCK_REALTIME, &t);
        const long s = ((t.tv_sec + g_utc_offset) % 86400 + 86400) % 86400;
        number((uint64_t)s / 3600, 10, 2); put(':'); number((uint64_t)s / 60 % 60, 10, 2); put(':'); number((uint64_t)s % 60, 10, 2);
        put('.'); number((uint64_t)t.tv_nsec / 1000000, 10, 3); put(' ');
    }
    void write_to(int fd) {   // in one piece: the log is open for appending, and others go on writing
        text[n++] = '\n';
        (void)!write(fd, text, n);
        n = 0;
    }
};

// The code in memory, from /proc/self/maps: which file, and where its first byte is.
struct Code { uintptr_t lo, hi, base; bool readable; char name[40]; };
Code g_code[512];
int g_ncode = 0;
char g_map_line[512], g_map_file[64];
uintptr_t g_map_base = 0;

uint64_t parse_hex(const char*& p) {
    uint64_t v = 0;
    for (;; p++) {
        const char c = *p;
        if (c >= '0' && c <= '9') v = v * 16 + (uint64_t)(c - '0');
        else if (c >= 'a' && c <= 'f') v = v * 16 + (uint64_t)(c - 'a' + 10);
        else return v;
    }
}

// "7f00-7f10 r-xp 00001000 fd:01 1234   /usr/lib/libc.so.6"; last: the end of the line's path (a long line is cut).
void map_line(const char* last) {
    const char* p = g_map_line;
    const uintptr_t lo = parse_hex(p);
    if (*p++ != '-') return;
    const uintptr_t hi = parse_hex(p);
    if (*p++ != ' ' || !p[0] || !p[1] || !p[2] || !p[3] || p[4] != ' ') return;
    const char* perms = p;
    const char* file = strchr(p + 5, ' ');   // past the offset: device and inode are the same for one file
    if (!file) return;
    file++;
    size_t n = strcspn(file, " ");
    n += strcspn(file + n + (file[n] != 0), " ") + (file[n] != 0);
    if (n >= sizeof g_map_file) return;
    const bool none = n >= 2 && file[n - 1] == '0' && file[n - 2] == ' ';   // inode 0: not a file
    if (none) return;
    if (memcmp(g_map_file, file, n) != 0 || g_map_file[n]) {
        memcpy(g_map_file, file, n);
        g_map_file[n] = 0;
        g_map_base = lo;
    }
    if (perms[2] != 'x') return;
    Code* prev = g_ncode ? &g_code[g_ncode - 1] : nullptr;
    if (prev && prev->hi == lo && prev->base == g_map_base) { prev->hi = hi; return; }
    if (g_ncode == (int)(sizeof g_code / sizeof *g_code)) return;
    Code& c = g_code[g_ncode++];
    c = {lo, hi, g_map_base, perms[0] == 'r', ""};
    if (lo >= g_exe_lo && lo < g_exe_hi) {
        c.base = g_exe_lo;
        memcpy(c.name, "Phoenix", 8);
        return;
    }
    // Only the name of a library, which no person chose; anything else is just "a file".
    size_t k = 0;
    for (const char* s = last; k < sizeof c.name - 1; s++) {
        const bool word = (*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') || (*s >= '0' && *s <= '9') || (*s && strchr("._+-", *s));
        if (!word) break;
        c.name[k++] = *s;
    }
    c.name[k] = 0;
    if (!strstr(c.name, ".so")) memcpy(c.name, "a file", 7);
}

void read_maps() {
    g_ncode = 0;
    g_map_file[0] = 0;
    int fd = open("/proc/self/maps", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    static char buf[4096], last[64];
    size_t n = 0, k = 0;
    for (;;) {
        const ssize_t got = read(fd, buf, sizeof buf);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) break;
        for (ssize_t i = 0; i < got; i++) {
            if (buf[i] == '\n') {
                g_map_line[n] = last[k] = 0;
                map_line(last);
                n = k = 0;
                continue;
            }
            if (n < sizeof g_map_line - 1) g_map_line[n++] = buf[i];
            if (buf[i] == '/') k = 0;
            else if (k < sizeof last - 1) last[k++] = buf[i];
        }
    }
    close(fd);
}

const Code* code_at(uintptr_t a) {
    for (int i = 0; i < g_ncode; i++) if (a >= g_code[i].lo && a < g_code[i].hi) return &g_code[i];
    return nullptr;
}

// Whether the instruction before a is a call: most old values on a stack that point into code aren't after one.
bool after_call(const Code& c, uintptr_t a) {
    if (!c.readable || a < c.lo + 7) return false;
    const uint8_t* p = (const uint8_t*)a;
    auto call = [](uint8_t modrm) { return (modrm & 0x38) == 0x10; };
    return p[-5] == 0xE8 || (p[-6] == 0xFF && call(p[-5])) || (p[-7] == 0xFF && call(p[-6])) ||
           (p[-2] == 0xFF && call(p[-1])) || (p[-3] == 0xFF && call(p[-2])) || (p[-4] == 0xFF && call(p[-3]));
}

void where(Line& l, uintptr_t a) {
    const Code* c = code_at(a);
    if (!c) { l.put("no code of a file"); return; }
    l.put(c->name); l.put('+'); l.hex(a - c->base);
}

const char* signal_name(int sig) {
    switch (sig) {
    case SIGSEGV: return "SIGSEGV";
    case SIGBUS: return "SIGBUS";
    case SIGILL: return "SIGILL";
    case SIGFPE: return "SIGFPE";
    case SIGABRT: return "SIGABRT";
    }
    return "signal";
}

uint64_t g_stack[2048];
// The words from sp up, as many as there are: a page at a time, and through the kernel, which says no instead of faulting.
// After a stack overflow sp is below the stack, so it looks a few pages up for where that begins.
size_t read_stack(uintptr_t sp) {
    size_t got = 0;
    int below = 16;
    sp &= ~(uintptr_t)7;
    while (got < sizeof g_stack) {
        size_t n = 4096 - ((sp + got) & 4095);
        if (n > sizeof g_stack - got) n = sizeof g_stack - got;
        iovec here{(char*)g_stack + got, n}, there{(void*)(sp + got), n};
        if (syscall(SYS_process_vm_readv, getpid(), &here, 1ul, &there, 1ul, 0ul) != (ssize_t)n) {
            if (got || !below--) break;
            sp = (sp | 4095) + 1;
            continue;
        }
        got += n;
    }
    return got / 8;
}

void on_crash(int sig, const siginfo_t* info, const void* context) {
    static std::atomic<pid_t> writer{0};   // the thread that writes: one at a time
    static int said = 0;
    static uintptr_t last = 0;
    const pid_t self = (pid_t)syscall(SYS_gettid);
    if (g_fd < 0) return;
    // Whoever returns from here ends the process, so another thread's report gets a second to be written. Its own: a crash in here.
    pid_t free = 0;
    for (int ms = 0; !writer.compare_exchange_strong(free, self, std::memory_order_acquire); ms++, free = 0) {
        if (free == self || ms == 1000) return;
        const timespec t{0, 1000000};
        nanosleep(&t, nullptr);
    }
    uintptr_t at = 0, sp = 0;
#if defined(__x86_64__)
    const auto& r = ((const ucontext_t*)context)->uc_mcontext.gregs;
    at = (uintptr_t)r[REG_RIP];
    sp = (uintptr_t)r[REG_RSP];
#endif
    // A handler that returns (Rust's, for one) gets the same fault again. And whoever lives on after crashes
    // doesn't fill the log.
    if (said < 4 && !(said && at == last)) {
        said++;
        last = at;
        read_maps();
        static Line l;
        l.time();
        l.put("crash: "); l.put(signal_name(sig));
        l.put(" (code "); if (info->si_code < 0) l.put('-'); l.number((uint64_t)(info->si_code < 0 ? -(int64_t)info->si_code : info->si_code), 10);
        l.put(") at "); where(l, at);
        if (info->si_code > 0 && (sig == SIGSEGV || sig == SIGBUS)) {
            const uintptr_t a = (uintptr_t)info->si_addr;
            if (a < 0x10000) { l.put(", address "); l.hex(a); } else l.put(", an address that isn't null");
        }
        l.put(", thread "); l.number((uint64_t)self, 10);
        char name[17] = {};   // what the program called it: "tokio-runtime-w"
        prctl(PR_GET_NAME, name);
        l.put(" (");
        for (const char* s = name; *s; s++) l.put((*s >= '0' && *s <= '9') || (*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') || *s == '-' || *s == '_' ? *s : '.');
        l.put(')');
        l.write_to(g_fd);

        const size_t words = read_stack(sp);
        int shown = 0;
        for (size_t i = 0; i < words && shown < 24; i++) {
            const Code* c = code_at(g_stack[i]);
            if (!c || !after_call(*c, g_stack[i])) continue;
            if (shown % 8 == 0) { if (shown) l.write_to(g_fd); l.time(); l.put("crash:   called from"); }
            l.put(' '); where(l, g_stack[i]);
            shown++;
        }
        if (shown) l.write_to(g_fd);
    }
    writer.store(0, std::memory_order_release);
}
}  // namespace

void cinder_crash_log_install(int fd) {
    const time_t now = time(nullptr);
    tm t{};
    if (localtime_r(&now, &t)) g_utc_offset = t.tm_gmtoff;
    g_exe_lo = (uintptr_t)cinder_exe_lo();
    g_exe_hi = (uintptr_t)cinder_exe_hi();
    g_fd = fd;
    cinder_on_crash = on_crash;
}
