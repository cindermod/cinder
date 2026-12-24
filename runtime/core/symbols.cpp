// The symbol map (vp-symbols.json) the patcher writes for one Discord build: lookups, the build's
// version and per-build struct fields, and hooks on verified symbols. Portable: Windows hooks
// with MinHook, macOS with platform/mac/minhook_arm64.cpp (same API).
#include "core/symbols.h"
#include "core/hook_batch.h"
#include <MinHook.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <string_view>
#include "json.hpp"
#include "core/features.h"
#include "core/health.h"

#include "core/log.h"

// The map, parsed once by cinder_symbols_load: {"version": "...", "symbols": {name: {"rva": N,
// "head": "hex"}}, "fields": {name: N}} (patcher/update.py, patcher/linux.py, mac_symbols.build_map).
// Symbols and fields are separate namespaces: a field never answers a symbol lookup. Linux adds "not_found": the
// functions its scan looked for and this Discord doesn't have, so that a function in neither is one that nobody looks for,
// and "release", Discord's version number ("version" is made from the program's hash there).
struct Symbol { uintptr_t rva = 0; std::string head; };
// Function-local, not globals: on macOS the map is loaded from main_mac.cpp's constructor, which
// dyld runs before this file's dynamic initialisers (link order). Global std::maps would then be
// constructed after the load and come up empty: every symbol "not in symbol map", every hook off.
struct Tables {
    std::map<std::string, Symbol, std::less<>> syms;
    std::map<std::string, int64_t, std::less<>> fields;
    std::string build, release;
    std::set<std::string, std::less<>> not_found;
    bool knows_not_found = false;
    std::set<std::string, std::less<>> blocked;   // cinder_symbol_block: kept when a map is loaded
};
static Tables& tables() { static Tables t; return t; }

static bool blocked(const char* name) {
    return tables().blocked.find(std::string_view(name)) != tables().blocked.end();
}
void cinder_symbol_block(const std::string& name) { tables().blocked.insert(name); }

// For core/features.h: this function isn't there. Without the map's "not_found" every one counts as looked for.
static uint8_t* gone(const char* name) {
    const Tables& t = tables();
    cinder_features::missed(name, !t.knows_not_found || blocked(name) || t.not_found.count(std::string_view(name)) ||
                                      t.syms.count(std::string_view(name)));
    return nullptr;
}

static bool find_symbol(const char* name, Symbol& out) {
    if (blocked(name)) return false;
    auto it = tables().syms.find(std::string_view(name));
    if (it == tables().syms.end()) return false;
    out = it->second;
    return true;
}

static void parse_map(const std::string& text) {
    tables().syms.clear(); tables().fields.clear(); tables().build.clear(); tables().release.clear();
    tables().not_found.clear(); tables().knows_not_found = false;
    nlohmann::json j = nlohmann::json::parse(text, nullptr, false);
    if (!j.is_object()) { vp_log("symbol map: not valid JSON, no symbols"); return; }
    if (auto v = j.find("version"); v != j.end() && v->is_string()) tables().build = v->get<std::string>();
    if (auto v = j.find("release"); v != j.end() && v->is_string()) tables().release = v->get<std::string>();
    if (auto s = j.find("symbols"); s != j.end() && s->is_object())
        for (auto& [name, e] : s->items()) {
            if (!e.is_object()) continue;
            auto r = e.find("rva"), h = e.find("head");
            if (r == e.end() || h == e.end() || !r->is_number_unsigned() || !h->is_string()) continue;
            Symbol sym{r->get<uintptr_t>(), h->get<std::string>()};
            if (sym.rva && !sym.head.empty() && sym.head.size() % 2 == 0) tables().syms.emplace(name, std::move(sym));
        }
    if (auto f = j.find("fields"); f != j.end() && f->is_object())
        for (auto& [name, v] : f->items())
            if (v.is_number_integer()) tables().fields.emplace(name, v.get<int64_t>());
    if (auto n = j.find("not_found"); n != j.end() && n->is_array()) {
        tables().knows_not_found = true;
        for (const auto& name : *n) if (name.is_string()) tables().not_found.insert(name.get<std::string>());
    }
}

