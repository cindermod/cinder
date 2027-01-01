// A theme's boost animations from the theme to Discord's player (ui/theme_boost.cpp with core/asset_overrides.cpp, as they
// run on Linux): Discord starts one of its animations, and its own lookup of that file gives the theme's, in memory that
// Discord frees. Discord's two functions are stand-ins. Run: runtime/test/theme_boost_test.sh
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include "ui/theme_boost.cpp"

static int g_checks = 0, g_bad = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
void vp_log(const char*, ...) {}
bool cinder_plugin_enabled(const char*, bool) { return false; }

static std::map<std::string, std::string> g_bundle;             // Discord's own files
static void* rust_alloc(size_t n, size_t) { return malloc(n); }
static uint64_t* discord_get(uint64_t* out, void*, const char* path, size_t len) {
    const auto it = g_bundle.find(std::string(path, len));
    if (it == g_bundle.end()) { out[0] = 0xfffffffffffffffeull; return out; }
    out[0] = ~0ull, out[1] = (uint64_t)it->second.data(), out[2] = it->second.size();
    return out;
}
using Get = uint64_t* (*)(uint64_t*, void*, const char*, size_t);
static Get g_get = &discord_get;
static std::string get(const std::string& path) {
    uint64_t v[3] = {};
    CHECK(g_get(v, nullptr, path.data(), path.size()) == v);
    if (v[0] == 0xfffffffffffffffeull) return "none";
    std::string s((const char*)v[1], v[2]);
    if (v[0] != ~0ull) { CHECK(v[0] == v[2]); free((void*)v[1]); }        // an owned one: Discord frees it
    return s;
}
// Discord's player keeps what it read, by its path.
static std::map<std::string, std::string> g_cache;
static std::string g_plays;
static void* discord_start(void* out, void*, const char* path, size_t len, float size) {
    CHECK(size == 196.0f);
    const std::string p(path, len);
    if (!g_cache.contains(p)) g_cache[p] = get(p);
    g_plays = g_cache[p];
    return out;
}
static Start g_peek_fn = &discord_start, g_row_fn = &discord_start;
static bool g_has_get = true;
uint8_t* cinder_symbol_opt(const char* n) {
    static uint8_t fn[3];
    const std::string s = n;
    return s == "rust_alloc" ? (uint8_t*)&rust_alloc : s == "asset_embedded_get" ? (g_has_get ? fn : nullptr)
         : s == "boost_peek_lottie" ? fn + 1 : s == "boost_row_lottie" ? fn + 2 : nullptr;
}
bool cinder_hook(const char* n, void* fn, void** orig) {
    const std::string s = n;
    void** at = s == "asset_embedded_get" ? (void**)&g_get : s == "boost_peek_lottie" ? (void**)&g_peek_fn : (void**)&g_row_fn;
    *orig = *at, *at = fn;
    return true;
}
static void (*g_listener)(const theme_assets::Media&) = nullptr;
void themes_on_media(void (*fn)(const theme_assets::Media&)) { g_listener = fn; }
static std::string plays(Start fn, const std::string& path) { int x; CHECK(fn(&x, nullptr, path.data(), path.size(), 196.0f) == &x); return g_plays; }

int main() {
    for (const Place& p : kPlaces) g_bundle[p.path] = std::string("own ") + p.path;
    g_bundle["lottie/other.json"] = "other";
    const std::string corner = "lottie/boost_easter_egg/bottom_right.json", row = "lottie/server_boost_highlight.json";
    // a Discord whose files aren't known: nothing is asked for, and the card says so
    g_has_get = false;
    asset_overrides_install();
    theme_boost_install();
    CHECK(!g_listener && *theme_boost_note(true, false) && !*theme_boost_note(false, false));
    g_has_get = true;
    asset_overrides_install();
    theme_boost_install();
    CHECK(g_listener && g_peek_fn == &discord_start);
    if (!g_listener) return 1;
    CHECK(plays(g_peek_fn, corner) == "own " + corner && plays(g_row_fn, row) == "own " + row);

    theme_assets::Media m;
    m.boost.corner[theme_assets::BOTTOM_RIGHT] = std::make_shared<std::string>("a theme's character");
    m.boost.row = std::make_shared<std::string>("a theme's row");
    g_listener(m);
    // (though Discord has read its own ones before)
    CHECK(plays(g_peek_fn, corner) == "a theme's character" && plays(g_row_fn, row) == "a theme's row" && !*theme_boost_note(true, true));
    CHECK(plays(g_peek_fn, kPlaces[0].path) == std::string("own ") + kPlaces[0].path && plays(g_row_fn, "lottie/other.json") == "other");
    CHECK(get(corner) == "own " + corner);                                // the file itself stays as it is
    g_listener({});
    CHECK(plays(g_peek_fn, corner) == "own " + corner && plays(g_row_fn, row) == "own " + row);
    printf("%d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
