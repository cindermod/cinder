// Plugin-chosen name colours in places Phoenix draws with its theme colour (RoleColorEverywhere).
// See docs/role-color-research.md.
//
// Voice users in the channel list (2.0.101321):
//   row builder  0x543b515 (voice/src/ui/sidebar_voice/rows.rs): a3/a4 = Option<GuildId> {tag, id},
//                *(a5 + 0x48) = the user id (verified live)
//   name leaf    0x512b016  Div* (Div* out, Div* in, Env* e), called only from the row builder; it
//                styles the name with Div::text_color(u32 rgba) 0x9648280 (out, in moved, rgba),
//                using the theme colour, or the "speaking" colour when *(*e) is set.
// The row pre-hook records whose row is being built; the leaf post-hook applies the plugin colour
// the way the leaf itself does (a later text_color replaces the earlier one). Speaking keeps
// Phoenix's colour.
//
// On Linux the list itself has another name element (2.0.101989 and later; scanner/src/finders/voice.rs): at each
// frame Phoenix asks for what a name is drawn from, voice_name_key, and draws the name anew when the answer has
// changed. The colour is part of the answer, so the plugin's goes in there. The row above is still used in other
// places, and is hooked too where it is found.
#include <windows.h>
#include "core/seh.h"
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include "json.hpp"
#include "MinHook.h"
#include "core/symbols.h"
#include "ui/name_colors.h"

#include "core/log.h"
#include "core/hook_batch.h"
bool role_colors_names();
#ifdef __linux__
void modal_redraw_views(uint32_t wait_ms);   // ui/modal.cpp
#endif
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb);   // core/js.cpp
bool cinder_js_name_color(const char* kind, const std::string& name, int32_t* rgb);    // core/js.cpp
uint64_t cinder_js_open_guild();   // core/js.cpp
bool cinder_js_user_color_texts(std::string& out);                                     // core/js.cpp

namespace {
using u64 = uint64_t;

constexpr size_t kDivSize = 0x88;   // the leaf's own temporary Div is 0x88 bytes

#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
#define PASS12 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12
using row_t = u64(__fastcall*)(ARGS12);
using leaf_t = void* (__fastcall*)(void* out, void* in, void** env);
using text_color_t = void* (__fastcall*)(void* out, void* in, uint32_t rgba);
row_t g_row = nullptr;
leaf_t g_leaf = nullptr;
text_color_t g_text_color = nullptr;

thread_local u64 t_guild = 0, t_user = 0;

// Answers per (kind, guild, user), kept 3 s: the voice list is rebuilt often.
// at 0: no answer yet (Linux), then asked for again with a redraw at `next`, `wait` after the one before.
struct Entry { int32_t rgb = -1; ULONGLONG at = 0, next = 0; uint32_t wait = 0; };
std::mutex g_mu;
std::unordered_map<std::string, Entry> g_cache;

int32_t color_for(const char* kind, u64 guild, u64 user) {
    std::string key = std::string(kind) + ":" + std::to_string(guild) + ":" + std::to_string(user);
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(key);
        if (it != g_cache.end() && it->second.at && now - it->second.at < 3000) return it->second.rgb;
    }
    int32_t rgb = -1;
    if (!cinder_js_user_color(kind, guild, user, &rgb)) {
#ifdef __linux__
        // JS is busy, or a plugin doesn't know it yet: the colour from before. A name that has none yet is looked at
        // again in a second, then less and less often: each look draws the whole window. The time of the next look is told
        // at every frame: a redraw that is due but not drawn yet takes no later one.
        uint32_t wait = 0;
        int32_t before;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_cache.size() > 2000) g_cache.clear();
            Entry& e = g_cache[key];
            before = e.rgb;
            if (!e.at) {
                if (now >= e.next) e.next = now + (e.wait = e.wait ? std::min(e.wait * 2, 60000u) : 1000u);
                wait = (uint32_t)(e.next - now);
            }
        }
        if (wait) modal_redraw_views(wait);
        return before;
#else
        return -1;   // JS busy: plain colour this time
