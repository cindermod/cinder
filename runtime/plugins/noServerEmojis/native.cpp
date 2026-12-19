// NoServerEmojis: server (custom) emoji left out of the ":" emoji autocomplete, as Vencord's skips
// emoji of type 1 in the autocomplete search unless the setting lets them through.
//
// Phoenix: emoji_query (FavoriteEmojiFirst's hook) has one search call fill its result Vec
// (emoji_search: 0xe4b8b58 on 2.0.101321, 0xef8f2e0 on 2.0.101652, 0xfbc5341 on 2.0.101989).
// Rows are 0x130 bytes: +0x00 kind (0 unicode, 1 custom), +0x08 custom emoji id, +0x10 name
// String, +0x28 surrogates String, more owned Strings after (plugins/favoriteEmojiFirst). After
// the search returns, the rows to hide move to the end (a Rust move is a byte copy) and are
// dropped with Phoenix's own drop_in_place::<[Row]> (emoji_rows_drop, what emoji_query's callers
// truncate the Vec with), then the Vec's len shrinks. 2.0.101321's callers never truncate, so
// that drop is not found there and the plugin stays off on that build.
//
// "currentServer" keeps the custom emoji of the selected server: index.ts sends their ids
// (setGuildEmojis) when the selected channel or the server's emoji change.
#include <windows.h>
#include "core/seh.h"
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
#include "json.hpp"

#include "core/log.h"

namespace {

using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);
using drop_t = void(__fastcall*)(uint8_t* first, size_t count);
fn_t g_orig = nullptr;
drop_t g_drop = nullptr;

constexpr size_t kStride = 0x130;

enum class Shown { OnlyUnicode, CurrentServer, All };

// The search runs on more than one thread (chat composer, client autocomplete ops): one lock for
// the selected server's emoji and the cached setting.
std::mutex g_mu;
std::unordered_set<u64> g_guild_emojis;
unsigned g_gen = ~0u;
Shown g_shown = Shown::OnlyUnicode;

Shown shown_locked() {
    unsigned gen = cinder_settings_generation();
    if (gen != g_gen) {
        g_gen = gen;
        nlohmann::json v = cinder_setting("NoServerEmojis", "shownEmojis");
        std::string s = v.is_string() ? v.get<std::string>() : "onlyUnicode";
        g_shown = s == "all" ? Shown::All : s == "currentServer" ? Shown::CurrentServer : Shown::OnlyUnicode;
    }
    return g_shown;
}

struct RVec { size_t cap; uint8_t* ptr; size_t len; };

// SEH-guarded reads (POD only in a SEH_TRY function). False when anything does not look like the
// rows FavoriteEmojiFirst reads: then nothing is changed.
bool read_vec(const RVec* v, size_t* len, uint8_t** ptr) {
    SEH_TRY {
        size_t n = v->len, cap = v->cap;
        uint8_t* p = v->ptr;
        if (n == 0 || n > cap || !p || n > (size_t(1) << 20)) return false;
        *len = n, *ptr = p;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool read_rows(const uint8_t* ptr, size_t len, u64* kinds, u64* ids) {
    SEH_TRY {
        for (size_t i = 0; i < len; i++) {
            const uint8_t* e = ptr + i * kStride;
            u64 kind = *(const u64*)e;
            size_t name_len = *(const size_t*)(e + 0x20);
            if (kind > 1 || name_len > 256) return false;
            kinds[i] = kind, ids[i] = *(const u64*)(e + 0x08);
        }
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void filter(RVec* v) {
    size_t len = 0;
    uint8_t* ptr = nullptr;
    if (!v || !read_vec(v, &len, &ptr)) return;
    std::vector<u64> kinds(len), ids(len);
    if (!read_rows(ptr, len, kinds.data(), ids.data())) return;
    std::vector<size_t> keep, hide;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        Shown shown = shown_locked();
        if (shown == Shown::All) return;
        for (size_t i = 0; i < len; i++) {
            bool custom = kinds[i] == 1;
            bool hidden = custom && (shown == Shown::OnlyUnicode || !g_guild_emojis.count(ids[i]));
            (hidden ? hide : keep).push_back(i);
        }
    }
    if (hide.empty()) return;
    // Kept rows first in their order, then the hidden ones; a Rust move is a plain byte copy.
    std::vector<uint8_t> tmp(len * kStride);
    size_t n = 0;
    for (size_t i : keep) memcpy(&tmp[n++ * kStride], ptr + i * kStride, kStride);
    for (size_t i : hide) memcpy(&tmp[n++ * kStride], ptr + i * kStride, kStride);
    memcpy(ptr, tmp.data(), tmp.size());
    v->len = keep.size();
    g_drop(ptr + keep.size() * kStride, hide.size());   // Phoenix frees the hidden rows' Strings
}

u64 __fastcall search_hook(ARGS12) {
    u64 r = g_orig(PASS12);
    if (cinder_plugin_enabled("NoServerEmojis", false)) filter((RVec*)a1);
    return r;
}

// setGuildEmojis(ids): the custom emoji ids of the selected server (strings), for "currentServer".
nlohmann::json set_guild_emojis(const nlohmann::json& args) {
    std::unordered_set<u64> ids;
    if (args.is_array() && !args.empty() && args[0].is_array())
        for (auto& id : args[0])
            if (id.is_string()) ids.insert(std::strtoull(id.get<std::string>().c_str(), nullptr, 10));
    std::lock_guard<std::mutex> lk(g_mu);
    g_guild_emojis = std::move(ids);
    return nullptr;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* search = cinder_symbol_opt("emoji_search");
    uint8_t* drop = cinder_symbol_opt("emoji_rows_drop");
    if (!search || !drop) {
        vp_log("NoServerEmojis: emoji autocomplete %s not found on this build, off", search ? "row drop" : "search");
        return;
    }
    g_drop = (drop_t)drop;
    MH_STATUS st = MH_CreateHook(search, (void*)&search_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(search);
    vp_log("NoServerEmojis: hook @ +%#llx (rows dropped by +%#llx): %s", (unsigned long long)(search - exe),
           (unsigned long long)(drop - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Portable: the search's out Vec, the rows' kind / id (shape-checked as FavoriteEmojiFirst reads
// them) and Phoenix's own row drop, all from the map. Compared on 2.0.101652 and 2.0.101989.
static NativePatch reg{"NoServerEmojis", start, true};
// Cinder's own state (the ids JS sends), so it runs on every build.
static NativeHelper h{"NoServerEmojis", "setGuildEmojis", set_guild_emojis, true};
