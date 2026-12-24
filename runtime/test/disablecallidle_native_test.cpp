// DisableCallIdle's native side (plugins/disableCallIdle/native.cpp) with core/plugins.cpp, without
// Phoenix: when Cinder starts it (the startup gate), the one-byte change to the call idle check and
// its undoing through the setCamp helper, the pattern check before every write, and the page
// protection around it (a failed restore or flush reported, the page's own protection kept and
// given back before the next change). Settings, symbols, VirtualProtect and FlushInstructionCache are stubbed
// below; "Phoenix's code" is a buffer holding the 989 handler's bytes.
//   sh test/disablecallidle_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "core/plugins.h"
#include "json.hpp"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
static std::string g_build;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static std::vector<std::string> g_logs;

void cinder_feature(const char*, bool) {}
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "DisableCallIdle") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return 1; }
nlohmann::json cinder_setting(const char*, const char*) { return nullptr; }

// The page's protection as VirtualProtect leaves it, every call, and whether the byte was only
// written while the page was writable.
static DWORD g_prot = PAGE_EXECUTE_READ;
// g_protect_fail: the number of the first call that fails, g_protect_fails how many fail from it.
static int g_protects = 0, g_flushes = 0, g_protect_fail = 0, g_protect_fails = 1;
static bool g_flush_fail = false;
static const void* g_flushed = nullptr;
static const void* g_protected = nullptr;
BOOL VirtualProtect(void* p, size_t n, DWORD prot, DWORD* old) {
    g_protects++;
    if (g_protect_fail && g_protects >= g_protect_fail && g_protects < g_protect_fail + g_protect_fails) return FALSE;
    if (n != 1) return FALSE;
    g_protected = p;
    *old = g_prot;
    g_prot = prot;
    return TRUE;
}
static bool g_query_fail = false;
size_t VirtualQuery(const void*, MEMORY_BASIC_INFORMATION* out, size_t n) {
    if (g_query_fail) return 0;
    out->Protect = g_prot;
    return n;
}
BOOL FlushInstructionCache(HANDLE, const void* p, size_t n) {
    g_flushes++;
    g_flushed = n == 1 ? p : nullptr;
    return g_flush_fail ? FALSE : TRUE;
}

// 2.0.101989's handler around the check: call accessor; nop; cmp rax, 1; jne rel32; ...
static uint8_t g_code[16];
static const uint8_t k989[16] = {0xe8, 0xfa, 0x46, 0x2b, 0x00, 0x90, 0x48, 0x83, 0xf8, 0x01, 0x0f, 0x85, 0x16, 0x04, 0x00, 0x00};
static uint8_t* const g_cmp = g_code + 6;

