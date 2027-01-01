// A theme's boost animations (ui/theme_boost.h).
//
// Discord's animations are files inside its exe, and core/asset_overrides.cpp already answers for those with other ones. But
// Discord keeps every animation that it has read for as long as it runs, by its path. So a theme's gets a path of its own,
// made from what is in it: the function that starts Discord's animation is given that path instead of Discord's, and the
// overrides answer it. Then a theme turned on or off counts from the next time that the animation starts.
// On a Discord where that function isn't known, the file itself is replaced, which shows after a restart.
//
// Discord keeps what it was given, so a path is never freed. There is a limit for a theme that is edited over and over.
#include "ui/theme_boost.h"
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/asset_overrides.h"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/theme_assets.h"
#include "ui/themes.h"

namespace {

// new(out, id, path, path_len, size) -> out. Two copies of the same function; patcher: _lottie_new.
using Start = void*(__fastcall*)(void* out, void* id, const char* path, size_t len, float size);

// Discord's files. The ones without a leaf are for after a click on the character.
struct Place { const char* path; int corner; };          // corner -1: the row
constexpr Place kPlaces[] = {
    {"lottie/boost_easter_egg/top_left.json", theme_assets::TOP_LEFT}, {"lottie/boost_easter_egg/top_left_noleaf.json", theme_assets::TOP_LEFT},
    {"lottie/boost_easter_egg/top_right.json", theme_assets::TOP_RIGHT}, {"lottie/boost_easter_egg/top_right_noleaf.json", theme_assets::TOP_RIGHT},
    {"lottie/boost_easter_egg/bottom_left.json", theme_assets::BOTTOM_LEFT}, {"lottie/boost_easter_egg/bottom_right.json", theme_assets::BOTTOM_RIGHT},
    {"lottie/server_boost_highlight.json", -1}};
constexpr size_t kCount = sizeof kPlaces / sizeof *kPlaces;
constexpr size_t kMost = 64;                             // different animations until Discord is restarted

Start g_peek = nullptr, g_row = nullptr;
std::atomic<const std::string*> g_now[kCount]{};         // the path to use instead; null: Discord's own
std::mutex g_mu;                                         // all below
enum Way { NOT_YET, ON, RESTART };                       // RESTART: Discord's file itself is replaced
Way g_way[2] = {};                                       // the character's, the row's
bool g_full = false, g_failed = false;
struct Made { std::string path; size_t hash, size; bool in, used, before; };
std::deque<Made> g_made;                                 // (a deque: its elements stay where they are)

void* start(Start orig, void* out, void* id, const char* path, size_t len, float size) {
    if (path)
        for (size_t i = 0; i < kCount; i++)
            if (std::string_view(path, len) == kPlaces[i].path) {
                const std::string* own = g_now[i].load(std::memory_order_acquire);
                // (a plugin that replaces this file goes before the theme)
                if (own && !asset_overridden(path, len)) return orig(out, id, own->data(), own->size(), size);
                break;
            }
    return orig(out, id, path, len, size);
}
void* __fastcall on_peek(void* out, void* id, const char* path, size_t len, float size) { return start(g_peek, out, id, path, len, size); }
void* __fastcall on_row(void* out, void* id, const char* path, size_t len, float size) { return start(g_row, out, id, path, len, size); }

bool has(int which) { return cinder_symbol_opt(which ? "boost_row_lottie" : "boost_peek_lottie") != nullptr; }

// Under g_mu. Only from the first theme with such an animation on.
Way way(int which) {
    if (g_way[which] != NOT_YET) return g_way[which];
    // (if one function starts both, it is hooked once, and the first hook does for both)
    uint8_t* const mine = cinder_symbol_opt(which ? "boost_row_lottie" : "boost_peek_lottie");
    static uint8_t* hooked = nullptr;
    bool on = mine && mine == hooked;
    if (mine && !on) {
        on = which ? cinder_hook("boost_row_lottie", (void*)&on_row, (void**)&g_row) : cinder_hook("boost_peek_lottie", (void*)&on_peek, (void**)&g_peek);
        if (on) hooked = mine;
    }
    return g_way[which] = on ? ON : RESTART;
}

// Under g_mu: the path that the overrides answer with `data`, or null.
const std::string* path_for(const std::string& data) {
    const size_t hash = std::hash<std::string>()(data);
    Made* m = nullptr;
    for (Made& x : g_made) if (x.hash == hash && x.size == data.size()) m = &x;
    if (!m) {
        if (g_made.size() >= kMost) { g_full = true; return nullptr; }
        m = &g_made.emplace_back(Made{"lottie/cinder_theme/" + std::to_string(g_made.size()) + ".json", hash, data.size(), false, false, false});
    }
    if (!m->in && !(m->in = asset_overrides_theme(m->path, data))) { g_failed = true; return nullptr; }
    m->used = true;
    return &m->path;
}

// The themes that are on have these now (any thread, one call at a time).
void changed(const theme_assets::Media& media) {
    std::lock_guard<std::mutex> lk(g_mu);
    static std::shared_ptr<const std::string> was[kCount];
    g_full = g_failed = false;
    for (Made& m : g_made) m.before = m.used, m.used = false;
    for (size_t i = 0; i < kCount; i++) {
        const int corner = kPlaces[i].corner, which = corner < 0;
        const auto& data = which ? media.boost.row : media.boost.corner[corner];
        if (!data && g_way[which] == NOT_YET) continue;
        if (way(which) == ON) g_now[i].store(data ? path_for(*data) : nullptr, std::memory_order_release);
        else if (data != was[i]) {
            if (asset_overrides_theme(kPlaces[i].path, data ? *data : std::string())) was[i] = data;
            else g_failed = true;
        }
    }
    // Discord can still ask for one a moment after it was turned off, so they only go after the next change.
    for (Made& m : g_made)
        if (m.in && !m.used && !m.before && asset_overrides_theme(m.path, "")) m.in = false;
}

}  // namespace

void theme_boost_install() {
    if (asset_overrides_active()) themes_on_media(&changed);
}

const char* theme_boost_note(bool peek, bool row) {
    if (!peek && !row) return "";
    if (!asset_overrides_active()) return "boost animations can't be changed on this version of Discord";
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_full) return "the boost animations were changed too often: restart Discord to see them";
    if (g_failed) return "the boost animations could not be changed: restart Discord";
    for (const int which : {0, 1})
        if ((which ? row : peek) && (g_way[which] == RESTART || (g_way[which] == NOT_YET && !has(which)))) return "a change of the boost animations shows after a restart of Discord";
    return "";
}
