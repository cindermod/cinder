// DisableCallIdle's native side (plugins/disableCallIdle/native.cpp) with core/plugins.cpp, without
// Phoenix: when Cinder starts it (the startup gate), the one-byte change to the call idle check and
// its undoing through the setCamp helper, the pattern check before every write, and the page
// protection around it. Settings, symbols, VirtualProtect and FlushInstructionCache are stubbed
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
static int g_protects = 0, g_flushes = 0, g_protect_fail = 0;
static const void* g_flushed = nullptr;
static const void* g_protected = nullptr;
BOOL VirtualProtect(void* p, size_t n, DWORD prot, DWORD* old) {
    g_protects++;
    if (g_protect_fail && g_protects == g_protect_fail) return FALSE;
    if (n != 1) return FALSE;
    g_protected = p;
    *old = g_prot;
    g_prot = prot;
    return TRUE;
}
BOOL FlushInstructionCache(HANDLE, const void* p, size_t n) { g_flushes++; g_flushed = n == 1 ? p : nullptr; return TRUE; }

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
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(logged("call idle check not found") && helper({true}) == false && code_is(0x01));

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
