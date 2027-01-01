// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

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
// On 2.0.102335 the search (emoji_search_scoped, 0x13f67aad) takes what to search for in place of the channel's id:
// (0, channel id) from emoji_query, or (1, server id) from a caller that is not the autocomplete and is left alone. So the
// channel is its 4th argument and the limit its 11th.
//
// Linux (2.0.101989 to 2.0.102204) has the same search with the same arguments, and the same drop
// (scanner/src/finders/emoji.rs checks both).
//
// "currentServer" keeps the custom emoji of the server of the channel the search runs in: its 3rd
// argument is that channel's id (Phoenix looks it up in its channel map and works out the
// channel's emoji / reaction permissions from it). index.ts sends each server's emoji and
// channels (setGuilds); a channel not among them (a DM) falls back to the selected server.
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <optional>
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
#include "core/hook_batch.h"

namespace {

using u64 = uint64_t;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using fn_t = u64(__fastcall*)(ARGS12);
using drop_t = void(__fastcall*)(uint8_t* first, size_t count);
fn_t g_orig = nullptr;
#define ARGS13 ARGS12, u64 a13
#define PASS13 PASS12, a13
using scoped_t = u64(__fastcall*)(ARGS13);
scoped_t g_scoped_orig = nullptr;
drop_t g_drop = nullptr;

constexpr size_t kStride = 0x130;

// The most rows filtered (scratch of kMaxRows * 0x130 bytes, ~5 MB): unicode emoji are ~3,700, but
// a short query can match more with many servers' emoji. Past it the rows are not filtered, only
// cut to the limit.
constexpr size_t kMaxRows = size_t(1) << 14;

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

void filter(RVec* v, Shown shown, u64 channel, size_t limit) {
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
        const auto* guild = nse::current(g_guilds, channel);
        for (size_t i = 0; i < len; i++) hide[i] = nse::hidden(kinds[i], ids[i], shown, guild);
    }
    nse::compact(ptr, len, kStride, hide, limit, tmp.data(), [&](uint8_t* first, size_t count) {
        v->len = len - count;
        g_drop(first, count);   // Phoenix frees the removed rows' Strings
    });
}

// a3: the channel the search runs in. a10: the row limit (see the top).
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

// a3: 0 for a channel, whose id is a4 (1: a server). a11: the row limit.
u64 __fastcall scoped_hook(ARGS13) {
    if ((a3 & 1) || !cinder_plugin_enabled("NoServerEmojis", false)) return g_scoped_orig(PASS13);
    Shown shown;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        shown = shown_locked();
    }
    if (shown == Shown::All) return g_scoped_orig(PASS13);
    u64 r = g_scoped_orig(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, 0, a12, a13);
    filter((RVec*)a1, shown, a4, (size_t)a11);
    return r;
}

u64 parse_id(const nlohmann::json& id) {
    return id.is_string() ? std::strtoull(id.get<std::string>().c_str(), nullptr, 10) : 0;
}

nse::Guild parse_guild(const nlohmann::json& g) {
    nse::Guild out;
    if (auto e = g.find("emojis"); e != g.end() && e->is_array())
        for (auto& id : *e) if (u64 n = parse_id(id)) out.emojis.insert(n);
    if (auto c = g.find("channels"); c != g.end() && c->is_array())
        for (auto& id : *c) if (u64 n = parse_id(id)) out.channels.push_back(n);
    return out;
}

// setGuilds({ selected?, guilds?: { "<guild id>": { emojis: [ids], channels: [ids] } | null },
// replace? }): for "currentServer". `selected` (when given) is the selected server; each server
// in `guilds` is put in, or taken out for null; `replace` drops the servers not named first.
nlohmann::json set_guilds(const nlohmann::json& args) {
    const nlohmann::json& a = args.is_array() && !args.empty() ? args[0] : nlohmann::json();
    if (!a.is_object()) return nullptr;
    std::vector<std::pair<u64, std::optional<nse::Guild>>> changes;
    auto it = a.find("guilds");
    if (it != a.end() && it->is_object())
        for (auto& [gid, g] : it->items()) {
            u64 id = std::strtoull(gid.c_str(), nullptr, 10);
            if (!id) continue;
            if (g.is_object()) changes.emplace_back(id, parse_guild(g));
            else changes.emplace_back(id, std::nullopt);
        }
    std::lock_guard<std::mutex> lk(g_mu);
    if (a.contains("selected")) g_guilds.selected = parse_id(a["selected"]);
    if (a.value("replace", false)) g_guilds.guilds.clear(), g_guilds.channel_guild.clear();
    for (auto& [id, g] : changes) g_guilds.set(id, g ? &*g : nullptr);
    return nullptr;
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* search = cinder_symbol_opt("emoji_search");
    const bool scoped = !search;
    if (scoped) search = cinder_symbol_opt("emoji_search_scoped");
    uint8_t* drop = cinder_symbol_opt("emoji_rows_drop");
    if (!search || !drop) {
        vp_log("NoServerEmojis: emoji autocomplete %s not found on this build, off", search ? "row drop" : "search");
        return;
    }
    g_drop = (drop_t)drop;
    MH_STATUS st = scoped ? MH_CreateHook(search, (void*)&scoped_hook, (void**)&g_scoped_orig)
                          : MH_CreateHook(search, (void*)&search_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(search);
    vp_log("NoServerEmojis: hook @ +%#llx (rows dropped by +%#llx): %s", (unsigned long long)(search - exe),
           (unsigned long long)(drop - exe), MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition, settings) is index.ts; this is its native side.
// Portable: the search's out Vec and row limit, the rows' kind / id (shape-checked as
// FavoriteEmojiFirst reads them) and Phoenix's own row drop, all from the map. Compared on
// 2.0.101652 and 2.0.101989, and the scoped search on 2.0.102335 (Windows x64, in the files).
static NativePatch reg{"NoServerEmojis", start, true};
// Cinder's own state (the ids JS sends), so it runs on every build.
static NativeHelper h{"NoServerEmojis", "setGuilds", set_guilds, true};
