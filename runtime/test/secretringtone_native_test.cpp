// SecretRingToneEnabler's native side (plugins/secretRingTone/native.cpp) with core/plugins.cpp,
// without Phoenix: when Cinder starts it (the startup gate), the two one-byte changes to the ring's
// roll and their undoing through the setRing helper, the check of all its bytes before every write,
// and the page protection around it. Settings, symbols, VirtualProtect, VirtualQuery and
// FlushInstructionCache are stubbed below; "Phoenix's code" is a buffer holding 989's bytes, then
// 102180's (all of it runs with each). What the
// changed code picks is checked in patcher/tests/test_ringtone_secret_roll.py.
//   sh test/secretringtone_native_test.sh   (from runtime/; Linux)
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
static nlohmann::json g_snow = nullptr;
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
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "SecretRingToneEnabler") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return 1; }
nlohmann::json cinder_setting(const char* plugin, const char* key) {
    return strcmp(plugin, "SecretRingToneEnabler") == 0 && strcmp(key, "onlySnow") == 0 ? g_snow : nlohmann::json(nullptr);
}

// 2.0.101989 around the roll: cmp rdx, rcx; jae; movabs rcx, 1 << 32; and rax, rcx; mov rcx, rax.
// 2.0.102180: a near jae. Canary 2.0.102318: a nearer short one. size: from the jae to the end of the and.
struct Shape { uint8_t code[25]; int size, roll, pick; };
static const Shape k989 = {{0x48, 0x39, 0xca, 0x73, 0x4c, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8, 0x48, 0x89, 0xc1}, 15, 1, 13};
static const Shape k180 = {{0x48, 0x39, 0xca, 0x0f, 0x83, 0xa3, 0, 0, 0, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8, 0x48, 0x89, 0xc1}, 19, 2, 17};
static const Shape k318 = {{0x48, 0x39, 0xca, 0x73, 0x4a, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8, 0x48, 0x89, 0xc1}, 15, 1, 13};
static const Shape* g_shape = &k989;
static uint8_t g_code[25];
static uint8_t* const g_jae = g_code + 3;

// The page's protection as VirtualProtect leaves it. g_protect_fail: the number of the first call
// that fails, g_protect_fails how many fail from it.
static DWORD g_prot = PAGE_EXECUTE_READ;
static int g_protects = 0, g_flushes = 0, g_protect_fail = 0, g_protect_fails = 1;
static bool g_flush_fail = false, g_query_fail = false;
static bool spans(const void* p, size_t n) { return p == g_jae + g_shape->roll && n == (size_t)(g_shape->pick - g_shape->roll + 1); }   // the distance's first byte to the and's opcode
BOOL VirtualProtect(void* p, size_t n, DWORD prot, DWORD* old) {
    g_protects++;
    if (g_protect_fail && g_protects >= g_protect_fail && g_protects < g_protect_fail + g_protect_fails) return FALSE;
    if (!spans(p, n)) return FALSE;
    *old = g_prot;
    g_prot = prot;
    return TRUE;
}
size_t VirtualQuery(const void*, MEMORY_BASIC_INFORMATION* out, size_t n) {
    if (g_query_fail) return 0;
    out->Protect = g_prot;
    return n;
}
BOOL FlushInstructionCache(HANDLE, const void* p, size_t n) {
    if (spans(p, n)) g_flushes++;
    return g_flush_fail ? FALSE : TRUE;
}

