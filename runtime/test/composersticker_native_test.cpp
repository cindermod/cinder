// The picked sticker's hook (ui/composer_sticker.cpp) without Phoenix: the builds it is made on, that
// it only turns the sticker picker's "send" into "the message box" when a plugin asks, and that
// every argument reaches Phoenix's check unchanged. Symbols, MinHook and JS are stubbed below.
//   sh test/composersticker_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <map>
#include <string>
#include <vector>
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

bool composer_sticker_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_build;
static bool g_symbol = true, g_js = true;
static int g_js_calls = 0;
static uint64_t g_js_channel = 0;
static std::vector<std::string> g_logs;
static uint8_t g_fn[16];

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_symbol_opt(const char* name) { return g_symbol && std::string(name) == "composer_sticker_draft" ? g_fn : nullptr; }
bool cinder_js_sticker_to_draft(uint64_t channel) { g_js_calls++; g_js_channel = channel; return g_js; }

// Phoenix's check: records its arguments, answers g_answer.
static uint64_t g_seen[7], g_answer = 0;
static int g_orig_calls = 0;
static uint64_t __fastcall check_orig(uint64_t a, uint64_t b, uint64_t c, uint64_t d, uint64_t e, uint64_t f, uint64_t g) {
    g_orig_calls++;
    uint64_t in[7] = {a, b, c, d, e, f, g};
    for (int i = 0; i < 7; i++) g_seen[i] = in[i];
    return g_answer;
}

static std::map<void*, std::pair<void*, bool>> g_hooks;
static bool g_create_fails = false, g_enable_fails = false;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (g_create_fails) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    *orig = (void*)&check_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) {
    if (g_enable_fails) return MH_ERROR_MEMORY_PROTECT;
    g_hooks.at(target).second = true;
    return MH_OK;
}
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

using check_t = uint64_t(__fastcall*)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
constexpr uint64_t kChannel = 0xfedcba9876543210ull, kCore = 0x1111111111111111ull, kText = 0xa5a5a5a5a5a5a5a5ull, kLen = 0x8000000000000001ull;

// Calls the hook as Phoenix does; the arguments have to reach its check as they were.
static uint64_t ask(uint64_t source, uint64_t answer, bool js) {
    check_t hook = (check_t)g_hooks.at(g_fn).first;
    g_answer = answer;
    g_js = js;
    g_js_calls = g_orig_calls = 0;
    uint64_t r = hook(kCore, kChannel, source, kText, kLen, 6, 7);   // (two more than Phoenix has now)
    CHECK(g_orig_calls == 1);
    CHECK(g_seen[0] == kCore && g_seen[1] == kChannel && g_seen[2] == source && g_seen[3] == kText && g_seen[4] == kLen);
    CHECK(g_seen[5] == 6 && g_seen[6] == 7);
    return r;
}

int main() {
#ifdef CINDER_TEST_CHECKED_BUILDS   // Windows: only the builds compared; Linux: where the scanner has the symbol
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", ""}) {
        g_build = other;
        CHECK(!composer_sticker_install());
        CHECK(g_hooks.empty());
    }
    g_build = "phoenix-2.0.101989";
#else
    g_build = "linux-000000000000";
#endif
    g_symbol = false;
    CHECK(!composer_sticker_install() && g_hooks.empty());
    g_symbol = true;
    g_create_fails = true;
    CHECK(!composer_sticker_install() && g_hooks.empty());
    g_create_fails = false;
    g_enable_fails = true;
    CHECK(!composer_sticker_install() && g_hooks.empty());   // (made, then taken away again)
    g_enable_fails = false;
    g_build = "phoenix-2.0.102170";   // compared as well
    CHECK(composer_sticker_install());
    CHECK(g_hooks.size() == 1 && g_hooks.at(g_fn).second);
    g_hooks.clear();
    g_build = "phoenix-2.0.101989";
    CHECK(composer_sticker_install());
    CHECK(g_hooks.size() == 1 && g_hooks.at(g_fn).second);

    // The picker, Phoenix would send: the plugin decides.
    CHECK((uint8_t)ask(0, 0, true) == 1);
    CHECK(g_js_calls == 1 && g_js_channel == kChannel);
    CHECK((uint8_t)ask(0, 0, false) == 0);
    CHECK(g_js_calls == 1);
    // Phoenix already puts it in the box: nobody is asked.
    CHECK((uint8_t)ask(0, 1, true) == 1);
    CHECK(g_js_calls == 0);
    // Autocomplete, suggestions and anything new: Phoenix's answer.
    for (uint64_t source : {1, 2, 3, 255})
        for (uint64_t answer : {0, 1}) {
            CHECK((uint8_t)ask(source, answer, true) == answer);
            CHECK(g_js_calls == 0);
        }
    // Only the low bytes are the source and the answer.
    CHECK((uint8_t)ask(0xffffffffffffff00ull, 0xabcdef00ull, true) == 1);
    CHECK((uint8_t)ask(0xffffffffffffff01ull, 0xabcdef00ull, true) == 0);
    CHECK(ask(0, 0xabcdef01ull, true) == 0xabcdef01ull);
    CHECK(g_js_calls == 0);

    printf("composersticker_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
