#pragma once
// For a test of one plugin's native.cpp with core/plugins.cpp, without Phoenix: what the two link
// against. The test sets the build, the symbols, the fields and the settings; MinHook only notes what
// is hooked, and gives as the original whatever g_originals has for the function (else itself).
// Include it in exactly one file of the test.
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <vector>
#include "core/plugins.h"
#include "core/symbols.h"
#include "json.hpp"
#include "test/hook_at_once.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_build = "linux-e2779f8468c8";
static std::map<std::string, uint8_t*> g_symbols;
static std::set<std::string> g_rewritten;   // ones another part of Cinder hooked before: their first bytes don't match the map any more
static std::map<std::string, int64_t> g_fields;
static std::string g_plugin;   // the one plugin there is
static bool g_enabled = true;
static unsigned g_gen = 1;
static nlohmann::json g_settings = nlohmann::json::object();
static std::vector<std::string> g_logs;
struct Hook { void* detour; bool enabled; };
static std::map<void*, Hook> g_hooks;
static std::map<void*, void*> g_originals;
static void* g_refuse = nullptr;   // the function whose hook can't go in

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_logs.push_back(buf);
}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_exe_base() { return (uint8_t*)1; }
uint8_t* cinder_symbol_unchecked(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
uint8_t* cinder_symbol_opt(const char* name) { return g_rewritten.count(name) ? nullptr : cinder_symbol_unchecked(name); }
int64_t cinder_field(const char* name, int64_t) { auto it = g_fields.find(name); return it == g_fields.end() ? kNoField : it->second; }
bool cinder_plugin_enabled(const char* plugin, bool) { return g_plugin == plugin && g_enabled; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char* plugin, const char* key) { return g_plugin == plugin && g_settings.contains(key) ? g_settings[key] : nlohmann::json(); }
bool cinder_setting_bool(const char* plugin, const char* key, bool def) {
    nlohmann::json v = cinder_setting(plugin, key);
    return v.is_boolean() ? v.get<bool>() : def;
}

MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (target == g_refuse) return MH_ERROR_NOT_EXECUTABLE;
    g_hooks[target] = {detour, false};
    auto it = g_originals.find(target);
    *orig = it == g_originals.end() ? target : it->second;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) { g_hooks.at(target).enabled = true; return MH_OK; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }
bool cinder_hook(const char* name, void* detour, void** orig) {
    uint8_t* fn = cinder_symbol_opt(name);
    return fn && MH_CreateHook(fn, detour, orig) == MH_OK && cinder_enable_hook(fn) == MH_OK;
}

// Starts the plugin again, as Cinder does: with these symbols.
[[maybe_unused]] static void start(std::map<std::string, void*> symbols) {
    g_symbols.clear();
    for (auto& [name, at] : symbols) g_symbols[name] = (uint8_t*)at;
    g_hooks.clear();
    g_logs.clear();
    cinder_install_native_patches(true);
}
[[maybe_unused]] static bool logged(const char* what) {
    for (const std::string& l : g_logs) if (l.find(what) != std::string::npos) return true;
    return false;
}
template <class F> static F* hooked(F* fn) { auto it = g_hooks.find((void*)fn); return it == g_hooks.end() || !it->second.enabled ? nullptr : (F*)it->second.detour; }

// A place in the code that calls: from_site<1>(f, ...) and from_site<2>(f, ...) return to two different
// addresses, each always the same one. site_ret<1, F>() is where the first one's call returns to.
static void* g_seen_ret = nullptr;
template <int kSite, class R, class... A> __attribute__((noinline)) static R from_site(R (*f)(A...), A... a) {
    R r = f(a...);
    asm volatile("" : : "i"(kSite) : "memory");   // (no tail call, and no folding of two sites into one)
    return r;
}
template <class R, class... A> __attribute__((noinline)) static R note_ret(A...) { g_seen_ret = __builtin_return_address(0); return R{}; }
template <int kSite, class R, class... A> static void* site_ret(R (*)(A...)) { from_site<kSite, R, A...>(&note_ret<R, A...>, A{}...); return g_seen_ret; }

[[maybe_unused]] static int finish() {
    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