static bool head_matches(const uint8_t* p, const std::string& hex) {
    auto nib = [](char c) { return c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10; };
    for (size_t i = 0; i + 1 < hex.size(); i += 2)
        if (p[i / 2] != (uint8_t)(nib(hex[i]) << 4 | nib(hex[i + 1]))) return false;
    return true;
}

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
bool cinder_exe_readable(const void* p, size_t n);   // platform/linux/win32.cpp: inside one PT_LOAD segment
uint8_t* cinder_exe_end() { return g_exe ? cinder_exe_hi() : nullptr; }
// Linux Phoenix allocates with glibc's malloc/aligned_alloc (no custom global allocator), so
// __rust_alloc and __rust_dealloc(ptr, size, align) = free(ptr) are Cinder's own on every build, no
// finder.
static void* cinder_rust_alloc(size_t size, size_t align) {
    return align <= 16 ? malloc(size) : aligned_alloc(align, (size + align - 1) & ~(align - 1));
}
static void cinder_rust_dealloc(void* p, size_t, size_t) { free(p); }
static uint8_t* builtin_symbol(const char* name) {
    if (strcmp(name, "rust_alloc") == 0) return (uint8_t*)&cinder_rust_alloc;
    if (strcmp(name, "rust_dealloc") == 0) return (uint8_t*)&cinder_rust_dealloc;
    return nullptr;
}
#elif defined(__APPLE__)
#include <mach-o/loader.h>
// The end of Phoenix's image: its highest segment's end, as gateway_mac.cpp's exe_range() reads it. nullptr if
// the header isn't a 64-bit Mach-O.
uint8_t* cinder_exe_end() {
    const auto* h = (const mach_header_64*)g_exe;
    if (!h || h->magic != MH_MAGIC_64) return nullptr;
    const uint8_t* lc = (const uint8_t*)(h + 1);
    uint64_t text_vm = 0, lo = UINT64_MAX, hi = 0;
    for (uint32_t i = 0; i < h->ncmds; i++, lc += ((const load_command*)lc)->cmdsize) {
        const auto* c = (const load_command*)lc;
        if (c->cmd != LC_SEGMENT_64) continue;
        const auto* s = (const segment_command_64*)c;
        if (strcmp(s->segname, "__PAGEZERO") == 0) continue;
        if (strcmp(s->segname, "__TEXT") == 0) text_vm = s->vmaddr;
        if (s->vmaddr < lo) lo = s->vmaddr;
        if (s->vmaddr + s->vmsize > hi) hi = s->vmaddr + s->vmsize;
    }
    return hi > lo ? g_exe + (hi - text_vm) : nullptr;
}
static uint8_t* builtin_symbol(const char*) { return nullptr; }
#else
static uint8_t* builtin_symbol(const char*) { return nullptr; }
#endif

// Whether the symbol's head lies inside Phoenix's image. A map from another build (a stale cache, a
// hand-copied file) can name an rva past its end, and the head check must not read unmapped memory:
// on Linux it runs from the constructor, before main and before any fault guard is installed. On
// Linux the image is several mappings with unmapped gaps between them, so the head must lie inside
// one of its segments. Unknown end (macOS): not checked.
static bool in_image(const Symbol& s) {
#if defined(__linux__)
    size_t n = s.head.size() / 2;
    if (s.rva > UINTPTR_MAX - (uintptr_t)g_exe - n) return false;
    return cinder_exe_readable(g_exe + s.rva, n);
#elif defined(_WIN32)
    const uint8_t* end = cinder_exe_end();
    if (!end) return true;
    uintptr_t size = (uintptr_t)(end - g_exe);
    return s.rva < size && s.head.size() / 2 <= size - s.rva;
#else
    (void)s;
    return true;
#endif
}