static void reset(const char* build, bool sym = true) {
    memcpy(g_code, g_shape->code, sizeof g_code);
    g_build = build;
    g_symbols.clear();
    if (sym) g_symbols["ringtone_secret_roll"] = g_jae;
    g_logs.clear();
    g_prot = PAGE_EXECUTE_READ;
    g_protects = g_flushes = g_protect_fail = 0;
    g_protect_fails = 1;
    g_flush_fail = g_query_fail = false;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool code_is(uint8_t roll, uint8_t pick) {
    uint8_t want[sizeof g_code];
    memcpy(want, g_shape->code, sizeof want);
    want[3 + g_shape->roll] = roll;
    want[3 + g_shape->pick] = pick;
    return memcmp(g_code, want, sizeof want) == 0;
}
static bool phoenix() { return code_is(g_shape->code[3 + g_shape->roll], 0x21); }
static bool secret() { return code_is(0x00, 0x21); }
static bool snow() { return code_is(0x00, 0x89); }
static nlohmann::json ring(nlohmann::json args) {
    const NativeHelper* h = cinder_native_helper("SecretRingToneEnabler", "setRing");
    return h ? h->fn(args) : nlohmann::json("no helper");
}
static nlohmann::json ring(bool on, bool only_snow) { return ring(nlohmann::json::array({on, only_snow})); }

static void all() {
    // Startup on 2.0.101989 (off the baseline build only portable native patches install).
    const struct { nlohmann::json snow; bool only; } saved[] = {{nullptr, false}, {false, false}, {"true", false}, {true, true}};
    for (auto& s : saved) {
        g_snow = s.snow;
        reset("phoenix-2.0.101989");
        cinder_install_native_patches(true);
        CHECK(s.only ? snow() : secret());
        CHECK(g_protects == 2 && g_flushes == 1 && g_prot == PAGE_EXECUTE_READ);
        CHECK(logged(s.only ? "always Snow Halation" : "always a secret one"));
    }

    // Every change from every other, back to Phoenix's bytes; a repeat writes nothing.
    CHECK(ring(true, false) == true && secret());
    CHECK(ring(false, false) == true && phoenix() && logged("Phoenix's own"));
    CHECK(ring(true, true) == true && snow());
    CHECK(ring(false, true) == true && phoenix());   // off: onlySnow means nothing
    CHECK(ring(true, false) == true && secret());
    CHECK(ring(true, true) == true && snow());
    int protects = g_protects, flushes = g_flushes;
    CHECK(ring(true, true) == true && snow() && g_protects == protects && g_flushes == flushes);
    CHECK(ring(false, false) == true && phoenix() && g_prot == PAGE_EXECUTE_READ);

    // Anything but two booleans: nothing done.
    using J = nlohmann::json;
    for (J bad : {J::array(), J::array({true}), J::array({1, false}), J::array({true, "x"}), J::array({true, true, true}), J(nullptr)}) {
        protects = g_protects;
        CHECK(ring(bad) == false && phoenix() && g_protects == protects);
    }

    // Any of its bytes changed by something else: refused and logged before any write.
    for (int i = 0; i < g_shape->size; i++) {
        memcpy(g_code, g_shape->code, sizeof g_code);
        g_jae[i] ^= 0x10;
        uint8_t was[sizeof g_code];
        memcpy(was, g_code, sizeof was);
        g_logs.clear();
        protects = g_protects;
        CHECK(ring(true, true) == false && memcmp(was, g_code, sizeof was) == 0 && g_protects == protects);
        CHECK(logged("not as Phoenix has it any more"));
    }
    memcpy(g_code, g_shape->code, sizeof g_code);

    // Not made writable: nothing written.
    g_protect_fail = g_protects + 1;
    flushes = g_flushes;
    CHECK(ring(true, true) == false && phoenix() && g_flushes == flushes && logged("could not be made writable"));

    // The protection not given back: changed, but false and logged. The next change gives the page
    // its own protection back first.
    g_protect_fail = g_protects + 2;
    CHECK(ring(true, true) == false && snow() && g_prot == PAGE_EXECUTE_READWRITE);
    CHECK(logged("could not get its protection (0x20) back, will retry"));
    protects = g_protects;
    CHECK(ring(true, false) == true && secret() && g_prot == PAGE_EXECUTE_READ && g_protects == protects + 3);
    CHECK(logged("has its protection back"));

    // While that keeps failing: off still puts both of Phoenix's bytes back, nothing else changes.
    g_protect_fail = g_protects + 2;
    CHECK(ring(true, true) == false && snow());
    g_protect_fail = g_protects + 1;
    g_protect_fails = 1000;
    protects = g_protects;
    CHECK(ring(true, false) == false && snow() && g_protects == protects + 1);
    flushes = g_flushes;
    CHECK(ring(false, false) == false && phoenix() && g_flushes == flushes + 1 && g_protects == protects + 2);
    CHECK(logged("is Phoenix's own, but the page still has not got its protection (0x20) back"));
    CHECK(ring(true, true) == false && phoenix());
    g_protect_fail = 0;
    g_protect_fails = 1;
    CHECK(ring(false, false) == true && phoenix() && g_prot == PAGE_EXECUTE_READ);

    // ... unless the page is not writable after all, or not known to be.
    for (bool query_fail : {false, true}) {
        g_protect_fail = g_protects + 2;
        CHECK(ring(true, true) == false && snow());
        g_protect_fail = g_protects + 1;
        g_protect_fails = 1000;
        if (query_fail) g_query_fail = true; else g_prot = PAGE_EXECUTE_READ;
        CHECK(ring(false, false) == false && snow());
        g_query_fail = false;
        g_protect_fail = 0;
        g_protect_fails = 1;
        CHECK(ring(false, false) == true && phoenix() && g_prot == PAGE_EXECUTE_READ);
    }

    // The flush failing: changed and protected again, but false and logged.
    g_flush_fail = true;
    CHECK(ring(true, false) == false && secret() && g_prot == PAGE_EXECUTE_READ && logged("could not be flushed"));
    g_flush_fail = false;

    // start() again with a restore still due gives the page its protection back; our bytes in
    // there are not Phoenix's, so it stays off.
    g_protect_fail = g_protects + 2;
    CHECK(ring(true, true) == false && g_prot == PAGE_EXECUTE_READWRITE);
    g_protect_fail = 0;
    cinder_install_native_patches(true);
    CHECK(g_prot == PAGE_EXECUTE_READ && logged("is not Phoenix's, off") && ring(false, false) == false);

    // Startup with the plugin off: nothing written until start().
    g_enabled = false;
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(phoenix() && g_protects == 0);
    CHECK(ring(true, false) == true && secret());
    g_enabled = true;

    // Builds it was not compared on, or no symbol: nothing read or written.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102057", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        cinder_install_native_patches(false);
        CHECK(phoenix() && g_protects == 0 && logged("off, the ring's roll was not compared on"));
        CHECK(ring(true, true) == false && phoenix());
    }
    for (const char* b : {"phoenix-2.0.102170", "phoenix-2.0.102335", "phoenix-2.0.102344", "linux-7d70c30ec215"}) {   // compared as well
        reset(b);
        cinder_install_native_patches(true);
        CHECK(secret() || snow());
    }
    reset("phoenix-2.0.101989", false);
    cinder_install_native_patches(true);
    CHECK(logged("was not found on this build") && ring(true, true) == false && phoenix());
}

int main() {
    all();
    for (const Shape* s : {&k180, &k318}) {
        g_shape = s;
        all();
    }
    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
