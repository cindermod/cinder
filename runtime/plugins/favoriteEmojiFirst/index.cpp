// FavoriteEmojiFirst: your favourite emoji first in the ":" emoji autocomplete, as Vencord's.
//
// Phoenix (2.0.101321): the autocomplete asks emoji_query (0xe4b590e, expressions/autocomplete.rs)
// for its rows; it returns a Vec of 0x130-byte results in the order the popup shows them
// (checked live by swapping two). Each result: +0x00 kind (0 unicode, 1 custom), +0x08 custom
// emoji id, +0x10 name String {cap, ptr, len}, +0x28 unicode surrogates String. After the
// original returns, the favourites move to the front, each group keeping its order (Vencord
// sorts the same way). The favourite list comes from JS (EmojiStore, read from the frecency
// settings proto through Phoenix's own REST client).
#include <windows.h>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_favorite_emojis(std::string& out);

namespace {

using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);
fn_t g_orig = nullptr;

constexpr size_t kStride = 0x130;
constexpr uintptr_t kRva = 0xe4b590e;
const uint8_t kHead[32] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0xc8,
                           0x00,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x48,0xc7,0x45,0x40,0xfe};

// The query runs on more than one thread (chat composer, client autocomplete ops): one lock.
std::mutex g_mu;
std::string g_raw;
std::unordered_set<std::string> g_favs;

struct Result { u64 kind, id; const char* name; size_t name_len; const char* sur; size_t sur_len; };

// SEH-guarded read of one result (POD only: no C++ unwinding in a __try function).
bool read_result(const uint8_t* e, Result* r) {
    __try {
        r->kind = *(const u64*)e;
        r->id = *(const u64*)(e + 0x08);
        r->name = *(const char* const*)(e + 0x18);
        r->name_len = *(const size_t*)(e + 0x20);
        r->sur = *(const char* const*)(e + 0x30);
        r->sur_len = *(const size_t*)(e + 0x38);
        if (r->kind > 1 || r->name_len > 256 || r->sur_len > 64) return false;
        if (r->name_len) (void)*(volatile const char*)r->name;
        if (r->kind == 0 && r->sur_len) (void)*(volatile const char*)r->sur;
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void refresh_favorites() {
    std::string raw;
    if (!cinder_js_favorite_emojis(raw) || raw == g_raw) return;
    g_raw = raw;
    g_favs.clear();
    size_t at = 0;
    while (at <= raw.size()) {
        size_t nl = raw.find('\n', at);
        if (nl == std::string::npos) nl = raw.size();
        if (nl > at) g_favs.insert(raw.substr(at, nl - at));
        at = nl + 1;
    }
    vp_log("FavoriteEmojiFirst: %zu favourite emoji", g_favs.size());
}

bool is_favorite(const Result& r) {
    if (r.kind == 1) return g_favs.count(std::to_string(r.id)) > 0;
    return g_favs.count(std::string(r.name, r.name_len)) > 0 ||
           (r.sur_len && g_favs.count(std::string(r.sur, r.sur_len)) > 0);
}

struct RVec { size_t cap; uint8_t* ptr; size_t len; };

void sort_favorites_first(RVec* v) {
    if (!v || !v->ptr || v->len < 2 || v->len > 4096) return;
    std::vector<size_t> first, rest;
    for (size_t i = 0; i < v->len; i++) {
        Result r;
        if (!read_result(v->ptr + i * kStride, &r)) return;   // not the layout we know: leave it
        (is_favorite(r) ? first : rest).push_back(i);
    }
    if (first.empty() || rest.empty()) return;
    bool moved = false;
    for (size_t i = 0; i < first.size(); i++) if (first[i] != i) { moved = true; break; }
    if (!moved) return;
    // Rust values move by plain copy, so reordering the bytes is a valid move.
    std::vector<uint8_t> tmp(v->len * kStride);
    size_t n = 0;
    for (size_t i : first) memcpy(&tmp[n++ * kStride], v->ptr + i * kStride, kStride);
    for (size_t i : rest) memcpy(&tmp[n++ * kStride], v->ptr + i * kStride, kStride);
    memcpy(v->ptr, tmp.data(), tmp.size());
}

u64 __fastcall hook(ARGS12) {
    u64 r = g_orig(PASS12);
    if (cinder_plugin_enabled("FavoriteEmojiFirst", false)) {
        std::lock_guard<std::mutex> lk(g_mu);
        refresh_favorites();
        if (!g_favs.empty()) sort_favorites_first((RVec*)a1);
    }
    return r;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* p = cinder_symbol_opt("emoji_query");
    if (!p && memcmp(exe + kRva, kHead, sizeof kHead) == 0) p = exe + kRva;
    if (!p) { vp_log("FavoriteEmojiFirst: emoji autocomplete not found on this build"); return; }
    MH_STATUS st = MH_CreateHook(p, (void*)&hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(p);
    vp_log("FavoriteEmojiFirst: hook %s", MH_StatusToString(st));
}

}  // namespace

const PluginDef& plugin_favoriteEmojiFirst() {
    static const PluginDef def = {
        .name = "FavoriteEmojiFirst",
        .description = "Puts your favorite emoji first in the emoji autocomplete.",
        .authors = {"Aria", "Ven"},
        .options = {},
        .enabledByDefault = false,
        .start = start,
    };
    return def;
}
