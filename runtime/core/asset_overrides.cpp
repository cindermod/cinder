// Asset overrides (core/asset_overrides.h). Phoenix embeds its assets in bundles: a sorted name
// table and zstd-compressed files. Every load of one goes through the bundle lookup
// get(out, bundle, path, path_len) -> out (patcher: sym_asset_embedded_get), which fills out with
// the file: an owned Vec<u8> {cap, ptr, len} (decompressed), or borrowed bytes (out[0] =
// 0xffffffffffffffff, then ptr, len), or stores kNotFound (0xff..fe) in out[0] when the bundle
// has no such path. The detour answers an overridden path with
//   - a replacement path: the lookup of that path in the same bundle (the asset as it is when the
//     bundle does not have it), or
//   - data: an owned Vec of its own, allocated with Phoenix's allocator (rust_alloc), which
//     Phoenix frees as its own.
// The detour runs on every asset load, from any thread, and takes no lock: one relaxed flag while
// there are no overrides; else the table it reads is replaced whole and retired, as
// core/loading_quotes.cpp does. Native overrides are in the table when their plugin was on at
// install (cinder_plugin_enabled takes the settings lock, so it is not asked per load).
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/asset_overrides.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "json.hpp"

namespace {

constexpr uint64_t kNotFound = 0xfffffffffffffffeull;
constexpr size_t kMaxEntries = 256, kMaxPath = 512, kMaxData = size_t(8) << 20;

struct Entry {
    std::string path;          // the asset asked for
    std::string replacement;   // another embedded asset, or
    std::string data;          // the file's contents (when replacement is empty)
};
struct Table {
    std::vector<Entry> entries;   // sorted by path; a path appears once (a JS override wins)
};

struct Static { const char* plugin; const char* path; const char* replacement; };
std::vector<Static>& statics() {   // the AssetOverride registrations (made before main)
    static std::vector<Static> v;
    return v;
}

using get_fn = uint64_t*(__fastcall*)(uint64_t* out, void* bundle, const char* path, size_t len);
using alloc_fn = void* (*)(size_t size, size_t align);
get_fn g_orig = nullptr;
alloc_fn g_alloc = nullptr;
std::atomic<bool> g_on{false};
std::atomic<bool> g_any{false};             // the table has entries
// The table the detour reads. A replaced one is retired, not freed at once: g_readers counts
// detours between loading it and finishing with it (both seq_cst), so once a setter swapped the
// table and then sees g_readers at 0 no detour holds a retired one. The wait is bounded (0.2 s);
// past kMaxRetired retired tables a new set is refused rather than piling them up.
std::atomic<const Table*> g_table{nullptr};
std::atomic<int> g_readers{0};
std::mutex g_set_mu;                        // setters: g_retired, g_js
std::vector<const Table*> g_retired;
constexpr size_t kMaxRetired = 16;
std::vector<Entry> g_js;                    // the JS overrides, as last set
std::vector<Entry> g_native;                // the native ones whose plugin was on at install
std::vector<Entry> g_theme;                 // those of the themes that are on

// The file behind the Home button's icon, as Discord was given it (asset_overrides.h). One that changes while Discord runs (a
// plugin's override) is another one; Discord keeps the first it loaded, so all stay. Never freed.
constexpr std::string_view kHomeIcon = "icons/Clyde.svg";
std::atomic<const std::string*> g_home[4];

void keep_home_icon(const uint64_t* out) {
    const char* p = (const char*)out[1];
    const size_t n = out[2];
    if (out[0] == kNotFound || !p || !n || n > kMaxData || asset_is_home_icon(p, n)) return;
    const std::string* mine = new std::string(p, n);
    for (auto& place : g_home) {
        const std::string* none = nullptr;
        if (place.compare_exchange_strong(none, mine)) return;
    }
    delete mine;
}

const Entry* find(const Table* t, std::string_view path) {
    auto it = std::lower_bound(t->entries.begin(), t->entries.end(), path,
                               [](const Entry& e, std::string_view p) { return std::string_view(e.path) < p; });
    return it != t->entries.end() && it->path == path ? &*it : nullptr;
}

// Discord keeps the login picture that it gets first. So the log says when it asks, and for which one it is in time.
std::atomic<int> g_login_times{0};
void login_asked(const char* path, size_t len) {
    static constexpr std::string_view login = "auth/welcome-background.svg";
    if (len != login.size() || !path || std::string_view(path, len) != login || g_login_times.load(std::memory_order_relaxed) >= 3) return;
    g_login_times.fetch_add(1, std::memory_order_relaxed);
    if (asset_overridden(path, len)) vp_log("asset overrides: Discord asks for the login picture and gets another one");
    else vp_log("asset overrides: Discord asks for the login picture and gets its own");
}

uint64_t* look_up(uint64_t* out, void* bundle, const char* path, size_t len) {
    login_asked(path, len);
    if (!g_any.load(std::memory_order_relaxed) || !path || !len || len > kMaxPath) return g_orig(out, bundle, path, len);
    // Only the table lookup and the copy out of it hold the reader guard, not Phoenix's own lookup
    // (decompressing an asset), so a JS change waits for a copy at most.
    std::string replacement;
    {
        struct Reader {
            Reader() { g_readers.fetch_add(1); }
            ~Reader() { g_readers.fetch_sub(1); }
        } reading;
        const Table* t = g_table.load();
        const Entry* e = t ? find(t, std::string_view(path, len)) : nullptr;
        if (!e) {
            // (falls through to Phoenix's lookup below, guard released)
        } else if (!e->replacement.empty()) {
            replacement = e->replacement;
        } else if (uint8_t* p = g_alloc ? (uint8_t*)g_alloc(e->data.size(), 1) : nullptr) {
            // Data: an owned Vec<u8> {cap, ptr, len} Phoenix's allocator made, as the lookup returns.
            memcpy(p, e->data.data(), e->data.size());
            out[0] = e->data.size(), out[1] = (uint64_t)p, out[2] = e->data.size();
            return out;
        }
    }
    if (!replacement.empty()) {
        g_orig(out, bundle, replacement.data(), replacement.size());
        if (out[0] != kNotFound) return out;   // owned or borrowed: as Phoenix returned it
    }
    return g_orig(out, bundle, path, len);   // not overridden, or not in this bundle: the asset as it is
}

uint64_t* __fastcall hook_get(uint64_t* out, void* bundle, const char* path, size_t len) {
    uint64_t* r = look_up(out, bundle, path, len);
    if (path && len == kHomeIcon.size() && !memcmp(path, kHomeIcon.data(), len)) keep_home_icon(out);
    return r;
}

// Frees the retired tables once no detour can hold one (see g_table). Caller holds g_set_mu.
void reclaim() {
    if (g_retired.empty()) return;
    ULONGLONG deadline = GetTickCount64() + 200;   // Sleep(1) can last a timer tick: bounded by time
    for (int spin = 0; g_readers.load() != 0; spin++) {
        if (GetTickCount64() >= deadline) return;
        Sleep(spin < 20 ? 0 : 1);
    }
    for (const Table* r : g_retired) delete r;
    g_retired.clear();
}

bool path_ok(const std::string& p) {
    return !p.empty() && p.size() <= kMaxPath && p.find('\0') == std::string::npos;
}

// The JS overrides, the native ones and the themes' (for a path that two name, the one first in this order wins).
const Table* make_table() {
    auto* t = new Table();
    for (const Entry& e : g_js) t->entries.push_back(e);
    for (const auto* more : {&g_native, &g_theme})
        for (const Entry& n : *more) {
            bool taken = std::any_of(t->entries.begin(), t->entries.end(), [&](const Entry& e) { return e.path == n.path; });
            if (!taken) t->entries.push_back(n);
        }
    std::sort(t->entries.begin(), t->entries.end(), [](const Entry& a, const Entry& b) { return a.path < b.path; });
    return t;
}

// Puts a new table in. Caller holds g_set_mu.
bool publish() {
    reclaim();
    if (g_retired.size() >= kMaxRetired) {
        vp_log("asset overrides: %zu old tables still possibly in use, change not applied", g_retired.size());
        return false;
    }
    const Table* t = make_table();
    g_any.store(!t->entries.empty());
    const Table* old = g_table.exchange(t);
    if (old) g_retired.push_back(old);
    reclaim();
    return true;
}

}  // namespace

