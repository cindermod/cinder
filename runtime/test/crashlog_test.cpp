// core/crashlog.cpp: the crash lines name places, not values. Run from runtime/: test\crashlog_test.cmd  (Windows)
// Every register, the stack and both addresses get made-up data; none of it may be in the lines.
#include "core/crashlog.cpp"
#include <cstdarg>
#include <cstring>
#include <string>
#include <vector>

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char line[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    g_log += line;
    g_log += '\n';
}
static size_t g_on_disk = 0;   // how much of it was flushed
void cinder_log_flush() { g_on_disk = g_log.size(); }
static int g_checks = 0, g_fail = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s\n%s", __LINE__, #c, g_log.c_str()); } } while (0)
static bool has(const std::string& s) { return g_log.find(s) != std::string::npos; }

static std::string lower(std::string s) { for (char& c : s) if (c >= 'A' && c <= 'Z') c += 32; return s; }
// Whether v is in the lines: as a number, as its bytes in order, or one half of either.
static bool leaks(uint64_t v) {
    char hex[17], bytes[17], text[9] = {};
    snprintf(hex, sizeof hex, "%016llx", (unsigned long long)v);
    memcpy(text, &v, 8);
    for (int i = 0; i < 8; i++) snprintf(bytes + 2 * i, 3, "%02x", (unsigned char)text[i]);
    const std::string log = lower(g_log);
    for (const std::string& s : {std::string(hex), std::string(bytes)})
        for (const std::string& half : {s.substr(0, 8), s.substr(8)}) if (log.find(half) != std::string::npos) return true;
    return g_log.find(std::string(text, 4)) != std::string::npos || g_log.find(std::string(text + 4, 4)) != std::string::npos;
}
static void report(DWORD code, uint64_t at, uint64_t how, uint64_t addr, CONTEXT& c) {
    EXCEPTION_RECORD r = {};
    r.ExceptionCode = code;
    r.ExceptionAddress = (void*)at;
    r.NumberParameters = 2;
    r.ExceptionInformation[0] = how;
    r.ExceptionInformation[1] = addr;
    EXCEPTION_POINTERS p = {&r, &c};
    g_log.clear();
    g_count = 0;
    on_exception(&p);
}
static volatile int g_sink;
static void fault(const int* p) {   // a real one, through the installed handler
    __try { g_sink = *p; } __except (EXCEPTION_EXECUTE_HANDLER) {}
}

int main() {
    // 26 groups of 8 characters, as text of any kind lies in memory
    const char* abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    std::vector<uint64_t> data;
    for (int i = 0; i < 26; i++) {
        char t[8];
        for (int k = 0; k < 8; k++) t[k] = abc[(i * 11 + k * 7 + 3) % 64];
        uint64_t v;
        memcpy(&v, t, 8);
        data.push_back(v);
    }
    for (const char* fmt : {"%llx", "%016llX", "%.8s"}) {   // what leaks() must find
        g_log.clear();
        if (fmt[1] == '.') vp_log(fmt, (const char*)&data[2]); else vp_log(fmt, (unsigned long long)data[2]);
        CHECK(leaks(data[2]) && !leaks(data[3]));
    }
    static uint64_t stack[64];
    for (int i = 0; i < 64; i++) stack[i] = data[i % data.size()];
    CONTEXT c = {};
    size_t n = 0;
#if defined(_M_ARM64)
    for (DWORD64& x : c.X) x = data[n++ % data.size()];
    c.Lr = data[n++ % data.size()];
    c.Sp = (DWORD64)stack;
#else
    for (DWORD64* x : {&c.Rax, &c.Rcx, &c.Rdx, &c.Rbx, &c.Rbp, &c.Rsi, &c.Rdi, &c.R8, &c.R9, &c.R10, &c.R11, &c.R12, &c.R13, &c.R14, &c.R15, &c.Rip}) *x = data[n++ % data.size()];
    c.Rsp = (DWORD64)stack;
#endif
    for (DWORD code : {EXCEPTION_ACCESS_VIOLATION, EXCEPTION_ILLEGAL_INSTRUCTION, EXCEPTION_STACK_OVERFLOW, (DWORD)0xC0000409, EXCEPTION_INT_DIVIDE_BY_ZERO, (DWORD)0xC0000374})
        for (uint64_t how : {0, 1, 8}) {
            report(code, data[24], how, data[25], c);
            CHECK(has("crash? exception") && has("not readable"));
            CHECK(g_on_disk == g_log.size());   // Discord may be gone right after
            bool any = false;
            for (uint64_t v : data) any |= leaks(v);
            CHECK(!any);
        }
    // half a value, as a 32-bit register has it
#if defined(_M_ARM64)
    DWORD64 &a1 = c.X0, &a2 = c.X1, &a3 = c.X2, &a4 = c.X3;
    const std::string n1 = "x0", n2 = "x1", n3 = "x2", n4 = "x3";
#else
    DWORD64 &a1 = c.Rcx, &a2 = c.Rdx, &a3 = c.R8, &a4 = c.R9;
    const std::string n1 = "rcx", n2 = "rdx", n3 = "r8", n4 = "r9";
#endif
    a1 = data[0] & 0xffffffff;
    report(EXCEPTION_ACCESS_VIOLATION, (uint64_t)&main, 0, 0x18, c);
    CHECK(!leaks(a1 | data[1] << 32));

    // what finds a bug stays: small numbers, places in modules, and whether there is memory
    static char* heap = new char[64];
    a1 = 0; a2 = 0xffff; a3 = (uint64_t)&main; a4 = (uint64_t)heap;
    stack[3] = (uint64_t)&main;
    report(EXCEPTION_ACCESS_VIOLATION, (uint64_t)&main, 1, 0x18, c);
    CHECK(has("exception c0000005 at crashlog_test.exe+0x") && has("writing: 0x18\n"));
    CHECK(has(" " + n1 + " 0x0\n") && has(" " + n2 + " 0xffff\n") && has(" " + n3 + " crashlog_test.exe+0x") && has(" " + n4 + " readable\n"));
    CHECK(has("stack[3] crashlog_test.exe+0x") && !leaks((uint64_t)heap));
    a1 = 0x10000;
    report(EXCEPTION_ACCESS_VIOLATION, (uint64_t)&main, 8, (uint64_t)heap, c);
    CHECK(!has("0x10000\n") && has("running: readable\n"));

    // code outside every module (a hook's stub) is named without its address
    void* stub = VirtualAlloc(nullptr, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    stack[5] = (uint64_t)stub;
    report(EXCEPTION_ILLEGAL_INSTRUCTION, (uint64_t)stub, 0, 0, c);
    CHECK(stub && has(" at readable tid=") && has("stack[5] readable\n") && !leaks((uint64_t)stub));

    crashlog_install();
    g_log.clear();
    g_count = 0;
    fault((const int*)0x10);
    CHECK(has("exception c0000005 at crashlog_test.exe+0x") && has("reading: 0x10\n"));
    g_log.clear();
    fault((const int*)data[7]);
    CHECK(has("exception c0000005") && !leaks(data[7]));

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
