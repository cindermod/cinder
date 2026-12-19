// NoServerEmojis: server (custom) emoji left out of the ":" emoji autocomplete, as Vencord's skips
// emoji of type 1 in the autocomplete search unless the setting lets them through.
//
// Phoenix: emoji_query (FavoriteEmojiFirst's hook) has one search call fill its result Vec
// (emoji_search: 0xe4b8b58 on 2.0.101321, 0xef8f2e0 on 2.0.101652, 0xfbc5341 on 2.0.101989).
// Rows are 0x130 bytes: +0x00 kind (0 unicode, 1 custom), +0x08 custom emoji id, +0x10 name
// String, +0x28 surrogates String, more owned Strings after (plugins/favoriteEmojiFirst).
//
// The search cuts its matches to a row limit (its 10th argument, the autocomplete's 10) before it
// builds the rows, so filtering what it returns would leave fewer than the limit. The hook calls
// it with limit 0 (no cut: the patcher checks the argument is only that truncate's count), moves
// the rows to hide to the end (a Rust move is a byte copy), shrinks the Vec to the first `limit`
// kept rows and drops the rest with Phoenix's own drop_in_place::<[Row]> (emoji_rows_drop, what
// emoji_query's callers truncate its Vec with; filter.h). 2.0.101321's callers never truncate, so
// that drop is not found there and the plugin stays off on that build.
//
// "currentServer" keeps the custom emoji of the server the search runs for: its 3rd argument, the
// id emoji_query looks up per-server emoji with, when it is one of the user's servers, else the
// selected server (index.ts sends every server's emoji ids and the selected one: setGuilds).
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <new>
#include <string>
#include <unordered_set>
#include <vector>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "json.hpp"
#include "plugins/noServerEmojis/filter.h"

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

constexpr size_t kMaxRows = size_t(1) << 14;   // more than every emoji; past it, only the limit

using nse::Shown;

// The search runs on more than one thread (chat composer, client autocomplete ops): one lock for
// the servers' emoji and the cached setting.
std::mutex g_mu;
nse::Guilds g_guilds;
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
        if (n == 0 || n > cap || !p) return false;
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

// Shrinks the Vec to its first `limit` rows (0: all), as Phoenix's truncate would.
void truncate(RVec* v, size_t len, uint8_t* ptr, size_t limit) {
    if (!limit || len <= limit) return;
    v->len = limit;
    g_drop(ptr + limit * kStride, len - limit);
}

void filter(RVec* v, Shown shown, u64 search_guild, size_t limit) {
    size_t len = 0;
    uint8_t* ptr = nullptr;
    if (!v || !read_vec(v, &len, &ptr)) return;
    if (len > kMaxRows) return truncate(v, len, ptr, limit);
    std::vector<u64> kinds, ids;
    std::vector<char> hide;
    std::vector<uint8_t> tmp;
    try {
        kinds.resize(len), ids.resize(len), hide.resize(len), tmp.resize(len * kStride);
    } catch (const std::bad_alloc&) {
        return truncate(v, len, ptr, limit);   // no memory to filter in: at least the limit
    }
    // Not the rows this expects: not filtered, only cut to the limit with Phoenix's own drop, as
    // the search would have.
    if (!read_rows(ptr, len, kinds.data(), ids.data())) return truncate(v, len, ptr, limit);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        const auto* guild = nse::current(g_guilds, search_guild);
        for (size_t i = 0; i < len; i++) hide[i] = nse::hidden(kinds[i], ids[i], shown, guild);
    }
    nse::compact(ptr, len, kStride, hide, limit, tmp.data(), [&](uint8_t* first, size_t count) {
        v->len = len - count;
        g_drop(first, count);   // Phoenix frees the removed rows' Strings
    });
}

// a3: the server the search runs for. a10: the row limit (see the top).
u64 __fastcall search_hook(ARGS12) {
    if (!cinder_plugin_enabled("NoServerEmojis", false)) return g_orig(PASS12);
    Shown shown;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        shown = shown_locked();
    }
    if (shown == Shown::All) return g_orig(PASS12);
    u64 r = g_orig(a1, a2, a3, a4, a5, a6, a7, a8, a9, 0, a11, a12);
    filter((RVec*)a1, shown, a3, (size_t)a10);
    return r;
}

u64 parse_id(const nlohmann::json& id) {
    return id.is_string() ? std::strtoull(id.get<std::string>().c_str(), nullptr, 10) : 0;
}

// setGuilds({ selected, guilds?: { "<guild id>": ["<emoji id>", ...] } }): the selected server
// and every server's custom emoji, for "currentServer". Without guilds only the selected server
// changes (a channel switch).
nlohmann::json set_guilds(const nlohmann::json& args) {
    const nlohmann::json& a = args.is_array() && !args.empty() ? args[0] : nlohmann::json();
    if (!a.is_object()) return nullptr;
    u64 selected = parse_id(a.value("selected", nlohmann::json()));
    auto it = a.find("guilds");
    bool has_guilds = it != a.end() && it->is_object();
    std::unordered_map<u64, std::unordered_set<u64>> emojis;
    if (has_guilds)
        for (auto& [gid, list] : it->items()) {
            auto& set = emojis[std::strtoull(gid.c_str(), nullptr, 10)];
            if (list.is_array())
                for (auto& id : list) if (u64 n = parse_id(id)) set.insert(n);
        }
    std::lock_guard<std::mutex> lk(g_mu);
    g_guilds.selected = selected;
    if (has_guilds) g_guilds.emojis = std::move(emojis);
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
// Portable: the search's out Vec and row limit, the rows' kind / id (shape-checked as
// FavoriteEmojiFirst reads them) and Phoenix's own row drop, all from the map. Compared on
// 2.0.101652 and 2.0.101989.
static NativePatch reg{"NoServerEmojis", start, true};
// Cinder's own state (the ids JS sends), so it runs on every build.
static NativeHelper h{"NoServerEmojis", "setGuilds", set_guilds, true};