AssetOverride::AssetOverride(const char* plugin, const char* path, const char* replacement) {
    statics().push_back({plugin, path, replacement});
}

void asset_overrides_install() {
    if (!cinder_symbol_opt("asset_embedded_get")) { vp_log("asset overrides: asset_embedded_get not in this build's map, off"); return; }
    g_alloc = (alloc_fn)cinder_symbol_opt("rust_alloc");
    size_t on = 0;
    {
        std::lock_guard<std::mutex> lk(g_set_mu);
        for (const Static& s : statics())
            if (cinder_plugin_enabled(s.plugin, false)) g_native.push_back({s.path, s.replacement, {}}), on++;
        publish();
    }
    if (!cinder_hook("asset_embedded_get", (void*)&hook_get, (void**)&g_orig)) return;
    g_on = true;
    vp_log("asset overrides: on, %zu of %zu native override(s) (their plugins on)%s", on, statics().size(),
           g_alloc ? "" : ", no rust_alloc: path overrides only");
}

bool asset_overrides_set(const std::string& json) {
    nlohmann::json all = nlohmann::json::parse(json, nullptr, false);
    if (all.is_discarded() || !all.is_object()) return false;
    std::vector<Entry> js;
    size_t dropped = 0;
    for (auto& [path, r] : all.items()) {
        Entry e{path, "", ""};
        if (r.is_object() && r.contains("path") && r["path"].is_string()) e.replacement = r["path"].get<std::string>();
        else if (r.is_object() && r.contains("data") && r["data"].is_string()) e.data = r["data"].get<std::string>();
        const char* why = js.size() >= kMaxEntries ? "more than 256 overrides"
                        : !path_ok(path) ? "bad path"
                        : !e.replacement.empty() ? (!path_ok(e.replacement) || e.replacement == path ? "bad replacement path" : nullptr)
                        : e.data.empty() ? "no replacement"
                        : e.data.size() > kMaxData ? "data over 8 MiB"
                        : !g_alloc ? "data needs rust_alloc, not on this build" : nullptr;
        if (why) {
            vp_log("asset overrides: one left out: %s", why);
            dropped++;
            continue;
        }
        js.push_back(std::move(e));
    }
    std::lock_guard<std::mutex> lk(g_set_mu);
    g_js = std::move(js);
    if (!g_on) return false;
    return publish() && dropped == 0;
}