std::string cinder_symbol_head(const char* name) {
    Symbol s;
    return find_symbol(name, s) ? s.head : std::string();
}

uint8_t* cinder_symbol(const char* name) {
    if (uint8_t* b = builtin_symbol(name)) return b;
    Symbol s;
    if (blocked(name)) {
        vp_log("symbol %s: turned off for this version of Discord", name);
        cinder_health("symbol", name, false, "turned off for this version of Discord until Cinder is updated");
        return gone(name);
    }
    if (!g_exe || !find_symbol(name, s)) {
        vp_log("symbol %s: not in symbol map", name);
        cinder_health("symbol", name, false, "not in the symbol map");
        return gone(name);
    }
    if (!in_image(s)) {
        vp_log("symbol %s: +%#llx is outside Phoenix's image (a symbol map from another build?)", name, (unsigned long long)s.rva);
        cinder_health("symbol", name, false, "its address is outside this build's image");
        return gone(name);
    }
    if (!head_matches(g_exe + s.rva, s.head)) {
        vp_log("symbol %s: bytes at +%#llx do not match this build", name, (unsigned long long)s.rva);
        cinder_health("symbol", name, false, "its first bytes do not match this build");
        return gone(name);
    }
    return g_exe + s.rva;
}

// Like cinder_symbol, but silent when the name is not in the map (optional symbols).
uint8_t* cinder_symbol_opt(const char* name) {
    if (uint8_t* b = builtin_symbol(name)) return b;
    Symbol s;
    if (!g_exe || !find_symbol(name, s)) return gone(name);
    return cinder_symbol(name);
}

uint8_t* cinder_symbol_unchecked(const char* name) {
    Symbol s;
    if (!g_exe || !find_symbol(name, s) || !in_image(s)) return gone(name);
    return g_exe + s.rva;
}

const char* cinder_build() { return tables().build.c_str(); }
const char* cinder_release() { return tables().release.c_str(); }

bool cinder_is_baseline() { return strcmp(cinder_build(), kCinderBaseline) == 0; }

bool cinder_offsets_checked(const char* what) {
    if (cinder_is_baseline()) return true;
    vp_log("%s off: its struct offsets are checked on %s, not on %s", what, kCinderBaseline,
           *cinder_build() ? cinder_build() : "this build");
    cinder_health("offsets", what, false, std::string("struct offsets checked on ") + kCinderBaseline + " only");
    return false;
}

int64_t cinder_field(const char* name, int64_t baseline) {
    if (auto it = tables().fields.find(std::string_view(name)); it != tables().fields.end()) return it->second;
    if (cinder_is_baseline()) return baseline;
    vp_log("field %s: not found for %s", name, *cinder_build() ? cinder_build() : "this build");
    cinder_health("field", name, false, "not found for this build");
    return kNoField;
}

int64_t cinder_field_opt(const char* name, int64_t absent) {
    if (auto it = tables().fields.find(std::string_view(name)); it != tables().fields.end()) return it->second;
    return absent;
}

// core/hook_batch.h with MinHook.
namespace {
struct MinHookLib {
    static constexpr int ok = MH_OK, enabled = MH_ERROR_ENABLED, not_created = MH_ERROR_NOT_CREATED;
    int create(void* t, void* d, void** o) { return MH_CreateHook(t, d, o); }
    int enable(void* t) { return MH_EnableHook(t); }
    int disable(void* t) { return MH_DisableHook(t); }
    int queue_enable(void* t) { return MH_QueueEnableHook(t); }
    int queue_disable(void* t) { return MH_QueueDisableHook(t); }
    int apply_queued() { return MH_ApplyQueued(); }
};
MinHookLib g_mh;
hook_batch::Batch<MinHookLib>& batch() { static hook_batch::Batch<MinHookLib> b(g_mh); return b; }

// What the symbol map calls the function at target; several names when the linker made one function of
// some that are the same. "" when it isn't in the map.
std::string name_in_map(void* target) {
    std::string names;
    if (g_exe)
        for (const auto& [name, s] : tables().syms)
            if (g_exe + s.rva == target) names += (names.empty() ? "" : "/") + name;
    return names;
}

std::string hook_label(const hook_batch::Outcome& o) {
    char rva[32];
    snprintf(rva, sizeof rva, "+%#llx", (unsigned long long)((uint8_t*)o.target - g_exe));
    return o.name.empty() ? std::string(rva) : o.name + " @ " + rva;
}
}  // namespace