#endif
    }
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_cache.size() > 2000) g_cache.clear();
    g_cache[key] = {rgb, now};
    return rgb;
}

bool read_u64(u64 p, u64* out) {
    SEH_TRY { *out = *(const u64*)p; return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
bool read_u8(u64 p, uint8_t* out) {
    SEH_TRY { *out = *(const uint8_t*)p; return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall row_hook(ARGS12) {
    u64 user = 0;
    if (a5 < 0x10000 || !read_u64(a5 + 0x48, &user)) user = 0;
    u64 pg = t_guild, pu = t_user;
    t_guild = (a3 & 0xffffffff) == 1 ? a4 : 0;
    t_user = user;
    u64 r = g_row(PASS12);
    t_guild = pg; t_user = pu;
    return r;
}

void* __fastcall leaf_hook(void* out, void* in, void** env) {
    void* r = g_leaf(out, in, env);
    if (!t_user || !t_guild || !out) return r;
    u64 speaking_ptr = 0;
    uint8_t speaking = 0;
    if (!env || !read_u64((u64)env, &speaking_ptr) || !read_u8(speaking_ptr, &speaking) || speaking) return r;
    int32_t rgb = color_for("voice", t_guild, t_user);
    if (rgb <= 0) return r;
    alignas(16) uint8_t tmp[kDivSize];
    memcpy(tmp, out, kDivSize);   // moved into text_color, which builds `out` again
    g_text_color(out, tmp, ((uint32_t)rgb << 8) | 0xff);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("colors: voice user name coloured (%06x)", rgb);
    return r;
}

#ifdef __linux__
// key(out, name, Window*, App*) -> out
using key_t = uint8_t* (*)(uint8_t* out, const uint8_t* name, void* window, void* app);
key_t g_key = nullptr;
std::atomic<bool> g_key_asked{false};   // names of the list were drawn

uint8_t* key_hook(uint8_t* out, const uint8_t* name, void* window, void* app) {
    uint8_t* r = g_key(out, name, window, app);
    g_key_asked.store(true, std::memory_order_relaxed);
    if (!role_colors_names() || name[0x9c]) return r;   // nobody colours names, or the user speaks
    const int32_t rgb = color_for("voice", *(const u64*)(name + 0x80), *(const u64*)(name + 0x88));
    if (rgb <= 0) return r;
    *(uint32_t*)(out + 0x118) = ((uint32_t)rgb << 8) | 0xff;
    static bool logged = false;
    if (!logged) logged = true, vp_log("colors: voice user name coloured (%06x)", rgb);
    return r;
}
#endif

bool hook_at(uint8_t* exe, const char* sym, void* detour, void** orig) {
    uint8_t* target = cinder_symbol_opt(sym);
    if (!target) { vp_log("colors: %s not found on this build", sym); return false; }
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = cinder_enable_hook(target);
    vp_log("colors: %s hook @ +%#llx: %s", sym, (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}
}  // namespace

// Which painted texts plugins may colour, from js/cinder.js's userColorTexts, read again every second.
// Nearly every text on screen is a short grey one, as a role header is, so without this each would
// cost a call into JS while Phoenix draws.
struct Wanted {
    bool all_headers = false;   // a plugin that colours names doesn't say which role headers
    std::unordered_set<std::string> headers;
} g_wanted;   // under g_mu
// Read for every painted text, so without a lock.
std::atomic<bool> g_wanted_any{false};        // some started plugin colours names
std::atomic<ULONGLONG> g_wanted_next{0};

void refresh_wanted() {
    ULONGLONG now = GetTickCount64();
    if (now < g_wanted_next.load(std::memory_order_relaxed)) return;
    std::string s;
    if (!cinder_js_user_color_texts(s)) return;   // JS is busy: ask at the next text
    g_wanted_next.store(now + 1000, std::memory_order_relaxed);
    if (s == "?") return;   // names keep their colour; asked again in a second, not at every text
    Wanted w;
    const bool any = !s.empty();
    if (any) {
        nlohmann::json j = nlohmann::json::parse(s, nullptr, false);
        w.all_headers = !j.is_object() || !j.contains("headers") || !j["headers"].is_array();
        if (!w.all_headers) for (const auto& n : j["headers"]) if (n.is_string()) w.headers.insert(n.get<std::string>());
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_wanted = std::move(w);
    }
    g_wanted_any.store(any, std::memory_order_release);
}

#ifdef __linux__
// The settings or the plugins changed (the JS thread, core/js.cpp). Phoenix keeps the picture of a voice list in which
// nothing happens, and asks for its names again only when that view is built again.
void role_colors_settings_changed() {
    const bool before = g_wanted_any.load(std::memory_order_acquire);
    g_wanted_next = 0;
    // The UI thread may have JavaScript just now: the question is asked until somebody has had an answer.
    for (int i = 0; i < 100 && !g_wanted_next; i++) {
        refresh_wanted();
        if (!g_wanted_next) Sleep(1);
    }
    if (!g_wanted_any && !before) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_cache.clear();
    }
    if (g_key_asked.load(std::memory_order_relaxed)) modal_redraw_views(0);
}
// What plugins answer for these names may be another by now (the JS thread, core/js.cpp n_name_colors_changed). Only names
// that were drawn count: a big server changes members all the time. A little later, when JavaScript is done with the event.
void role_colors_names_changed(uint64_t guild, uint64_t user, bool unknown) {
    const std::string server = "voice:" + std::to_string(guild) + ":";
    bool any = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        const auto old = [&](Entry& e) { if (!unknown || !e.at) e.at = e.next = 0, e.wait = 0, any = true; };
        if (!user) { for (auto& [key, e] : g_cache) if (key.starts_with(server)) old(e); }
        else if (const auto it = g_cache.find(server + std::to_string(user)); it != g_cache.end()) old(it->second);
    }
    if (any) modal_redraw_views(100);
}
#endif

// The colour for a name Phoenix paints as text (plugins' userColor(kind, { name })): "mention" for a
// "@Name" mention, "roleHeader" for a member list group header. 0xRRGGBB or -1. Called from the text
// paint hook (plugins/messageLogger/render.cpp), so answers are kept for a while (ui/name_colors.h).
int32_t role_colors_name(const char* kind, const char* name, size_t n) {
    static NameColors colors;
    const std::string text(name, n);
    if (!strcmp(kind, "roleHeader")) {   // only the names plugins would colour are worth a call
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_wanted.all_headers && !g_wanted.headers.count(text)) return -1;
    }
    return colors.get(kind, text, GetTickCount64(), cinder_js_open_guild, [&](int32_t* rgb) { return cinder_js_name_color(kind, text, rgb); });
}

// Whether a started plugin colours names at all; painted texts ask this before role_colors_name.
bool role_colors_names() {
    refresh_wanted();
    return g_wanted_any.load(std::memory_order_acquire);
}

bool role_colors_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
#ifdef __linux__
    if (!hook_at(exe, "voice_name_key", (void*)&key_hook, (void**)&g_key)) return false;
    g_text_color = (text_color_t)cinder_symbol_opt("role_text_color");
    if (g_text_color && cinder_symbol_opt("voice_user_row") && hook_at(exe, "voice_name_leaf", (void*)&leaf_hook, (void**)&g_leaf))
        hook_at(exe, "voice_user_row", (void*)&row_hook, (void**)&g_row);
    return true;
#else
    // Div::text_color(u32) has two identical copies; it is only called, so either will do.
    uint8_t* tc = cinder_symbol_opt("role_text_color");
    if (!tc) { vp_log("colors: Div::text_color not found, voice colours off"); return false; }
    g_text_color = (text_color_t)tc;
    // The leaf first, so the row hook never sets state that nothing reads.
    if (!hook_at(exe, "voice_name_leaf", (void*)&leaf_hook, (void**)&g_leaf)) return false;
    return hook_at(exe, "voice_user_row", (void*)&row_hook, (void**)&g_row);
#endif
}
