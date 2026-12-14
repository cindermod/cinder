// Plugin items in Phoenix's user, channel, group DM and server context menus (Vencord navIds
// "user-context", "channel-context", "gdm-context", "guild-context"). See
// docs/context-menus-research.md; checked live on 2.0.101321.
//
// Unlike the message menu, these menus have no list of item kinds to walk: a builder pushes ready
// items into a Vec and hands the Vec to a finishing function. So:
//   - the builders are wrapped to know which menu is being built and for whom (thread-local);
//   - the first finishing call inside a builder gets our items pushed onto its Vec first. The user
//     menu is finished after its builder returns; there, the call that collects its items (inside
//     the builder) gets them.
// User, channel and group DM menus use the same 0x210-byte item as the message menu: ours start as
// a stock "item with a click capturing a u64" (no drop glue) and are converted by
// context_menu_convert_item. The server menu uses another, 0x488-byte record without closures; a
// single dispatcher handles clicks by the item's id, so ours carry a "cinder:" id and the
// dispatcher hook runs them.
//
// Adding only: hiding stock items would need their drop glue, which is not known. The menus are
// rebuilt a few times while open, so the plugins' answer is cached for half a second.
#include "core/symbols.h"
#include "core/context_menu.h"
#include "json.hpp"
#include <windows.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>
#include "MinHook.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_plugin_enabled(const char* name, bool fallback);   // core/plugins.cpp
std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b);   // core/js.cpp
void cinder_js_menu_action(const std::string& plugin, const std::string& id);

