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
// Since canary 2.0.102307 the leaf and text_color change the Div in its place and hand it back: leaf(Div*, Env*) and
// text_color(Div*, rgba), in the map as voice_name_leaf_in_place and role_text_color_in_place.
// The channel list of 2.0.102154 and 2.0.102170 draws its voice users with another row (voice_row: element keys "vu-row", "vu-name"),
// which has no leaf: it calls text_color itself, in two places. voice_row_text_color is used by every element, so its hook
// only changes the colour while such a row is built and when the call comes from one of those two places (fields
// voice_row_name_1/_2). The row has the channel's id, not the server's. All of it is optional in the map: without it these
// names stay grey and the rest works.
#include <windows.h>
#include "core/seh.h"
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
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb);   // core/js.cpp
bool cinder_js_voice_color(uint64_t channel, uint64_t user, int32_t* rgb);              // core/js.cpp
bool cinder_js_name_color(const char* kind, const std::string& name, int32_t* rgb);    // core/js.cpp
uint64_t cinder_js_open_guild();   // core/js.cpp
bool cinder_js_user_color_texts(std::string& out);                                     // core/js.cpp
void native_page_request_redraw();                                                     // ui/native_page.cpp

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
using leaf_in_place_t = void* (__fastcall*)(void* div, void** env);
using text_color_in_place_t = void* (__fastcall*)(void* div, uint32_t rgba);
leaf_in_place_t g_leaf_in_place = nullptr;
text_color_in_place_t g_text_color_in_place = nullptr;

thread_local u64 t_guild = 0, t_user = 0;

// Answers per (kind, guild or channel, user), kept 3 s: the voice list is rebuilt often.
constexpr const char* kVoiceChannel = "voice-channel";   // the id is the voice channel's: JS knows its server
struct Entry { int32_t rgb; ULONGLONG at; };
std::mutex g_mu;
std::unordered_map<std::string, Entry> g_cache;

int32_t color_for(const char* kind, u64 guild, u64 user) {
    std::string key = std::string(kind) + ":" + std::to_string(guild) + ":" + std::to_string(user);
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(key);
        if (it != g_cache.end() && now - it->second.at < 3000) return it->second.rgb;
    }
    int32_t rgb = -1;
    const bool by_channel = !strcmp(kind, kVoiceChannel);
    if (!(by_channel ? cinder_js_voice_color(guild, user, &rgb) : cinder_js_user_color(kind, guild, user, &rgb))) return -1;   // JS busy: plain colour this time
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

// The plugins' colour for the name in the row that is being built, as text_color takes it, or 0 to leave it.
uint32_t name_rgba(void** env) {
    if (!t_user || !t_guild) return 0;
    u64 speaking_ptr = 0;
    uint8_t speaking = 0;
    if (!env || !read_u64((u64)env, &speaking_ptr) || !read_u8(speaking_ptr, &speaking) || speaking) return 0;
    int32_t rgb = color_for("voice", t_guild, t_user);
    if (rgb <= 0) return 0;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("colors: voice user name coloured (%06x)", rgb);
    return ((uint32_t)rgb << 8) | 0xff;
}

void* __fastcall leaf_hook(void* out, void* in, void** env) {
    void* r = g_leaf(out, in, env);
    const uint32_t rgba = out ? name_rgba(env) : 0;
    if (!rgba) return r;
    alignas(16) uint8_t tmp[kDivSize];
    memcpy(tmp, out, kDivSize);   // moved into text_color, which builds `out` again
    g_text_color(out, tmp, rgba);
    return r;
}

void* __fastcall leaf_in_place_hook(void* div, void** env) {
    void* r = g_leaf_in_place(div, env);
    const uint32_t rgba = r ? name_rgba(env) : 0;
    return rgba ? g_text_color_in_place(r, rgba) : r;
}

// --- the row without a leaf (voice_row)
using voice_row_t = void* (__fastcall*)(const uint8_t* props, void* theme, float scale, void* style, void* a5);
voice_row_t g_voice_row = nullptr;
text_color_in_place_t g_voice_text_color = nullptr;
int64_t g_row_user = 0, g_row_channel = 0, g_row_speaking = 0;
uint8_t *g_name_ret_1 = nullptr, *g_name_ret_2 = nullptr;   // where the row's two calls for the name return to
thread_local const uint8_t* t_row_props = nullptr;

void* __fastcall voice_row_hook(const uint8_t* props, void* theme, float scale, void* style, void* a5) {
    const uint8_t* before = t_row_props;
    t_row_props = props;
    void* r = g_voice_row(props, theme, scale, style, a5);
    t_row_props = before;
    return r;
}

// Every element with a text colour comes through here.
void* __fastcall voice_text_color_hook(void* div, uint32_t rgba) {
    if (!t_row_props) return g_voice_text_color(div, rgba);
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if (from != g_name_ret_1 && from != g_name_ret_2) return g_voice_text_color(div, rgba);
    const u64 props = (u64)t_row_props;
    u64 user = 0, channel = 0;
    uint8_t speaking = 0;
    if (props > 0x10000 && read_u8(props + g_row_speaking, &speaking) && !speaking && read_u64(props + g_row_user, &user)
        && read_u64(props + g_row_channel, &channel) && user && channel) {
        const int32_t rgb = color_for(kVoiceChannel, channel, user);
        if (rgb > 0) {
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 3) vp_log("colors: voice list name coloured (%06x)", rgb);
            rgba = ((uint32_t)rgb << 8) | 0xff;
        }
    }
    return g_voice_text_color(div, rgba);
}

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
constexpr int kTries = 120;
std::atomic<int> g_wanted_tries{0};   // another server was opened: how many more frames may be asked for until JS answers