static void reset(const char* build, bool sym = true) {
    memcpy(g_code, k989, sizeof g_code);
    g_build = build;
    g_symbols.clear();
    if (sym) g_symbols["voice_call_idle_check"] = g_cmp;
    g_logs.clear();
    g_prot = PAGE_EXECUTE_READ;
    g_protects = g_flushes = g_protect_fail = 0;
    g_protect_fails = 1;
    g_flush_fail = false;
    g_flushed = g_protected = nullptr;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool code_is(uint8_t imm) {
    uint8_t want[16];
    memcpy(want, k989, sizeof want);
    want[9] = imm;
    return memcmp(g_code, want, sizeof want) == 0;
}
static nlohmann::json helper(nlohmann::json args) {
    const NativeHelper* h = cinder_native_helper("DisableCallIdle", "setCamp");
    return h ? h->fn(args) : nlohmann::json("no helper");
}

int main() {
    // Startup: off the baseline build, vpcore.cpp runs cinder_install_native_patches(true), so on
    // 2.0.101989 only portable native patches install. With the plugin on, the check takes bucket
    // 1's answer: one byte written, the page's protection back as it was, the cache flushed.
    g_enabled = true;
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(code_is(0x7f));
    CHECK(g_protects == 2 && g_protected == g_cmp + 3 && g_prot == PAGE_EXECUTE_READ);
    CHECK(g_flushes == 1 && g_flushed == g_cmp + 3);
    CHECK(logged("idle DM calls are kept"));

    // stop() puts Phoenix's check back, start() ours again; a repeat writes nothing.
    CHECK(helper({false}) == true && code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    CHECK(helper({true}) == true && code_is(0x7f));
    int protects = g_protects, flushes = g_flushes;
    CHECK(helper({true}) == true && code_is(0x7f) && g_protects == protects && g_flushes == flushes);
    CHECK(helper({false}) == true && code_is(0x01));
    CHECK(helper({false}) == true && code_is(0x01) && g_protects == protects + 2);

    // Anything but one boolean: nothing done.
    for (nlohmann::json bad : {nlohmann::json::array(), nlohmann::json({1}), nlohmann::json({"true"}), nlohmann::json(nullptr)}) {
        protects = g_protects;
        CHECK(helper(bad) == false && code_is(0x01) && g_protects == protects);
    }

    // The 4 bytes changed by something else after startup: refused and logged before any write.
    const struct { int at; uint8_t v; } changed[] = {{9, 0x02}, {9, 0x00}, {8, 0xf9}, {6, 0x49}, {10, 0x90}, {11, 0x84}};
    for (auto c : changed) {
        memcpy(g_code, k989, sizeof g_code);
        g_code[c.at] = c.v;
        g_logs.clear();
        protects = g_protects;
        CHECK(helper({true}) == false && g_code[c.at] == c.v && g_protects == protects);
        CHECK(logged("not `cmp rax, 1; jne` any more"));
    }
    // A short jne (75 rel8) is a jne too.
    memcpy(g_code, k989, sizeof g_code);
    g_code[10] = 0x75;
    CHECK(helper({true}) == true && g_cmp[3] == 0x7f);
    memcpy(g_code, k989, sizeof g_code);

    // VirtualProtect failing: nothing written, no flush.
    g_protect_fail = g_protects + 1;
    flushes = g_flushes;
    CHECK(helper({true}) == false && code_is(0x01) && g_flushes == flushes);
    CHECK(logged("could not be made writable"));
    g_protect_fail = 0;

    // Giving the protection back failing: the byte is written (and flushed) but setCamp says false
    // and logs it; the page is left writable, as the failure leaves it. The next change gives the
    // page its own protection back first (not the writable one), then changes the byte.
    CHECK(code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    g_logs.clear();
    g_protect_fail = g_protects + 2;   // the second call: the restore
    flushes = g_flushes;
    CHECK(helper({true}) == false && code_is(0x7f) && g_flushes == flushes + 1);
    CHECK(g_prot == PAGE_EXECUTE_READWRITE);
    CHECK(logged("could not get its protection (0x20) back, will retry"));
    g_protect_fail = 0;
    g_logs.clear();
    protects = g_protects;
    CHECK(helper({false}) == true && code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    CHECK(g_protects == protects + 3 && logged("has its protection back"));

    // ... and while giving it back keeps failing, turning the plugin off (stop()) still puts
    // Phoenix's byte back: the page is writable. No new VirtualProtect, which would save the
    // writable protection as the page's own; setCamp says false, the protection still being due.
    g_protect_fail = g_protects + 2;
    CHECK(helper({true}) == false && code_is(0x7f) && g_prot == PAGE_EXECUTE_READWRITE);
    g_protect_fail = g_protects + 1;
    g_protect_fails = 1000;
    g_logs.clear();
    protects = g_protects;
    flushes = g_flushes;
    CHECK(helper({false}) == false && code_is(0x01) && g_protects == protects + 1);
    CHECK(g_flushes == flushes + 1 && g_flushed == g_cmp + 3);
    CHECK(logged("left as Phoenix does, but the page still has not got its protection (0x20) back"));
    // Off again, and on: nothing changed while it is due.
    for (bool on : {false, true, true}) {
        g_logs.clear();
        protects = g_protects;
        flushes = g_flushes;
        CHECK(helper({on}) == false && code_is(0x01) && g_protects == protects + 1 && g_flushes == flushes);
        CHECK(logged("still has not got its protection (0x20) back, not changed"));
    }
    g_protect_fail = 0;
    g_protect_fails = 1;
    CHECK(helper({false}) == true && code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    CHECK(helper({true}) == true && code_is(0x7f) && g_prot == PAGE_EXECUTE_READ);
    CHECK(helper({false}) == true && code_is(0x01));

    // The page not writable after all (something else changed it), or not known to be: not written.
    for (bool query_fail : {false, true}) {
        g_protect_fail = g_protects + 2;
        CHECK(helper({true}) == false && code_is(0x7f));
        g_protect_fail = g_protects + 1;
        g_protect_fails = 1000;
        if (query_fail) g_query_fail = true; else g_prot = PAGE_EXECUTE_READ;
        g_logs.clear();
        CHECK(helper({false}) == false && code_is(0x7f) && logged("back, not changed"));
        g_query_fail = false;
        g_protect_fail = 0;
        g_protect_fails = 1;
        CHECK(helper({false}) == true && code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    }

    // A pending restore is retried even when the byte is already what is wanted.
    g_protect_fail = g_protects + 2;
    CHECK(helper({true}) == false && g_prot == PAGE_EXECUTE_READWRITE);
    g_protect_fail = 0;
    protects = g_protects;
    CHECK(helper({true}) == true && code_is(0x7f) && g_prot == PAGE_EXECUTE_READ && g_protects == protects + 1);

    // The flush failing: the change and the protection are done, setCamp says false and logs it.
    g_logs.clear();
    g_flush_fail = true;
    CHECK(helper({false}) == false && code_is(0x01) && g_prot == PAGE_EXECUTE_READ);
    CHECK(logged("could not be flushed"));
    g_flush_fail = false;
    CHECK(helper({true}) == true && code_is(0x7f));
    CHECK(helper({false}) == true && code_is(0x01));

    // start() again (a reload) with a restore still pending gives the old page its protection back.
    g_protect_fail = g_protects + 2;
    CHECK(helper({true}) == false && g_prot == PAGE_EXECUTE_READWRITE);
    g_protect_fail = 0;
    g_logs.clear();
    cinder_install_native_patches(true);
    CHECK(g_prot == PAGE_EXECUTE_READ && logged("has its protection back"));
    // (the check now reads 7f, so this start() leaves the plugin off: not Phoenix's bytes)
    CHECK(logged("is not Phoenix's `cmp rax, 1; jne`, off"));

    // Startup with the plugin off: the check is found, nothing written until start().
    g_enabled = false;
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(code_is(0x01) && g_protects == 0);
    CHECK(helper({true}) == true && code_is(0x7f));

    // Startup with a check that isn't Phoenix's `cmp rax, 1; jne` (an earlier write included):
    // off, and the helper does nothing either.
    g_enabled = true;
    for (int at : {9, 10}) {
        reset("phoenix-2.0.101989");
        g_code[at] = at == 9 ? 0x7f : 0x90;
        cinder_install_native_patches(true);
        CHECK(g_protects == 0 && logged("is not Phoenix's `cmp rax, 1; jne`, off"));
        CHECK(helper({true}) == false && g_protects == 0);
    }

    // Builds the check was not compared on, or no symbol: nothing read or written.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        cinder_install_native_patches(false);
        CHECK(code_is(0x01) && g_protects == 0);
        CHECK(logged("DisableCallIdle: off, the call idle check was not compared on"));
        CHECK(helper({true}) == false && code_is(0x01));
    }
    reset("phoenix-2.0.102170");   // compared as well
    cinder_install_native_patches(true);
    CHECK(code_is(0x7f));
    // Linux: the scanner checked it in the build it is, whichever.
    reset("linux-0123456789ab");
    cinder_install_native_patches(true);
    CHECK(helper({true}) == true && !code_is(0x01));
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(logged("call idle check not found") && helper({true}) == false && code_is(0x01));

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