namespace {
using u64 = uint64_t;
// Twenty pass-through arguments: the builders take stack arguments (and use __chkstk prologues), so
// a narrower wrapper would hand them garbage.
#define ARGS20 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, \
               u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, u64 a17, u64 a18, u64 a19, u64 a20
#define PASS20 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20
using fn20 = u64(__fastcall*)(ARGS20);

enum Fn { USER_BUILD, CHAN_BUILD, GDM_BUILD, FINISH_A, GUILD_BUILD, GUILD_FINISH, GUILD_CLICK,
          ITEM_NEW, PUSH_A, GUILD_ITEM_NEW, PUSH_B, USER_COLLECT, kFns };
struct Def { const char* name; uintptr_t rva; const char* head; };   // 32-byte head
const Def kDef[kFns] = {
    {"menu_user_build", 0x152e280, "554157415641554154565753b868160000e8ca92950f4829c4488dac24800000"},
    {"menu_channel_build", 0x40485e5, "554157415641554154565753b8b8170000e865efe30c4829c4488dac24800000"},
    {"menu_gdm_build", 0x2f63540, "554157415641554154565753b818110000e80a40f20d4829c4488dac24800000"},
    {"menu_finish", 0x71ec47d, "5541574156415541545657534881eca8060000488dac248000000048c7852006"},
    {"menu_guild_build", 0x740398b, "554157415641554154565753b8e8120000e8bf3ba8094829c4488dac24800000"},
    {"menu_guild_finish", 0x7402650, "5541574156415541545657534881ec080e0000488dac248000000048c785800d"},
    {"menu_guild_click", 0x740290e, "5541574156415541545657534881ec28030000488dac248000000048c785a002"},
    {"menu_item_new_u64", 0x4005850, "564883ec304889ce4c894424204531c0e86fc000004889f04883c4305ec35648"},
    {"menu_items_push", 0x403a8cb, "5541565657534883ec30488d6c243048c745f8feffffff488955f04889cb4c8b"},
    {"menu_guild_item_new", 0x828488b, "55564883ec48488d6c244048c74500feffffff4c894df84889ce488d4de0e8fb"},
    {"menu_guild_items_push", 0x73fc2d0, "5541565657534883ec30488d6c243048c745f8feffffff488955f04889cb4c8b"},
    {"menu_user_collect", 0x152dd21, "55564881ec98000000488dac248000000048c74510feffffff488955004889ce"},
};
uint8_t* g_fn[kFns];
fn20 g_orig[kFns];

constexpr size_t kItemA = 0x210, kItemB = 0x488;
constexpr size_t kAId = 0xc8, kAVtable = 0x18;
constexpr size_t kBId = 0x1a0, kBLabel = 0x1b8;
const char kGuildPrefix[] = "cinder:";

bool g_failed_a = false, g_failed_b = false;   // a layout surprise turns that kind of menu off

// ---- which menu is being built (per UI thread)
struct Ctx { const char* nav = nullptr; u64 a = 0, b = 0; bool done = false; };
thread_local Ctx t_ctx;

// ---- the plugins' items, cached per menu target
struct Item { std::string plugin, id, label, icon; bool danger = false; std::function<void()> native; };

std::mutex g_native_mu;
std::vector<std::pair<std::string, NavMenuPatch>> g_native;   // native plugins' patches
struct Cache { std::string key; ULONGLONG at = 0; std::vector<Item> items; };
thread_local Cache t_cache;

const std::vector<Item>& items_for(const Ctx& c) {
    std::string key = std::string(c.nav) + ":" + std::to_string(c.a) + ":" + std::to_string(c.b);
    ULONGLONG now = GetTickCount64();
    if (t_cache.key == key && now - t_cache.at < 500) return t_cache.items;
    t_cache = Cache{key, now, {}};
    std::string res = cinder_js_nav_menu(c.nav, c.a, c.b);
    nlohmann::json j = nlohmann::json::parse(res, nullptr, false);
    if (!j.is_array()) j = nlohmann::json::array();
    for (const auto& it : j) {
        if (!it.is_object()) continue;
        Item item;
        item.plugin = it.value("plugin", "");
        item.id = it.value("id", "");
        item.label = it.value("label", "");
        item.icon = it.value("icon", "");
        item.danger = it.value("danger", false);
        if (!item.plugin.empty() && !item.id.empty()) t_cache.items.push_back(std::move(item));
    }
    std::vector<std::pair<std::string, NavMenuPatch>> native;
    { std::lock_guard<std::mutex> lk(g_native_mu); native = g_native; }
    for (const auto& [plugin, patch] : native) {
        if (!cinder_plugin_enabled(plugin.c_str(), true)) continue;
        std::vector<MenuItem> add;
        try { patch(c.nav, c.a, c.b, add); }
        catch (...) { vp_log("menus: patch of %s threw", plugin.c_str()); continue; }
        for (MenuItem& m : add) {
            Item item{plugin, m.id, m.label, m.icon, m.danger, nullptr};
            auto action = m.action;
            item.native = [action] { if (action) action(0); };
            t_cache.items.push_back(std::move(item));
        }
    }
    return t_cache.items;
}

// Runs a clicked item: a native plugin's action on this thread, a JS plugin's on the JS thread.
void run_item(const std::string& nav, const std::string& plugin, const std::string& id,
              const std::function<void()>& native) {
    if (native) {
        try { native(); }
        catch (...) { vp_log("menus: %s of %s threw", id.c_str(), plugin.c_str()); }
    } else {
        cinder_js_menu_action(plugin, nav + "|" + id);   // navMenu keys actions by menu and id
    }
}

const char* intern(const std::string& s) {   // labels must outlive every menu
    static std::mutex mu;
    static std::set<std::string> strings;
    std::lock_guard<std::mutex> lk(mu);
    return strings.insert(s).first->c_str();
}

// ---- reads and calls into Phoenix, kept apart from C++ objects for __try
bool read_bytes(const void* p, void* out, size_t n) {
    __try { memcpy(out, p, n); return true; } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// (out, &label SmolStr (moved in), u64 captured by the click closure, flag byte passed through to the
// item template; 0 as for a plain item).
using item_new_t = uint8_t*(__fastcall*)(uint8_t* out, const uint8_t* label, u64 capture, u64 flag);
using push_t = void(__fastcall*)(void* vec, uint8_t* item);
using guild_item_new_t = uint8_t*(__fastcall*)(uint8_t* out, const char* id, size_t id_len, const uint8_t* label);

// The Vec {cap, ptr, len} the builder fills looks like one (a menu has tens of items, not thousands).
bool plausible_vec(void* vec) {
    const u64* v = (const u64*)vec;
    return vec && v[2] <= v[0] && v[0] < 4096 && (v[0] == 0 || v[1] > 0x10000);
}

// ---- user, channel and group DM menus (0x210-byte items)
void append_a(void* vec, const Ctx& c) {
    if (!plausible_vec(vec)) { vp_log("menus: %s: unexpected item list, no plugin items", c.nav); return; }
    const std::vector<Item>& items = items_for(c);
    for (const Item& it : items) {
        alignas(16) uint8_t buf[kItemA];
        memset(buf, 0, sizeof buf);
        uint8_t label[24] = {};
        label[0] = 24;   // SmolStr: &'static str (convert() sets the real label)
        const char* text = intern(it.label);
        *(const char**)(label + 8) = text;
        *(u64*)(label + 16) = strlen(text);
        ((item_new_t)g_fn[ITEM_NEW])(buf, label, c.a, 0);
        // A fresh item: plain (tag 2), id None, a click closure with a vtable.
        if (*(u64*)buf != 2 || buf[kAId] != 0xff || !*(u64*)(buf + kAVtable)) {
            g_failed_a = true;
            vp_log("menus: unexpected item layout, plugin items in user/channel menus off");
            return;   // the stock closure leaks once; better than pushing a bad item
        }
        MenuItem m;
        m.id = it.id.substr(0, 23);
        m.label = it.label;
        m.icon = it.icon;
        m.danger = it.danger;
        std::string plugin = it.plugin, id = it.id;
        std::function<void()> native = it.native;
        std::string nav = c.nav;
        m.action = [nav, plugin, id, native](uint64_t) { run_item(nav, plugin, id, native); };
        context_menu_convert_item(buf, m);
        ((push_t)g_fn[PUSH_A])(vec, buf);   // moves the item into the Vec
    }
}

template <int I>
u64 __fastcall build_hook(ARGS20) {
    Ctx saved = t_ctx;
    switch (I) {
    case USER_BUILD: t_ctx = Ctx{"user-context", a2, (a3 & 0xff) ? a4 : 0}; break;   // (out, user, Option<guild>)
    case CHAN_BUILD: t_ctx = Ctx{"channel-context", a2, 0}; break;                    // (out, channel, ...)
    case GDM_BUILD: t_ctx = Ctx{"gdm-context", a2, 0}; break;                         // (out, channel, ...)
    case GUILD_BUILD: t_ctx = Ctx{"guild-context", a3, 0}; break;                     // (out, cx, guild, ...)
    }
    u64 r = g_orig[I](PASS20);
    t_ctx = saved;
    return r;
}

// (out, Vec<item>*): the user menu's item list, inside the user builder.
u64 __fastcall user_collect_hook(ARGS20) {
    if (t_ctx.nav && !t_ctx.done && strcmp(t_ctx.nav, "user-context") == 0 && !g_failed_a && a2) {
        t_ctx.done = true;
        append_a((void*)a2, t_ctx);
    }
    return g_orig[USER_COLLECT](PASS20);
}

// (out, Vec<item>*): channel and group DM menus are finished inside their builders.
u64 __fastcall finish_a_hook(ARGS20) {
    // The user menu is finished after its builder returns (items go in via user_collect_hook);
    // finishes inside it are submenus (DM list: the mute submenu).
    if (t_ctx.nav && !t_ctx.done && strcmp(t_ctx.nav, "guild-context") != 0 &&
        strcmp(t_ctx.nav, "user-context") != 0 && !g_failed_a && a2) {
        t_ctx.done = true;   // submenus are finished later; ours go in the menu itself
        append_a((void*)a2, t_ctx);
    }
    return g_orig[FINISH_A](PASS20);
}

// ---- server menu (0x488-byte records, clicks by id)
std::mutex g_guild_mu;
struct GuildAction { std::string plugin, id; std::function<void()> native; };
std::map<std::string, GuildAction> g_guild_actions;   // our id -> what to run

void append_b(void* vec, const Ctx& c) {
    if (!plausible_vec(vec)) { vp_log("menus: %s: unexpected item list, no plugin items", c.nav); return; }
    const std::vector<Item>& items = items_for(c);
    size_t n = 0;
    for (const Item& it : items) {
        std::string id = std::string(kGuildPrefix) + std::to_string(n++) + ":" + it.plugin + ":" + it.id;
        uint8_t label[24] = {};
        label[0] = 24;   // SmolStr: &'static str
        const char* text = intern(it.label);
        *(const char**)(label + 8) = text;
        *(u64*)(label + 16) = strlen(text);
        alignas(16) uint8_t buf[kItemB];
        memset(buf, 0, sizeof buf);
        ((guild_item_new_t)g_fn[GUILD_ITEM_NEW])(buf, id.data(), id.size(), label);
        if (*(u64*)buf != ~0ull || buf[kBLabel] != 24) {
            g_failed_b = true;
            vp_log("menus: unexpected server menu record, plugin items in server menus off");
            return;
        }
        {
            std::lock_guard<std::mutex> lk(g_guild_mu);
            if (g_guild_actions.size() > 512) g_guild_actions.clear();
            g_guild_actions[id] = {it.plugin, it.id, it.native};
        }
        ((push_t)g_fn[PUSH_B])(vec, buf);
    }
}

u64 __fastcall guild_finish_hook(ARGS20) {
    if (t_ctx.nav && !t_ctx.done && strcmp(t_ctx.nav, "guild-context") == 0 && !g_failed_b && a2) {
        t_ctx.done = true;   // the "Move to" submenu is finished after the menu itself
        append_b((void*)a2, t_ctx);
    }
    return g_orig[GUILD_FINISH](PASS20);
}

// The dispatcher gets the clicked item's id as (ptr, len) in arguments 5 and 6 and returns what
// Phoenix should do; an unknown id falls through to "nothing".
u64 __fastcall guild_click_hook(ARGS20) {
    char id[256];
    size_t len = (size_t)a6;
    if (a5 && len > sizeof kGuildPrefix - 1 && len < sizeof id && read_bytes((const void*)a5, id, len) &&
        memcmp(id, kGuildPrefix, sizeof kGuildPrefix - 1) == 0) {
        id[len] = 0;
        GuildAction target;
        {
            std::lock_guard<std::mutex> lk(g_guild_mu);
            auto f = g_guild_actions.find(id);
            if (f != g_guild_actions.end()) target = f->second;
        }
        if (!target.plugin.empty()) {
            vp_log("menus: click %s (%s)", target.id.c_str(), target.plugin.c_str());
            run_item("guild-context", target.plugin, target.id, target.native);
        }
        // Let Phoenix finish the click as for an id it does not know: no action of its own, and the
        // value it returns for that (returning anything ourselves would mean one of its actions).
        static const char kUnknown[] = "cinder";
        return g_orig[GUILD_CLICK](a1, a2, a3, a4, (u64)kUnknown, sizeof kUnknown - 1, a7, a8, a9, a10, a11, a12, a13,
                                   a14, a15, a16, a17, a18, a19, a20);
    }
    return g_orig[GUILD_CLICK](PASS20);
}

// ---- install
uint8_t* resolve(Fn f, uint8_t* exe) {
    if (uint8_t* p = cinder_symbol_opt(kDef[f].name)) return p;
    uint8_t head[32];
    for (int k = 0; k < 32; k++) { unsigned v = 0; sscanf_s(kDef[f].head + 2 * k, "%2x", &v); head[k] = (uint8_t)v; }
    return memcmp(exe + kDef[f].rva, head, 32) == 0 ? exe + kDef[f].rva : nullptr;
}

// The two Vec::push copies share their head; tell them apart by the element size they multiply by
// (`imul rdi, r14, size` at +0x30).
bool push_stride_ok(const uint8_t* fn, uint32_t size) {
    const uint8_t want[3] = {0x49, 0x69, 0xfe};
    return memcmp(fn + 0x30, want, 3) == 0 && *(const uint32_t*)(fn + 0x33) == size;
}

bool hook(Fn f, void* detour) {
    MH_STATUS st = MH_CreateHook(g_fn[f], detour, (void**)&g_orig[f]);
    if (st == MH_OK) st = MH_EnableHook(g_fn[f]);
    if (st != MH_OK) vp_log("menus: hook %s: %s", kDef[f].name, MH_StatusToString(st));
    return st == MH_OK;
}

}  // namespace

void context_menu_add_nav_patch(const char* plugin, NavMenuPatch patch) {
    std::lock_guard<std::mutex> lk(g_native_mu);
    for (auto& e : g_native)   // start() runs again on each re-enable: keep one patch per plugin
        if (e.first == plugin) { e.second = std::move(patch); return; }
    g_native.emplace_back(plugin, std::move(patch));
}

bool nav_menus_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    int found = 0;
    for (int f = 0; f < kFns; f++) {
        g_fn[f] = resolve((Fn)f, exe);
        if (g_fn[f]) found++;
        else vp_log("menus: %s not found on this build", kDef[f].name);
    }
    bool a = g_fn[ITEM_NEW] && g_fn[PUSH_A] && g_fn[FINISH_A] && push_stride_ok(g_fn[PUSH_A], kItemA);
    bool b = g_fn[GUILD_BUILD] && g_fn[GUILD_FINISH] && g_fn[GUILD_CLICK] && g_fn[GUILD_ITEM_NEW] && g_fn[PUSH_B] &&
             push_stride_ok(g_fn[PUSH_B], kItemB);
    int menus = 0;
    if (a && hook(FINISH_A, (void*)&finish_a_hook)) {
        if (g_fn[USER_BUILD] && g_fn[USER_COLLECT] && hook(USER_COLLECT, (void*)&user_collect_hook) &&
            hook(USER_BUILD, (void*)&build_hook<USER_BUILD>))
            menus++;
        if (g_fn[CHAN_BUILD] && hook(CHAN_BUILD, (void*)&build_hook<CHAN_BUILD>)) menus++;
        if (g_fn[GDM_BUILD] && hook(GDM_BUILD, (void*)&build_hook<GDM_BUILD>)) menus++;
    }
    if (b && hook(GUILD_CLICK, (void*)&guild_click_hook) && hook(GUILD_FINISH, (void*)&guild_finish_hook) &&
        hook(GUILD_BUILD, (void*)&build_hook<GUILD_BUILD>))
        menus++;
    vp_log("menus: %d of 4 menus take plugin items (%d of %d functions found)", menus, found, (int)kFns);
    return menus > 0;
}
