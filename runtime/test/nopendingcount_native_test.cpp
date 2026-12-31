// NoPendingCount's native side (plugins/noPendingCount/native.cpp) with core/plugins.cpp, without
// Phoenix: when Cinder starts it (the startup gate), the hooks it makes and undoes, and what the
// hooked counts answer. Settings, symbols and MinHook are stubbed below; Phoenix's three count
// functions are fakes whose answers the test sets.
//   sh test/nopendingcount_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "core/plugins.h"
#include "json.hpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
static std::string g_build;
static std::map<std::string, uint8_t*> g_symbols;
static bool g_enabled = true;
static unsigned g_gen = 1;
static nlohmann::json g_settings = nlohmann::json::object();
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
bool cinder_plugin_enabled(const char* plugin, bool) { return strcmp(plugin, "NoPendingCount") == 0 && g_enabled; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char* plugin, const char* key) {
    if (strcmp(plugin, "NoPendingCount") != 0 || !g_settings.contains(key)) return nullptr;
    return g_settings[key];
}

// Phoenix's counts, for one store: friend requests F, message requests R (the getter's rax; its
// high half set to show only the low half counts, as the total adds eax), the total F + R
// saturated to u32 (in eax: the fake puts junk in rax's high half, as a u32 return leaves it
// undefined). Each call records the store it was asked about.
static uint64_t g_friends = 0, g_requests = 0, g_store_seen = 0;
static int g_row_calls = 0, g_total_calls = 0, g_req_calls = 0;
static uint64_t sat(uint64_t v) { return v > 0xffffffffull ? 0xffffffffull : v; }
static uint64_t __fastcall row_orig(uint64_t s, uint64_t, uint64_t, uint64_t) { g_row_calls++; g_store_seen = s; return sat(g_friends); }
static uint64_t __fastcall total_orig(uint64_t s, uint64_t, uint64_t, uint64_t) { g_total_calls++; g_store_seen = s; return sat(sat(g_friends) + (uint32_t)g_requests) | 0x5a5a00000000ull; }
extern "C" uint64_t __fastcall requests_fn(uint64_t s, uint64_t, uint64_t, uint64_t) { g_req_calls++; g_store_seen = s; return g_requests | 0xabcd00000000ull; }

// MinHook: records hooks, fails the call numbered g_fail_at (1-based, all calls counted).
struct Hook { void* detour; bool enabled; };
static std::map<void*, Hook> g_hooks;
static int g_calls = 0, g_fail_at = 0;
static bool fails() { return ++g_calls == g_fail_at; }
static uint8_t g_row_fn[16], g_total_fn[16];
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (fails()) return MH_ERROR_MEMORY_ALLOC;
    if (target != g_row_fn && target != g_total_fn && target != (void*)&requests_fn) return MH_ERROR_NOT_EXECUTABLE;
    g_hooks[target] = {detour, false};
    *orig = target == g_row_fn ? (void*)&row_orig : target == g_total_fn ? (void*)&total_orig : (void*)&requests_fn;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) {
    if (fails()) return MH_ERROR_MEMORY_PROTECT;
    g_hooks.at(target).enabled = true;
    return MH_OK;
}
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

// (the stub is machine code for Windows: core/prehook.cpp)
static void* g_badge_cb = nullptr;
static void* g_badge_ret = nullptr;
static uint8_t g_stub[16];
void* make_return_stub(void* cb, void* ret, void**) { g_badge_cb = cb; g_badge_ret = ret; return g_stub; }

// ---- helpers
using count = uint64_t(__fastcall*)(uint64_t, uint64_t, uint64_t, uint64_t);
static void reset(const char* build, bool row = true, bool total = true, bool req = true, int fail_at = 0) {
    g_build = build;
    g_symbols.clear();
    if (row) g_symbols["pending_friends_row"] = g_row_fn;
    if (total) g_symbols["pending_home_total"] = g_total_fn;
    if (req) g_symbols["message_requests_count"] = (uint8_t*)(void*)&requests_fn;
    g_hooks.clear();
    g_logs.clear();
    g_calls = 0;
    g_fail_at = fail_at;
}
static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
static bool both_enabled() {
    return g_hooks.size() == 2 && g_hooks.count(g_row_fn) && g_hooks.count(g_total_fn) &&
           g_hooks[g_row_fn].enabled && g_hooks[g_total_fn].enabled;
}
static void settings(nlohmann::json s) { g_settings = std::move(s); g_gen++; }

