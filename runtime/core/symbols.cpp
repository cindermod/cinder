// The symbol map (vp-symbols.json) the patcher writes for one Discord build: lookups, the build's
// version and per-build struct fields, and hooks on verified symbols. Portable: Windows hooks
// with MinHook, macOS with platform/mac/minhook_arm64.cpp (same API).
#include "core/symbols.h"
#include <MinHook.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

void vp_log(const char* fmt, ...);

// --- tiny lookup in our own generated JSON: "name": {"rva": N, "head": "hex"}
struct Symbol { uintptr_t rva = 0; std::string head; };

static bool find_symbol(const std::string& json, const char* name, Symbol& out) {
    std::string key = std::string("\"") + name + "\"";
    size_t at = json.find(key);
    if (at == std::string::npos) return false;
    size_t r = json.find("\"rva\"", at), h = json.find("\"head\"", at);
    if (r == std::string::npos || h == std::string::npos) return false;
    out.rva = strtoull(json.c_str() + json.find(':', r) + 1, nullptr, 10);
    size_t q1 = json.find('"', json.find(':', h) + 1), q2 = json.find('"', q1 + 1);
    out.head = json.substr(q1 + 1, q2 - q1 - 1);
    return out.rva != 0 && !out.head.empty();
}

static bool head_matches(const uint8_t* p, const std::string& hex) {
    auto nib = [](char c) { return c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10; };
    for (size_t i = 0; i + 1 < hex.size(); i += 2)
        if (p[i / 2] != (uint8_t)(nib(hex[i]) << 4 | nib(hex[i + 1]))) return false;
    return true;
}

static std::string g_symbols_json;
static uint8_t* g_exe = nullptr;
uint8_t* cinder_exe_base() { return g_exe; }

#if defined(_WIN32)
#include <windows.h>
uint8_t* cinder_exe_end() {
    if (!g_exe) return nullptr;
    auto* nt = (IMAGE_NT_HEADERS*)(g_exe + ((IMAGE_DOS_HEADER*)g_exe)->e_lfanew);
    return g_exe + nt->OptionalHeader.SizeOfImage;
}
static uint8_t* builtin_symbol(const char*) { return nullptr; }
#elif defined(__linux__)
uint8_t* cinder_exe_hi();   // platform/linux/win32.cpp: end of Phoenix's mapped image
uint8_t* cinder_exe_end() { return g_exe ? cinder_exe_hi() : nullptr; }
// Linux Phoenix allocates with glibc's malloc/aligned_alloc (no custom global allocator), so
// __rust_dealloc(ptr, size, align) is free(ptr): Cinder provides it on every build, no finder.
static void cinder_rust_dealloc(void* p, size_t, size_t) { free(p); }
static uint8_t* builtin_symbol(const char* name) {
    if (strcmp(name, "rust_dealloc") == 0) return (uint8_t*)&cinder_rust_dealloc;
    return nullptr;
}
#else
static uint8_t* builtin_symbol(const char*) { return nullptr; }
#endif

std::string cinder_symbol_head(const char* name) {
    Symbol s;
    return find_symbol(g_symbols_json, name, s) ? s.head : std::string();
}

uint8_t* cinder_symbol(const char* name) {
    if (uint8_t* b = builtin_symbol(name)) return b;
    Symbol s;
    if (!g_exe || !find_symbol(g_symbols_json, name, s)) { vp_log("symbol %s: not in symbol map", name); return nullptr; }
    if (!head_matches(g_exe + s.rva, s.head)) { vp_log("symbol %s: bytes at +%#llx do not match this build", name, (unsigned long long)s.rva); return nullptr; }
    return g_exe + s.rva;
}

// Like cinder_symbol, but silent when the name is not in the map (optional symbols).
uint8_t* cinder_symbol_opt(const char* name) {
    if (uint8_t* b = builtin_symbol(name)) return b;
    Symbol s;
    if (!g_exe || !find_symbol(g_symbols_json, name, s)) return nullptr;
    return cinder_symbol(name);
}

uint8_t* cinder_symbol_unchecked(const char* name) {
    Symbol s;
    if (!g_exe || !find_symbol(g_symbols_json, name, s)) return nullptr;
    return g_exe + s.rva;
}

static std::string g_build;

const char* cinder_build() {
    if (g_build.empty() && !g_symbols_json.empty()) {
        size_t k = g_symbols_json.find("\"version\"");
        size_t q1 = k == std::string::npos ? k : g_symbols_json.find('"', g_symbols_json.find(':', k) + 1);
        size_t q2 = q1 == std::string::npos ? q1 : g_symbols_json.find('"', q1 + 1);
        if (q2 != std::string::npos) g_build = g_symbols_json.substr(q1 + 1, q2 - q1 - 1);
    }
    return g_build.c_str();
}

bool cinder_is_baseline() { return strcmp(cinder_build(), kCinderBaseline) == 0; }

bool cinder_offsets_checked(const char* what) {
    if (cinder_is_baseline()) return true;
    vp_log("%s off: its struct offsets are checked on %s, not on %s", what, kCinderBaseline,
           *cinder_build() ? cinder_build() : "this build");
    return false;
}

int64_t cinder_field(const char* name, int64_t baseline) {
    size_t at = g_symbols_json.find("\"fields\"");
    if (at != std::string::npos) {
        std::string key = std::string("\"") + name + "\":";
        size_t k = g_symbols_json.find(key, at);
        if (k != std::string::npos) {
            const char* p = g_symbols_json.c_str() + k + key.size();
            while (*p == ' ') p++;
            char* end = nullptr;
            long long v = strtoll(p, &end, 10);
            if (end != p) return v;
        }
    }
    if (cinder_is_baseline()) return baseline;
    vp_log("field %s: not found for %s", name, *cinder_build() ? cinder_build() : "this build");
    return kNoField;
}

bool cinder_hook(const char* name, void* detour, void** orig) {
    uint8_t* target = cinder_symbol(name);
    if (!target) return false;
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook %s @ +%#llx: %s", name, (unsigned long long)(target - g_exe), MH_StatusToString(st));
    return st == MH_OK;
}

void cinder_symbols_load(std::string json, uint8_t* image_base) {
    g_symbols_json = std::move(json);
    g_exe = image_base;
    g_build.clear();
}