bool asset_overrides_theme(const std::string& path, const std::string& data) {
    if (!path_ok(path) || data.size() > kMaxData || !g_alloc) return false;
    std::lock_guard<std::mutex> lk(g_set_mu);
    for (const Entry& e : g_theme) if (e.path == path && e.data == data) return g_on;      // (there already)
    std::erase_if(g_theme, [&](const Entry& e) { return e.path == path; });
    if (!data.empty()) g_theme.push_back({path, "", data});
    return g_on && publish();
}

bool asset_overridden(const char* path, size_t len) {
    if (!g_any.load(std::memory_order_relaxed) || !path) return false;
    g_readers.fetch_add(1);      // (as hook_get: the table stays for as long as this reads it)
    const Table* t = g_table.load();
    const bool there = t && find(t, std::string_view(path, len));
    g_readers.fetch_sub(1);
    return there;
}

bool asset_login_asked() { return g_login_times.load(std::memory_order_relaxed) > 0; }

bool asset_overrides_active() { return g_on; }

bool asset_is_home_icon(const void* data, size_t len) {
    for (const auto& place : g_home) {
        const std::string* s = place.load(std::memory_order_acquire);
        if (!s) return false;
        if (s->size() == len && !memcmp(s->data(), data, len)) return true;
    }
    return false;
}

size_t asset_home_icon_size(size_t k) {
    const std::string* s = k < std::size(g_home) ? g_home[k].load(std::memory_order_acquire) : nullptr;
    return s ? s->size() : 0;
}