void cinder_hooks_begin(const char* name) { batch().begin(name); }

MH_STATUS cinder_enable_hook(void* target, const char* name) {
    // (outside a batch at once: the caller logs how it went)
    const MH_STATUS st = !batch().open() ? (MH_STATUS)batch().enable(target)
                                         : (MH_STATUS)batch().enable(target, (name && *name ? std::string(name) : name_in_map(target)).c_str());
    if (st == MH_OK) cinder_features::hooked(target);
    return st;
}
void cinder_hooks_unit_begin() { batch().begin_unit(); }
void cinder_hooks_unit_end() { batch().end_unit(); }
void cinder_hooks_unit_fail() { batch().fail_unit(); }
void cinder_hooks_when_out(void* target, void (*fn)()) { batch().when_out(target, fn); }

int cinder_hooks_apply() {
    hook_batch::Result r = batch().apply();
    cinder_features_not_in(r.not_in);
    std::string alone, failed, partners;
    for (const hook_batch::Outcome& o : r.not_at_once) {
        std::string& to = o.alone ? alone : o.partner ? partners : failed;
        to += (to.empty() ? "" : ", ") + hook_label(o) + (o.alone || o.partner ? "" : std::string(": ") + MH_StatusToString((MH_STATUS)o.status));
        if (o.alone) continue;
        // (no name given, and none in the map: the address stands for it)
        const std::string what = o.name.empty() ? hook_label(o) : o.name;
        cinder_health("hook", what.c_str(), false,
                      o.partner ? "off again: another hook it works with didn't go in" : MH_StatusToString((MH_STATUS)o.status));
    }
    const MH_STATUS applied = (MH_STATUS)r.apply_status;
    vp_log("hooks: batch %s: %d of %d in at once in %.1f ms (MH_ApplyQueued: %s)%s%s%s%s%s%s%s", r.batch.c_str(),
           r.in - r.alone, r.queued, r.ms, MH_StatusToString(applied),
           alone.empty() ? "" : "; on their own after it: ", alone.c_str(), failed.empty() ? "" : "; NOT in: ", failed.c_str(),
           partners.empty() ? "" : "; off again with them: ", partners.c_str(),
           r.removed ? "; some were taken out again by their callers before" : "");
    return r.in;
}

bool cinder_hook(const char* name, void* detour, void** orig) {
    uint8_t* target = cinder_symbol(name);
    if (!target) {
        batch().fail_unit();   // (in a unit: its partners don't go in alone)
        cinder_health("hook", name, false, "its function was not found");
        return false;
    }
    const bool queued = batch().open();
    MH_STATUS st = (MH_STATUS)batch().hook(name, target, detour, orig);
    // queued: written by cinder_hooks_apply(), which logs (and marks in health) any that didn't go in
    vp_log("hook %s @ +%#llx: %s%s", name, (unsigned long long)(target - g_exe), MH_StatusToString(st),
           queued && st == MH_OK ? " (queued)" : "");
    if (st != MH_OK) batch().fail_unit();
    else cinder_features::hooked(target);
    cinder_health("hook", name, st == MH_OK, st == MH_OK ? std::string() : MH_StatusToString(st));
    return st == MH_OK;
}

void cinder_symbols_load(std::string json, uint8_t* image_base) {
    parse_map(json);
    g_exe = image_base;
}