void refresh_wanted() {
    ULONGLONG now = GetTickCount64();
    if (now < g_wanted_next.load(std::memory_order_relaxed)) return;
    std::string s;
    if (!cinder_js_user_color_texts(s)) {   // JS is busy: ask at the next text
        if (g_wanted_tries.load(std::memory_order_relaxed) > 0 && g_wanted_tries.fetch_sub(1) > 0) native_page_request_redraw();
        return;
    }
    g_wanted_next.store(now + 1000, std::memory_order_relaxed);
    g_wanted_tries.store(0, std::memory_order_relaxed);
    if (s == "?") return;   // names keep their colour; asked again in a second, not at every text
    Wanted w;
    const bool any = !s.empty();
    if (any) {
        nlohmann::json j = nlohmann::json::parse(s, nullptr, false);
        w.all_headers = !j.is_object() || !j.contains("headers") || !j["headers"].is_array();
        if (!w.all_headers) for (const auto& n : j["headers"]) if (n.is_string()) w.headers.insert(n.get<std::string>());
    }
    bool news;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        news = w.all_headers != g_wanted.all_headers || w.headers != g_wanted.headers;
        g_wanted = std::move(w);
    }
    g_wanted_any.store(any, std::memory_order_release);
    // Headers that were drawn with the names before have Discord's colour, and nothing else draws the member list again.
    if (news && any) native_page_request_redraw();
}

// Another server is open (core/js.cpp): its roles have other names, so the list is read now, not up to a second later. Its
// member list can be on screen already, drawn with the last server's names.
void role_colors_guild_open() {
    g_wanted_next.store(0, std::memory_order_relaxed);
    if (!g_wanted_any.load(std::memory_order_acquire)) return;
    g_wanted_tries.store(kTries, std::memory_order_relaxed);
    native_page_request_redraw();
}

// The colour for a name Phoenix paints as text (plugins' userColor(kind, { name })): "mention" for a
// "@Name" mention, "roleHeader" for a member list group header. 0xRRGGBB or -1. Called from the text
// paint hook (plugins/messageLogger/render.cpp), so answers are kept for a while (ui/name_colors.h).
int32_t role_colors_name(const char* kind, const char* name, size_t n) {
    static NameColors colors;
    const std::string text(name, n);
    const bool header = !strcmp(kind, "roleHeader");
    if (header) {   // only the names plugins would colour are worth a call
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_wanted.all_headers && !g_wanted.headers.count(text)) return -1;
    }
    bool asked = false, answered = false;
    const int32_t rgb = colors.get(kind, text, GetTickCount64(), cinder_js_open_guild, [&](int32_t* c) {
        asked = true;
        return answered = cinder_js_name_color(kind, text, c);
    });
    // Nothing else draws the member list again, so a header drawn while JS was busy would stay grey until the mouse is over it.
    static std::atomic<int> tries{kTries};   // a limit, as above: JS can be busy for long
    if (answered) tries.store(kTries, std::memory_order_relaxed);
    else if (header && asked && rgb < 0 && tries.load(std::memory_order_relaxed) > 0 && tries.fetch_sub(1) > 0) native_page_request_redraw();
    return rgb;
}

// Whether a started plugin colours names at all; painted texts ask this before role_colors_name.
bool role_colors_names() {
    refresh_wanted();
    return g_wanted_any.load(std::memory_order_acquire);
}

static bool voice_leaf_install(uint8_t* exe) {
    // Div::text_color(u32) has two identical copies; it is only called, so either will do.
    uint8_t* tc = cinder_symbol_opt("role_text_color");
    uint8_t* in_place = tc ? nullptr : cinder_symbol_opt("role_text_color_in_place");
    if (!tc && !in_place) { vp_log("colors: Div::text_color not found, voice colours off"); return false; }
    g_text_color = (text_color_t)tc;
    g_text_color_in_place = (text_color_in_place_t)in_place;
    // The leaf first, so the row hook never sets state that nothing reads.
    if (!(in_place ? hook_at(exe, "voice_name_leaf_in_place", (void*)&leaf_in_place_hook, (void**)&g_leaf_in_place)
                   : hook_at(exe, "voice_name_leaf", (void*)&leaf_hook, (void**)&g_leaf))) return false;
    return hook_at(exe, "voice_user_row", (void*)&row_hook, (void**)&g_row);
}

static bool voice_row_install(uint8_t* exe) {
    uint8_t* row = cinder_symbol_opt("voice_row");
    const int64_t first = cinder_field_opt("voice_row_name_1", 0), second = cinder_field_opt("voice_row_name_2", 0);
    g_row_user = cinder_field_opt("voice_row_user", 0);
    g_row_channel = cinder_field_opt("voice_row_channel", 0);
    g_row_speaking = cinder_field_opt("voice_row_speaking", 0);
    if (!row || !cinder_symbol_opt("voice_row_text_color") || !first || !second || g_row_user <= 0 || g_row_channel <= 0 || g_row_speaking <= 0) {
        vp_log("colors: no voice_row in this map, names in its voice list keep their colour");
        return false;
    }
    g_name_ret_1 = row + first;
    g_name_ret_2 = row + second;
    return hook_at(exe, "voice_row_text_color", (void*)&voice_text_color_hook, (void**)&g_voice_text_color)
        && hook_at(exe, "voice_row", (void*)&voice_row_hook, (void**)&g_voice_row);
}

bool role_colors_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    // Each on its own: a build can have either row, or both.
    const bool leaf = voice_leaf_install(exe), row = voice_row_install(exe);
    return leaf || row;
}