int main() {
    // Startup: off the baseline build, vpcore.cpp runs cinder_install_native_patches(true), so on
    // 2.0.101989 only portable native patches install. This one must, and hook both counts.
    reset("phoenix-2.0.101989");
    cinder_install_native_patches(true);
    CHECK(both_enabled());
    CHECK(logged("NoPendingCount: hooks MH_OK"));
    if (!both_enabled()) {
        fprintf(stderr, "not hooked on 2.0.101989 at startup: the rest needs the hooks\n");
        return 1;
    }
    count row = (count)g_hooks[g_row_fn].detour, total = (count)g_hooks[g_total_fn].detour;

    // Builds the counts were not compared on: no hooks, whichever way Cinder starts it.
    for (const char* other : {"phoenix-2.0.101321", "phoenix-2.0.102033", "linux-000000000000", ""}) {
        reset(other);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        reset(other);
        cinder_install_native_patches(false);
        CHECK(g_hooks.empty());
        CHECK(logged("NoPendingCount: off, the badge counts were not compared on"));
    }
    for (const char* same : {"phoenix-2.0.102170", "linux-e2779f8468c8", "linux-3c7b1c35f689", "linux-7d70c30ec215"}) {   // compared as well
        reset(same);
        cinder_install_native_patches(true);
        CHECK(both_enabled());
    }

    // 2.0.101989 without one of the three symbols, or with two of them the same: nothing hooked.
    for (int which = 0; which < 6; which++) {
        reset("phoenix-2.0.101989", which != 0, which != 1, which != 2);
        if (which == 3) g_symbols["pending_home_total"] = g_row_fn;
        if (which == 4) g_symbols["message_requests_count"] = g_row_fn;
        if (which == 5) g_symbols["message_requests_count"] = g_total_fn;
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("badge counts not found"));
    }

    // The badge's part: hooks the message request count too, for that one return address.
    static uint8_t ret[1];
    reset("phoenix-2.0.102170");
    g_symbols["message_requests_badge_ret"] = ret;
    cinder_install_native_patches(true);
    CHECK(g_hooks.size() == 3 && g_badge_ret == ret && g_hooks[(void*)&requests_fn].detour == g_stub);
    if (g_badge_cb) {
        count badge = (count)g_badge_cb;
        g_requests = 5;
        g_enabled = true;
        settings(nlohmann::json::object());
        CHECK(badge(7, 0, 0, 0) == 0);
        settings({{"hideMessageRequestsCount", false}});
        CHECK((uint32_t)badge(7, 0, 0, 0) == 5 && g_store_seen == 7);
        settings(nlohmann::json::object());
        g_enabled = false;
        CHECK((uint32_t)badge(7, 0, 0, 0) == 5);
        g_enabled = true;
    }
    reset("phoenix-2.0.102170", true, true, true, 5);   // its hook failing leaves the two others
    g_symbols["message_requests_badge_ret"] = ret;
    cinder_install_native_patches(true);
    CHECK(both_enabled());

    // Any MinHook call failing: both or none (the total's hook calls the Friends row's original).
    for (int at = 1; at <= 4; at++) {
        reset("phoenix-2.0.101989", true, true, true, at);
        cinder_install_native_patches(true);
        CHECK(g_hooks.empty());
        CHECK(logged("NoPendingCount: hooks failed"));
    }

    // The counts (detours from the first install). 3 friend requests, 5 message requests.
    g_friends = 3, g_requests = 5;
    g_enabled = true;
    settings(nlohmann::json::object());
    CHECK(row(0x51, 0, 0, 0) == 0);                       // unset: Vencord's defaults, both hidden
    CHECK(total(0x52, 0, 0, 0) == 0);
    settings({{"hideFriendRequestsCount", false}, {"hideMessageRequestsCount", true}});
    CHECK(row(0x53, 0, 0, 0) == 3 && g_store_seen == 0x53);   // shown: Phoenix's count, for that store
    CHECK(total(0x54, 0, 0, 0) == 3 && g_store_seen == 0x54);  // only the friend requests left
    settings({{"hideFriendRequestsCount", true}, {"hideMessageRequestsCount", false}});
    CHECK(row(0x55, 0, 0, 0) == 0);
    g_req_calls = 0;
    CHECK(total(0x56, 0, 0, 0) == 5 && g_req_calls == 0);  // only the message requests left; not asked when shown
    settings({{"hideFriendRequestsCount", false}, {"hideMessageRequestsCount", false}});
    g_row_calls = g_req_calls = 0;
    CHECK(row(0x57, 0, 0, 0) == 3 && total(0x57, 0, 0, 0) == 8);   // nothing hidden: Phoenix's
    CHECK(g_row_calls == 1 && g_req_calls == 0);
    settings({{"hideFriendRequestsCount", "no"}, {"hideMessageRequestsCount", 0}});
    CHECK(row(0x58, 0, 0, 0) == 0 && total(0x58, 0, 0, 0) == 0);   // not a boolean: the default, hidden

    // Read again only when the settings change.
    settings(nlohmann::json::object());
    CHECK(row(0x59, 0, 0, 0) == 0);
    g_settings = {{"hideFriendRequestsCount", false}};
    CHECK(row(0x59, 0, 0, 0) == 0);
    g_gen++;
    CHECK(row(0x59, 0, 0, 0) == 3);

    // The total never goes below 0, and a saturated one comes out clamped too.
    settings(nlohmann::json::object());
    g_friends = 0xfffffff0ull, g_requests = 0x40;
    CHECK(total(0x5a, 0, 0, 0) == 0);
    g_friends = 0x1ffffffffull;       // more than u32: the row answers 0xffffffff, as Phoenix
    settings({{"hideMessageRequestsCount", false}});
    CHECK(total(0x5b, 0, 0, 0) == 0);  // saturated total less the saturated friends
    g_friends = 2, g_requests = 7;
    CHECK(total(0x5c, 0, 0, 0) == 7);

    // Off: Phoenix's answers, for that store, nothing else asked.
    g_enabled = false;
    g_friends = 3, g_requests = 5;
    g_row_calls = g_req_calls = g_total_calls = 0;
    CHECK(row(0x60, 0, 0, 0) == 3 && g_store_seen == 0x60);
    CHECK(total(0x61, 0, 0, 0) == 8 && g_store_seen == 0x61);
    CHECK(g_row_calls == 1 && g_total_calls == 1 && g_req_calls == 0);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
