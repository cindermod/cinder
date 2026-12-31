// Plugin items in Phoenix's user, channel, group DM and server context menus and in the emoji
// picker's menu (Vencord navIds "user-context", "channel-context", "gdm-context", "guild-context",
// "expression-picker") and the role menu ("dev-context", for roles). See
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
// dispatcher hook runs them. 2.0.101989 makes an emoji picker menu of the same records, with a
// click closure of its own (emoji_open_hook, emoji_click_hook).
//
// 2.0.101652 grew the items (0x218, server records 0x498), inlined both Vec::push functions into
// the builders and calls the item constructor without the old (out, label, u64) wrapper. There
// Cinder pushes as the builders do (the list's grow_one when full, then a move), calls the
// constructor with the u64 as its fifth argument, and proves each item it makes by reading back
// its label and the u64 in its closure before using it. Off the baseline every item is read back
// so, whichever functions the build has. The emoji menu's chain items grew too (0xe0 to 0xe8); their
// layout is read from the code and each item checked (append_chain).
//
// 2.0.102221 (Linux) moved every part of all three (0x270, 0x500 and 0x130 bytes). From there on the map
// has their offsets (core/menu_layout.h); a size without them turns that kind of menu off.
//
// Adding only: hiding stock items would need their drop glue, which is not known. The menus are
// rebuilt a few times while open, so the plugins' answer is cached for half a second.
#include "core/features.h"
#include "core/symbols.h"
#include "core/context_menu.h"
#include "core/menu_items.h"
#include "core/menu_layout.h"
#include "core/utf8_text.h"
#include "ui/tooltip.h"
#include "json.hpp"
#include <windows.h>
#include "core/seh.h"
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

#include "core/log.h"
#include "core/hook_batch.h"
void* modal_key_new();   // ui/modal.cpp
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn);   // ui/modal.cpp
bool modal_run_ui_or(std::function<void(const void* ws, void* app, void* window)> fn, std::function<void()> late);   // ui/modal.cpp
bool modal_ready();   // ui/modal.cpp
void open_link_later(const std::string& url);   // core/js.cpp
bool nav_open_user_profile(uint64_t user, uint64_t guild, uint64_t channel);   // below
bool nav_user_profile_ready();   // below
bool cinder_plugin_enabled(const char* name, bool fallback);   // core/plugins.cpp
std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b);   // core/js.cpp
void cinder_js_menu_action(const std::string& plugin, const std::string& id);
bool cinder_js_menu_action_current(const std::string& plugin, const std::string& id);

namespace {
using u64 = uint64_t;
// Twenty pass-through arguments: the builders take stack arguments (and use __chkstk prologues), so
// a narrower wrapper would hand them garbage.
#define ARGS20 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, \
               u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, u64 a17, u64 a18, u64 a19, u64 a20
#define PASS20 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20
// What a hooked function returns, handed back as is. Win64 returns in rax only. SysV x86-64 (Linux)
// may return a pair of words in rax:rdx, so there the hooks return both: code run after the original
// (the plugins' items) would otherwise clobber an rdx its caller reads.
#if defined(__linux__)
struct R20 { u64 rax, rdx; };
#else
using R20 = u64;
#endif
using fn20 = R20(__fastcall*)(ARGS20);

enum Fn { USER_BUILD, CHAN_BUILD, GDM_BUILD, FINISH_A, GUILD_BUILD, GUILD_FINISH, GUILD_CLICK,
          ITEM_NEW, PUSH_A, GUILD_ITEM_NEW, PUSH_B, USER_COLLECT, EMOJI_BUILD, CHAIN_ITEM_NEW, CHAIN_ICON,
          CHAIN_SET_CLICK, CHAIN_PUSH, RC_ALLOC, ROLE_ITEM, ROLE_OPEN, PROFILE_ACTIONS, PROFILE_OPEN, SEARCH_BUILD,
          GROW_A, GROW_B, ITEM_INNER, KIND_BUILD, USER_BUILD_GUILD, USER_BUILD_MEMBERS, EMOJI_OPEN, EMOJI_CLICK, kFns };
// Symbol names (vp-symbols.json), indexed by Fn.
const char* const kDef[kFns] = {
    "menu_user_build", "menu_channel_build", "menu_gdm_build", "menu_finish", "menu_guild_build",
    "menu_guild_finish", "menu_guild_click", "menu_item_new_u64", "menu_items_push", "menu_guild_item_new",
    "menu_guild_items_push", "menu_user_collect", "menu_emoji_build", "menu_chain_item_new",
    "menu_chain_icon", "menu_chain_set_click", "menu_chain_push", "rc_alloc", "menu_role_item",
    "menu_role_open",
    // (out Vec<MenuItem>, user, Option<GuildId> tag, id, ...): a profile's "..." menu (Share Profile,
    // Copy User Info; on others: View Full Profile, Report)
    "menu_profile_actions_build",
    // (a1, &request, a2, a3) with the click's three arguments: the user menu's "Profile" item (its
    // overlay variant, 0x145bae0) opens Phoenix's full profile through this
    "user_profile_open",
    // (out Vec<MenuItem>, &message, ...): a search result's menu (Pin, Mark Unread, Copy Message Link,
    // Delete, Copy Message ID, Copy Author ID); called by the result's right-click handler 0xa05940
    "menu_search_result_build",
    // RawVec::grow_one(&vec) of the user/channel item list and of the server menu's record list:
    // where the builders push inline (2.0.101652), Cinder pushes with these
    "menu_items_grow", "menu_guild_items_grow",
    // (out, &label, flag, flag, u64 on the stack): the constructor menu_item_new_u64 wraps, called
    // directly where there is no wrapper (2.0.101652)
    "menu_item_new_inner",
    // 2.0.101989 builds the user menu from a list of item kinds. The per-kind builder collects its
    // submenus with menu_user_collect, so plugin items go in only outside it (t_kind_depth). Besides
    // menu_user_build two builders loop over the kinds themselves, (out, user, guild, ...): the one
    // menu_user_build is registered with, and the guild settings members page's.
    "menu_user_kind_build", "menu_user_build_guild", "menu_user_build_members",
    // 2.0.101989 has a second emoji picker menu, made of the server menu's records: the function that opens it,
    // (out, window, &{Vec<record>, ...}), and its click closure, (self, &id SmolStr, ...)
    "menu_emoji_open", "menu_emoji_click",
};
uint8_t* g_fn[kFns];
fn20 g_orig[kFns];

// Item sizes: read from the Vec::push each kind of menu uses (its `imul reg, reg, size`), so a
// build whose items grew (2.0.101652's message menu items did, 0x210 to 0x218) still pushes whole
// items. 0x210 and 0x488 on 2.0.101321. The buffers below hold up to kItemMax. Where the parts are goes
// with the size: g_a and g_b (core/menu_layout.h), set where the size is learned.
size_t g_item_a = 0x210, g_item_b = 0x488;
constexpr size_t kItemMax = kMenuItemMax;
constexpr size_t kAVtable = 0x18, kAData = 0x10;
MenuItemLayout g_a;
MenuRecordLayout g_b;
int64_t menu_field(const char* name) { return cinder_field_opt(name, -1); }
const char kGuildPrefix[] = "cinder:";

bool g_failed_a = false, g_failed_b = false;   // a layout surprise turns that kind of menu off
bool g_inline_a = false, g_inline_b = false;   // no push function: Cinder pushes (push_item)
bool g_inner = false;                          // no wrapper: the constructor itself (new_item_a)
bool g_check = false;                          // off the baseline: read back every item made
bool g_ok_a = false;                           // user/channel items can be made and pushed (install)

// ---- which menu is being built (per UI thread)
struct Ctx { const char* nav = nullptr; u64 a = 0, b = 0; bool done = false; };
thread_local Ctx t_ctx;

// ---- the plugins' items, cached per menu target
// phoenix: a "phoenixAction" (JSON) run natively in the click, instead of the plugin's JS action.
// disabled: greyed out with Phoenix's own flag where it is known; never runs either way.
struct Item { std::string plugin, id, label, icon; bool danger = false; std::function<void()> native; std::string phoenix;
              bool disabled = false; };

std::mutex g_native_mu;
std::vector<std::pair<std::string, NavMenuPatch>> g_native;   // native plugins' patches
struct Cache { std::string key; ULONGLONG at = 0; std::vector<Item> items; };
thread_local Cache t_cache;

bool profile_opens();   // below

const std::vector<Item>& items_for(const Ctx& c) {
    std::string key = std::string(c.nav) + ":" + std::to_string(c.a) + ":" + std::to_string(c.b);
    ULONGLONG now = GetTickCount64();
    if (t_cache.key == key && now - t_cache.at < 500) return t_cache.items;
    t_cache = Cache{key, now, {}};
    // A value of the wrong type reads as missing (core/menu_items.h); a phoenixAction that can't do
    // anything greys its item out, and the items around it stay as they are.
    for (MenuJsonItem& m : menu_json_nav_items(cinder_js_nav_menu(c.nav, c.a, c.b))) {
        Item item;
        item.plugin = std::move(m.plugin);
        item.id = std::move(m.id);
        item.label = std::move(m.label);
        item.icon = std::move(m.icon);
        item.danger = m.danger;
        item.disabled = m.disabled;
        item.phoenix = std::move(m.phoenix);
        if (!item.phoenix.empty() && !item.disabled && !profile_opens()) item.disabled = true;
        t_cache.items.push_back(std::move(item));
    }
    std::vector<std::pair<std::string, NavMenuPatch>> native;
    { std::lock_guard<std::mutex> lk(g_native_mu); native = g_native; }
    for (const auto& [plugin, patch] : native) {
        if (!cinder_plugin_enabled(plugin.c_str(), false)) continue;
        std::vector<MenuItem> add;
        try { patch(c.nav, c.a, c.b, add); }
        catch (...) {
#ifdef __linux__
            cinder_exception_stopped(__builtin_return_address(0));   // a panic of Phoenix's
#endif
            vp_log("menus: patch of %s threw", plugin.c_str());
            continue;
        }
        for (MenuItem& m : add) {
            Item item{plugin, m.id, m.label, m.icon, m.danger, nullptr};
            item.disabled = m.disabled;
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
        catch (...) {
#ifdef __linux__
            cinder_exception_stopped(__builtin_return_address(0));   // a panic of Phoenix's
#endif
            vp_log("menus: %s of %s threw", id.c_str(), plugin.c_str());
        }
    } else {
        cinder_js_menu_action(plugin, nav + "|" + id);   // navMenu keys actions by menu and id
    }
}

// Phoenix actions a JS menu item can ask for (its phoenixAction), run in the click itself because
// they need the click closure's arguments:
//   {type: "openUserProfile", userId, guildId?, channelId?}: Phoenix's profile for that user, as the
//   user menu's "Profile" item opens it (with a server, that server's profile).

// The request the "Profile" item hands over (seen live on 2.0.101321): kind 2 (a user's profile),
// Option<GuildId>, Option<ChannelId>, the analytics location as a &'static [&str] (the member
// list's is ["member list", "guild channel user menu", "context menu"]), the user, a flag.
// Phoenix's request is an enum of 0x68 bytes, `rest` being what only its larger kinds use. Kind 2 is the same on
// 2.0.101321, 101652, 101989, 102086 and 102113; the patcher checks it (_check_profile_request, for
// Linux scanner/src/finders/opens.rs: the same on 2.0.101686, 2.0.101989 and 2.0.102204).
struct RustStr { const char* ptr; size_t len; };
struct ProfileRequest { u64 kind, has_guild, guild, has_channel, channel; const RustStr* from; size_t from_len; u64 user; uint8_t flag; uint8_t pad[7]; u64 rest[4]; };
static_assert(offsetof(ProfileRequest, user) == 0x38 && offsetof(ProfileRequest, rest) == 0x48 && sizeof(ProfileRequest) == 0x68);
const char kFromText[] = "user profile overflow menu";   // Phoenix's own name for that menu
const RustStr kProfileFrom[] = {{kFromText, sizeof kFromText - 1}};
// guild and channel: 0 for none. from_menu: whether Phoenix's name for its own profile menu goes along;
// else no location at all (an empty slice), as from Phoenix's callers that have none.
ProfileRequest profile_request(u64 user, u64 guild, u64 channel, bool from_menu) {
    return {2, guild != 0, guild, channel != 0, channel, from_menu ? kProfileFrom : (const RustStr*)alignof(RustStr), from_menu, user, 0, {}, {}};
}

// How many bytes of the request user_profile_open copies: `mov ecx, N` + `rep movsq` (N qwords), or
// `push N; pop rcx` + `rep movsb` (2.0.101321). -1: not found.
int profile_request_bytes(const uint8_t* code, size_t size) {
    for (size_t i = 0; i + 5 <= size; i++) {
        uint32_t n;
        size_t after;
        uint8_t op;
        if (code[i] == 0xB9) { memcpy(&n, code + i + 1, 4); after = i + 5; op = 0xA5; }
        else if (code[i] == 0x6A && code[i + 2] == 0x59) { n = code[i + 1]; after = i + 3; op = 0xA4; }
        else continue;
        for (size_t j = after; j + 3 <= size && j < after + 12; j++) {
            if (op == 0xA5 && code[j] == 0xF3 && code[j + 1] == 0x48 && code[j + 2] == op) return n < 0x1000 ? (int)n * 8 : -1;
            if (op == 0xA4 && code[j] == 0xF3 && code[j + 1] == op) return (int)n;
        }
    }
    return -1;
}
// Whether this build's opener is there and takes Cinder's request (logged once when it doesn't).
bool profile_request_fits() {
    static int fits = -1;
    if (fits >= 0) return fits == 1;
    if (!g_fn[PROFILE_OPEN]) return false;
    uint8_t code[0x80];
    int n = -1;
    SEH_TRY { memcpy(code, g_fn[PROFILE_OPEN], sizeof code); n = 0; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { n = -1; }
    if (n == 0) n = profile_request_bytes(code, sizeof code);
    fits = n == (int)sizeof(ProfileRequest);
    if (!fits)
        vp_log("menus: Phoenix's profile request is %d bytes on this build, not Cinder's %d: opening profiles is off",
               n, (int)sizeof(ProfileRequest));
    return fits == 1;
}
// Whether a menu item's profile can be opened. On Linux it goes through the UI thread's queue, not the click.
bool profile_opens() {
#if defined(__linux__)
    return nav_user_profile_ready();
#else
    return profile_request_fits();
#endif
}
// Whether a phoenixAction can do something here; its item is greyed out otherwise. On Windows a profile needs a
// server and a channel in it: what Phoenix wants to have in a request without them isn't known for certain there.
bool phoenix_action_ready(const nlohmann::json& j) {
    return menu_phoenix_action_wellformed(j) && profile_opens();
}

void run_phoenix_action(const std::string& plugin, const std::string& key, const std::string& json) {
    if (!cinder_js_menu_action_current(plugin, key)) return;
    nlohmann::json j = nlohmann::json::parse(json, nullptr, false);
    std::string type = menu_json_str(j, "type");
#if !defined(__linux__)
    void* args[3] = {};
    if (!context_menu_click_args(args)) { vp_log("menus: %s: %s outside a click", plugin.c_str(), type.c_str()); return; }
#endif
    if (type == "openUserProfile") {
        if (!phoenix_action_ready(j)) return;
        u64 user = menu_json_id(j, "userId"), guild = menu_json_id(j, "guildId"), channel = menu_json_id(j, "channelId");
        vp_log("menus: %s opens a profile%s", plugin.c_str(), guild ? " in a server" : "");
#if defined(__linux__)
        nav_open_user_profile(user, guild, channel);
#else
        ProfileRequest req = profile_request(user, guild, channel, true);
        ((void(__fastcall*)(void*, ProfileRequest*, void*, void*))g_fn[PROFILE_OPEN])(args[0], &req, args[1], args[2]);
#endif
        return;
    }
    vp_log("menus: %s: unknown phoenixAction %s", plugin.c_str(), type.c_str());
}

const char* intern(const std::string& s) {   // labels must outlive every menu
    static std::mutex mu;
    static std::set<std::string> strings;
    std::lock_guard<std::mutex> lk(mu);
    return strings.insert(s).first->c_str();
}

// ---- reads and calls into Phoenix, kept apart from C++ objects for SEH_TRY
bool read_bytes(const void* p, void* out, size_t n) {
    SEH_TRY { memcpy(out, p, n); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// (out, &label SmolStr (moved in), u64 captured by the click closure, flag byte passed through to the
// item template; 0 as for a plain item).
using item_new_t = uint8_t*(__fastcall*)(uint8_t* out, const uint8_t* label, u64 capture, u64 flag);
using push_t = void(__fastcall*)(void* vec, uint8_t* item);
using guild_item_new_t = uint8_t*(__fastcall*)(uint8_t* out, const char* id, size_t id_len, const uint8_t* label);
using item_new5_t = uint8_t*(__fastcall*)(uint8_t* out, const uint8_t* label, u64 flag_a, u64 flag_b, u64 capture);
using grow_t = void(__fastcall*)(void* vec);

// The Vec {cap, ptr, len} the builder fills looks like one (a menu has tens of items, not thousands).
bool plausible_vec(void* vec) {
    u64 v[3];   // a builder whose arguments moved may hand us something that is no pointer
    return vec && read_bytes(vec, v, sizeof v) && v[2] <= v[0] && v[0] < 4096 && (v[0] == 0 || v[1] > 0x10000);
}

// Moves an item onto a builder's Vec {cap, ptr, len}: with Phoenix's push function, or where the
// builders push inline, as they do (grow_one when full, then the item's bytes, len + 1).
void push_item(void* vec, uint8_t* item, Fn push, Fn grow, bool inline_push, size_t size) {
    if (!inline_push) {
        ((push_t)g_fn[push])(vec, item);
        return;
    }
    u64* v = (u64*)vec;
    if (v[2] == v[0]) ((grow_t)g_fn[grow])(vec);
    memcpy((uint8_t*)v[1] + v[2] * size, item, size);
    v[2]++;
}

// A fresh user/channel menu item in buf, labelled `text`, its click capturing `capture`; false (and
// those menus off) if it is not as expected. The stock closure leaks once then: better than pushing
// a bad item.
bool new_item_a(uint8_t* buf, const char* text, u64 capture, const char* what) {
    uint8_t label[24] = {};
    label[0] = 24;   // SmolStr: &'static str (convert() sets the real label)
    *(const char**)(label + 8) = text;
    *(u64*)(label + 16) = strlen(text);
    if (g_inner) ((item_new5_t)g_fn[ITEM_INNER])(buf, label, 0, 0, capture);
    else ((item_new_t)g_fn[ITEM_NEW])(buf, label, capture, 0);
    // A fresh item: plain (tag 2), id None, a click closure with a vtable.
    bool ok = *(u64*)buf == 2 && buf[g_a.id] == 0xff && *(u64*)(buf + kAVtable) && menu_fresh_item_fits(buf, g_a);
    if (ok && g_check) {
        // Not the baseline: our label where the item keeps it, and the u64 in the closure's RcBox
        // {strong, weak, value}. Then the label and id offsets hold for converting it.
        u64 rc = *(u64*)(buf + kAData), v = ~capture;
        ok = buf[g_a.label] == 24 && *(const char**)(buf + g_a.label + 8) == text && rc > 0x10000 &&
             read_bytes((const void*)(rc + 0x10), &v, sizeof v) && v == capture &&
             context_menu_adopt_layout(g_a.label, g_a.id, buf, g_item_a);
    }
    // Unconverted, the item would keep Phoenix's click (with a real user or channel id).
    ok = ok && context_menu_layout_known();
    if (!ok) {
        g_failed_a = true;
        vp_log("menus: unexpected item layout, plugin items in %s off", what);
    }
    return ok;
}

// ---- user, channel and group DM menus (0x210-byte items)
void append_a(void* vec, const Ctx& c) {
    if (!plausible_vec(vec)) { vp_log("menus: %s: unexpected item list, no plugin items", c.nav); return; }
    const std::vector<Item>& items = items_for(c);
    for (const Item& it : items) {
        alignas(16) uint8_t buf[kItemMax];
        memset(buf, 0, sizeof buf);
        if (!new_item_a(buf, intern(it.label), c.a, "user/channel menus")) return;
        MenuItem m;
        m.id = utf8_cut(it.id, 23);
        m.label = it.label;
        m.icon = it.icon;
        m.danger = it.danger;
        m.disabled = it.disabled;   // convert() sets Phoenix's flag and leaves the click empty
        std::string plugin = it.plugin, id = it.id;
        std::function<void()> native = it.native;
        std::string nav = c.nav, phoenix = it.phoenix;
        if (!it.disabled)
            m.action = [nav, plugin, id, native, phoenix](uint64_t) {
                if (!phoenix.empty()) run_phoenix_action(plugin, nav + "|" + id, phoenix);
                else run_item(nav, plugin, id, native);
            };
        context_menu_convert_item(buf, m);
        push_item(vec, buf, PUSH_A, GROW_A, g_inline_a, g_item_a);   // moves the item into the Vec
    }
}

// ---- menus opened by plugins (ContextMenuApi.openContextMenu)
// Phoenix's hook table (the one modals use, ui/modal.cpp) has the context menu opener at +0x6c8:
// open(&WeakEntity<Workspace>, SmolStr* key, f32 x, f32 y, Vec<item>* items, App*); the role
// menu (role_open) is one caller, with the key "pb-role-menu-<id>". Key and items are moved in.
// The items are the user menu's (0x210 bytes; 0x218 on 2.0.101652), made by append_a from the
// plugin's menu (nav "cinder-open:<n>", which the JS side serves); it runs on the UI thread between
// frames. The opener is the same code on 2.0.101321 and 2.0.101652 (items from the 5th argument,
// App from the 6th); off the baseline it is taken from the symbol map only, and only if it starts so.
// Linux (2.0.101686, 2.0.101989, 2.0.102204): the same slot's function (cinder-scan proves it through the role
// menu), its arguments in the SysV order: open(rdi ws, rsi key, rdx items, rcx App*, xmm0 x, xmm1 y).
#if defined(__linux__)
// sub rsp, 0x48; lea r8, [rsp+8]; movss [r8], xmm0; movss [r8+4], xmm1; mov r9, [rsi+0x10]
constexpr uint8_t kOpenCtxHead[] = {0x48, 0x83, 0xec, 0x48, 0x4c, 0x8d, 0x44, 0x24, 0x08, 0xf3, 0x41, 0x0f, 0x11, 0x00,
                                    0xf3, 0x41, 0x0f, 0x11, 0x48, 0x04, 0x4c, 0x8b, 0x4e, 0x10};
void open_ctx(void* fn, const void* ws, void* key, float x, float y, void* items, void* app) {
    ((void (*)(const void*, void*, void*, void*, float, float))fn)(ws, key, items, app, x, y);
}
#else
constexpr uintptr_t kHooksRva = 0x1c6d73d8, kOpenCtxSlot = 0x6c8, kOpenCtxRva = 0x649b810;
// sub rsp, 0x68; mov rax, [rsp+0x98]; mov r9, [rsp+0x90]
constexpr uint8_t kOpenCtxHead[] = {0x48, 0x83, 0xec, 0x68, 0x48, 0x8b, 0x84, 0x24, 0x98, 0x00, 0x00, 0x00,
                                    0x4c, 0x8b, 0x8c, 0x24, 0x90, 0x00, 0x00, 0x00};
void open_ctx(void* fn, const void* ws, void* key, float x, float y, void* items, void* app) {
    ((void(__fastcall*)(const void*, void*, float, float, void*, void*))fn)(ws, key, x, y, items, app);
}
#endif
using smol_new_t = void(__fastcall*)(void* out, const char* p, size_t n);

// The opener on this build, from the symbol map and (off the baseline) only if it starts as known;
// nullptr, said once, when there is none.
void* find_open_ctx() {
    uint8_t* exe = cinder_exe_base();
    void* fn = cinder_symbol_opt("context_menu_open");   // pattern, confirmed in the hook table
    uint8_t head[sizeof kOpenCtxHead];
    if (fn && !cinder_is_baseline() && (!read_bytes(fn, head, sizeof head) || memcmp(head, kOpenCtxHead, sizeof head) != 0)) {
        vp_log("menus: the context menu opener does not start as on the known builds, openContextMenu off");
        return nullptr;
    }
    if (fn) { vp_log("menus: plugins' own menus: ready (opener +%#llx)", (unsigned long long)((uint8_t*)fn - exe)); return fn; }
#if !defined(__linux__)
    if (cinder_is_baseline()) {
        fn = *(void**)(exe + kHooksRva + kOpenCtxSlot);
        if (fn == exe + kOpenCtxRva) return fn;
        vp_log("menus: the context menu opener is not as expected, openContextMenu off");
        return nullptr;
    }
#endif
    vp_log("menus: no context menu opener on this build, openContextMenu off");
    return nullptr;
}
void* open_ctx_fn() {
    static void* const fn = find_open_ctx();
    return fn;
}

}  // namespace

bool nav_menu_open(const std::string& nav, float x, float y) {
    // The same items as the user menu's, so whatever makes and pushes those (the wrapper and push
    // function on 2.0.101321; the constructor and Cinder's push on 2.0.101652, each item read back).
    if (!g_ok_a || g_failed_a || !open_ctx_fn()) return false;
    return modal_run_ui([nav, x, y](const void* ws, void* app, void*) {
        if (g_failed_a) { vp_log("menus: user menu items are off, openContextMenu off"); return; }
        alignas(8) u64 items[3] = {0, 0x10, 0};   // an empty Vec (dangling pointer; push allocates)
        append_a(items, Ctx{intern(nav), 0, 0});
        if (!items[2]) { vp_log("menus: %s has no items", nav.c_str()); return; }
        auto smol_new = (smol_new_t)modal_key_new();   // the SmolStr constructor modal keys use
        if (!smol_new) { vp_log("menus: no SmolStr constructor, openContextMenu off"); return; }
        alignas(8) uint8_t key[0x18];
        std::string k = "cinder-" + nav;
        smol_new(key, k.data(), k.size());
        open_ctx(open_ctx_fn(), ws, key, x, y, items, app);
    });
}

namespace {

bool snowflake(u64 v) { return menu_is_id(v); }
// Linux finds the builders by their strings and shape: a menu whose arguments aren't ids gets no plugin items.
#if defined(__linux__)
constexpr bool kCheckIds = true;
#else
constexpr bool kCheckIds = false;
#endif

template <int I>
R20 __fastcall build_hook(ARGS20) {
    // t_ctx is put back however the builder returns (as kind_build_hook's depth): a menu built
    // inside this one (a submenu) must not leave its context behind.
    struct Restore { Ctx saved; ~Restore() { t_ctx = saved; } } restore{t_ctx};
    switch (I) {
    case USER_BUILD:                                                                  // (out, user, Option<guild>)
        t_ctx = !kCheckIds || menu_ids_ok(a2, a3, a4) ? Ctx{"user-context", a2, (a3 & 0xff) ? a4 : 0} : Ctx{};
        break;
    case USER_BUILD_GUILD:                                                            // (out, user, guild, ...)
    case USER_BUILD_MEMBERS:   // found by shape on 2.0.101989 only: no menu unless a2 is a user id
        t_ctx = snowflake(a2) ? Ctx{"user-context", a2, snowflake(a3) ? a3 : 0} : Ctx{};
        break;
    case CHAN_BUILD: t_ctx = !kCheckIds || snowflake(a2) ? Ctx{"channel-context", a2, 0} : Ctx{}; break;   // (out, channel, ...)
    case GDM_BUILD: t_ctx = !kCheckIds || snowflake(a2) ? Ctx{"gdm-context", a2, 0} : Ctx{}; break;        // (out, channel, ...)
    case GUILD_BUILD: t_ctx = !kCheckIds || snowflake(a3) ? Ctx{"guild-context", a3, 0} : Ctx{}; break;    // (out, cx, guild, ...)
    }
    bool menu = t_ctx.nav != nullptr;
    R20 r = g_orig[I](PASS20);
    if (menu) tooltip_note_menu();   // a menu is open: no hover tooltips over it
    return r;
}

// (out Vec<MenuItem>, user, Option<GuildId>, ...): the profile "..." menu returns its finished list.
R20 __fastcall profile_actions_hook(ARGS20) {
    R20 r = g_orig[PROFILE_ACTIONS](PASS20);
    if (kCheckIds && !menu_ids_ok(a2, a3, a4)) return r;
    if (!g_failed_a && a1) append_a((void*)a1, Ctx{"user-profile-actions", a2, (a3 & 0xff) ? a4 : 0});
    return r;
}

// Depth of the user menu's per-kind builder (2.0.101989): its submenus are collected inside it.
thread_local int t_kind_depth = 0;

R20 __fastcall kind_build_hook(ARGS20) {
    struct Depth { Depth() { t_kind_depth++; } ~Depth() { t_kind_depth--; } } depth;
    return g_orig[KIND_BUILD](PASS20);
}

// (out, Vec<item>*): the user menu's item list, inside the user builder (not a submenu's).
R20 __fastcall user_collect_hook(ARGS20) {
    if (t_ctx.nav && !t_ctx.done && t_kind_depth == 0 && strcmp(t_ctx.nav, "user-context") == 0 && !g_failed_a && a2) {
        t_ctx.done = true;
        append_a((void*)a2, t_ctx);
    }
    return g_orig[USER_COLLECT](PASS20);
}

// ---- search results (FullSearchContext): the message menu's plugin items in a result's menu
u64 read_u64_guarded(u64 p) {
    SEH_TRY { return *(const u64*)p; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

void append_message_items(void* vec, u64 message) {
    if (!plausible_vec(vec)) { vp_log("menus: search result: unexpected item list, no plugin items"); return; }
    for (const MenuItem& src : context_menu_message_items(message)) {
        alignas(16) uint8_t buf[kItemMax];
        memset(buf, 0, sizeof buf);
        if (!new_item_a(buf, intern(src.label), message, "menus")) return;
        MenuItem m = src;
        auto action = src.action;
        m.action = [action, message](uint64_t) { if (action) action(message); };
        context_menu_convert_item(buf, m);
        push_item(vec, buf, PUSH_A, GROW_A, g_inline_a, g_item_a);
    }
}

R20 __fastcall search_build_hook(ARGS20) {
    R20 r = g_orig[SEARCH_BUILD](PASS20);
    if (!g_failed_a && a1 && a2 && cinder_plugin_enabled("FullSearchContext", false)) {
        // The result's message: its id at +0x1e8, then its channel's (checked as a second snowflake).
        u64 message = read_u64_guarded(a2 + 0x1e8), channel = read_u64_guarded(a2 + 0x1f0);
        auto snowflake = [](u64 v) { return v > (1ull << 50) && v < (1ull << 62); };
        if (snowflake(message) && snowflake(channel)) {
            append_a((void*)a1, Ctx{"search-result", message, channel});   // items for this menu only
            append_message_items((void*)a1, message);
        }
        else vp_log("menus: search result: message not found, no plugin items");
    }
    return r;
}

// (out, Vec<item>*): channel and group DM menus are finished inside their builders.
R20 __fastcall finish_a_hook(ARGS20) {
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
// On Linux (2.0.101686, 2.0.101989) the same: 0x4b0-byte records with the id at +0x1a0, the label at
// +0x1b8 and the disabled flag at +0x49e; the builder is (out, cx, guild, ...), the record
// constructor (out, id, len, &label), the finisher (out, &Vec), and the dispatcher gets the id in
// its fifth and sixth arguments (r8, r9).
// A record's disabled flag ("Mark As Read" with nothing unread stores !unread there): +0x476 of
// 0x488 on 2.0.101321 (0x7403d7f), +0x486 of 0x498 on 2.0.101652 (0x102304c9), +0x49e of 0x4b0 on
// 2.0.101989 (0x122ef483; `xor al, 1; mov [rdx + 0x49e], al` before the 0x4b0-byte copy, as at the
// three such sites on 2.0.101652).
// A record's icon (u16, 0xffff none), where the emoji picker's builder stores it, for the server menu's too:
// +0x496 of 0x4b0. Since 2.0.102221 the map says where, and the picker's copy items have it in a second place too.
std::mutex g_guild_mu;
struct GuildAction { std::string nav, plugin, id; std::function<void()> native; };
std::map<std::string, GuildAction> g_guild_actions;   // our id -> what to run
constexpr size_t kGuildActionLimit = 512;
using GuildRows = std::vector<std::pair<std::string, GuildAction>>;

// Expire older menus between batches. Doing it halfway through a long menu
// would discard the first few actions that the user is about to click.
void publish_guild_actions(GuildRows& rows) {
    std::lock_guard<std::mutex> lk(g_guild_mu);
    if (g_guild_actions.size() + rows.size() > kGuildActionLimit) g_guild_actions.clear();
    for (auto& row : rows) {
        if (row.second.nav.empty()) g_guild_actions.erase(row.first);   // disabled
        else g_guild_actions[std::move(row.first)] = std::move(row.second);
    }
}

void append_b(void* vec, const Ctx& c) {
    if (!plausible_vec(vec)) { vp_log("menus: %s: unexpected item list, no plugin items", c.nav); return; }
    const std::vector<Item>& items = items_for(c);
    size_t n = 0;
    const bool emoji = strcmp(c.nav, "expression-picker") == 0;
    GuildRows rows;
    for (const Item& it : items) {
        if (rows.size() == kGuildActionLimit) break;
        std::string id = std::string(kGuildPrefix) + (emoji ? "e" : "") + std::to_string(n++) + ":" + it.plugin + ":" + it.id;
        uint8_t label[24] = {};
        label[0] = 24;   // SmolStr: &'static str
        const char* text = intern(it.label);
        *(const char**)(label + 8) = text;
        *(u64*)(label + 16) = strlen(text);
        alignas(16) uint8_t buf[kItemMax];
        memset(buf, 0, sizeof buf);
        ((guild_item_new_t)g_fn[GUILD_ITEM_NEW])(buf, id.data(), id.size(), label);
        // Off the baseline the label is read back too.
        if (*(u64*)buf != ~0ull || buf[g_b.label] != 24 || (g_check && *(const char**)(buf + g_b.label + 8) != text)) {
            g_failed_b = true;
            vp_log("menus: unexpected server menu record, plugin items made of them off");
            break;
        }
        // A phoenixAction isn't run from this menu (Cinder has no click arguments for it here): greyed out.
        if (it.disabled || !it.phoenix.empty()) {
            // Phoenix's flag (as on its "Mark As Read"); a click on the id finds no action either way.
            buf[g_b.disabled] = 1;
            rows.emplace_back(std::move(id), GuildAction{});
        } else {
            rows.emplace_back(std::move(id), GuildAction{c.nav, it.plugin, it.id, it.native});
        }
        if (int icon = it.icon.empty() ? -1 : phoenix_icon(it.icon); icon >= 0) {
            // The same constructor makes the server menu's records and the picker's: "none" is what it leaves there.
            for (size_t ki : {g_b.icon, g_b.icon_2})
                if (ki && *(uint16_t*)(buf + ki) == 0xffff) *(uint16_t*)(buf + ki) = (uint16_t)icon;
        }
        if (it.danger && g_b.danger && !buf[g_b.danger]) buf[g_b.danger] = 2;   // as Phoenix's "Leave Server"
        push_item(vec, buf, PUSH_B, GROW_B, g_inline_b, g_item_b);
    }
    publish_guild_actions(rows);
}

R20 __fastcall guild_finish_hook(ARGS20) {
    if (t_ctx.nav && !t_ctx.done && strcmp(t_ctx.nav, "guild-context") == 0 && !g_failed_b && a2) {
        t_ctx.done = true;   // the "Move to" submenu is finished after the menu itself
        append_b((void*)a2, t_ctx);
    }
    return g_orig[GUILD_FINISH](PASS20);
}

// Runs the item with this id if it is one of ours ("cinder:" and more); false if it is not.
bool run_record(const char* ptr, size_t len) {
    char id[256];
    if (!ptr || len <= sizeof kGuildPrefix - 1 || len >= sizeof id || !read_bytes(ptr, id, len) ||
        memcmp(id, kGuildPrefix, sizeof kGuildPrefix - 1) != 0)
        return false;
    id[len] = 0;
    GuildAction target;
    {
        std::lock_guard<std::mutex> lk(g_guild_mu);
        auto f = g_guild_actions.find(id);
        if (f != g_guild_actions.end()) target = f->second;
    }
    if (!target.plugin.empty()) {
        vp_log("menus: click %s (%s)", target.id.c_str(), target.plugin.c_str());
        run_item(target.nav, target.plugin, target.id, target.native);
    }
    return true;
}

// The dispatcher gets the clicked item's id as (ptr, len) in arguments 5 and 6 and returns what
// Phoenix should do; an unknown id falls through to "nothing".
R20 __fastcall guild_click_hook(ARGS20) {
    if (run_record((const char*)a5, (size_t)a6)) {
        // Let Phoenix finish the click as for an id it does not know: no action of its own, and the
        // value it returns for that (returning anything ourselves would mean one of its actions).
        static const char kUnknown[] = "cinder";
        return g_orig[GUILD_CLICK](a1, a2, a3, a4, (u64)kUnknown, sizeof kUnknown - 1, a7, a8, a9, a10, a11, a12, a13,
                                   a14, a15, a16, a17, a18, a19, a20);
    }
    return g_orig[GUILD_CLICK](PASS20);
}

// ---- builder-chain menus (the emoji picker's): no Vec of items, but a menu value (0xb0 bytes) that
// `menu.item(out, menu, item)` extends with an item value (0xe0 bytes) made by `Item::new(out, _, _,
// &label)`. An item keeps its label and click in a boxed element (slot at item+0x30: tag 0x1a, box
// pointer); the click is an Rc<dyn Fn> at element+0x100, set by `set_click(out, slot, rc, vtable)`.
// Ours is an RcBox {strong, weak, {magic, sequence number, 0}} from Phoenix's allocator with our own vtable, so
// Phoenix frees it like its own (drop does nothing; size 0x18, align 8).
// 2.0.101652 grew the item to 0xe8 bytes, the slot moving to +0x38 (the element is unchanged). Both
// are read from the code (the push's item stride, the constructor's `add rcx, slot`) and must be
// one of those two pairs; every item is checked after it is made (slot tag, no click yet, our label).
// Linux (2.0.101686, 2.0.101989) builds it the same way, 0xe8-byte items with the slot at +0x38, the
// element as above, the functions taking the same arguments in the SysV registers. It has no rc_alloc:
// the RcBox comes from menu_chain_alloc, Phoenix's __rust_alloc(size, align), which the stock click
// setters call (`mov edi, 0x28; mov esi, 8`) and which returns null when out of memory.
// 2.0.102221 (Linux): items of 0x130 bytes with the slot at +0xd8, a menu value of 0xb8, and a second icon in the
// item, which stock items set to the first's; the element and the functions are as before.
constexpr size_t kSlotSize = kMenuSlotSize, kElemLabel = 0x88, kElemClick = 0x100;
MenuChainLayout g_chain_layout;
constexpr u64 kChainMagic = 0x6e69756372656e63ull;
using chain_item_new_t = void(__fastcall*)(uint8_t* out, const char* id, size_t len, const uint8_t* label);
using chain_icon_t = void(__fastcall*)(uint8_t* out, uint8_t* item, const uint8_t* icon);
using chain_set_click_t = void(__fastcall*)(uint8_t* out, uint8_t* slot, void* rc, const u64* vtable);
using chain_push_t = void(__fastcall*)(uint8_t* out, uint8_t* menu, uint8_t* item);
using rc_alloc_t = u64*(__fastcall*)(u64 align, u64 size);
// The same over __rust_alloc(size, align), where neither rc_alloc nor ui_alloc_or_oom is a function of
// its own (2.0.101989, and Linux's menu_chain_alloc). Unlike those two it returns null when out of
// memory: append_chain checks.
using rust_alloc_t = u64*(__fastcall*)(u64 size, u64 align);
rust_alloc_t g_rust_alloc = nullptr;
u64* __fastcall rc_from_rust(u64 align, u64 size) { return g_rust_alloc(size, align); }

struct ChainClick { u64 seq = 0; std::string nav, plugin, id; std::function<void()> native; };
std::mutex g_chain_mu;
ChainClick g_chain[256];
u64 g_chain_next = 0;
bool g_failed_chain = false;

void __fastcall chain_drop(void*) {}
void* __fastcall chain_call(const u64* self, void*, void*, void*) {
    if (!self || self[0] != kChainMagic) return nullptr;
    ChainClick c;
    { std::lock_guard<std::mutex> lk(g_chain_mu); c = g_chain[self[1] % 256]; }
    if (c.plugin.empty() || c.seq != self[1]) return nullptr;   // its slot was reused: an old menu
    vp_log("menus: click %s (%s)", c.id.c_str(), c.plugin.c_str());
    run_item(c.nav, c.plugin, c.id, c.native);
    return nullptr;
}
// {drop_in_place, size, align, call_once, call_mut, call}
const u64 kChainVt[6] = {(u64)&chain_drop, 0x18, 8, (u64)&chain_call, (u64)&chain_call, (u64)&chain_call};

bool read_u64(u64 p, u64& v) { return p > 0x10000 && read_bytes((const void*)p, &v, 8); }

void append_chain(uint8_t* menu, const Ctx& c) {
    if (!plausible_vec(menu)) { vp_log("menus: %s: unexpected menu value, no plugin items", c.nav); return; }
    const std::vector<Item>& items = items_for(c);
    for (const Item& it : items) {
        uint8_t label[24] = {};
        label[0] = 24;   // SmolStr: &'static str
        const char* text = intern(it.label);
        *(const char**)(label + 8) = text;
        *(u64*)(label + 16) = strlen(text);
        alignas(16) uint8_t item[kMenuChainMax], tmp[kMenuChainMax];
        memset(item, 0, sizeof item);
        const size_t kChainSlot = g_chain_layout.slot;
        // The click's RcBox first: without memory no item is made (and none leaks).
        u64* rc = ((rc_alloc_t)g_fn[RC_ALLOC])(8, 0x28);
        if (!rc) { vp_log("menus: out of memory, no more plugin items in the emoji menu"); return; }
        ((chain_item_new_t)g_fn[CHAIN_ITEM_NEW])(item, it.id.data(), it.id.size(), label);
        u64 elem = *(u64*)(item + kChainSlot + 8), click = 1, lab = 0;
        if (item[kChainSlot] != 0x1a || !read_u64(elem + kElemClick, click) || click != 0 ||
            !read_u64(elem + kElemLabel + 8, lab) || lab != (u64)text) {
            g_failed_chain = true;   // the item and the RcBox leak once; better than adding a bad one
            vp_log("menus: unexpected emoji menu item layout, plugin items there off");
            return;
        }
        int icon = it.icon.empty() ? -1 : phoenix_icon(it.icon);
        if (icon >= 0) {
            uint8_t arg[16] = {};
            *(u64*)arg = 5;   // as the stock items pass it
            *(uint16_t*)(arg + 8) = (uint16_t)icon;
            memset(tmp, 0, sizeof tmp);
            ((chain_icon_t)g_fn[CHAIN_ICON])(tmp, item, arg);
            memcpy(item, tmp, g_chain_layout.size);
            if (g_chain_layout.icon_2) {
                const uint16_t both[3] = {(uint16_t)icon, 0xffff, 0};   // as the stock items have it
                memcpy(item + g_chain_layout.icon_2, both, sizeof both);
            }
        }
        u64 seq;
        {
            std::lock_guard<std::mutex> lk(g_chain_mu);
            seq = ++g_chain_next;
            // A disabled item gets no click (no flag known on these items: it keeps the normal style), and so
            // does one with a phoenixAction, which isn't run from this menu.
            bool off = it.disabled || !it.phoenix.empty();
            g_chain[seq % 256] = off ? ChainClick{seq} : ChainClick{seq, c.nav, it.plugin, it.id, it.native};
        }
        rc[0] = 1; rc[1] = 1; rc[2] = kChainMagic; rc[3] = seq; rc[4] = 0;
        // set_click writes the slot, 0x38 bytes (the finder reads that from its code). The room behind it is for
        // a build where that is not so, found by a map from before that check.
        alignas(16) uint8_t slot[0x100];
        memset(slot, 0xa5, sizeof slot);
        ((chain_set_click_t)g_fn[CHAIN_SET_CLICK])(slot, item + kChainSlot, rc, kChainVt);
        for (size_t i = kSlotSize; i < sizeof slot; i++) {
            if (slot[i] == 0xa5) continue;
            g_failed_chain = true;   // as above: the item leaks once
            vp_log("menus: an emoji menu item's slot is larger than %#zx bytes, plugin items there off", kSlotSize);
            return;
        }
        memcpy(item + kChainSlot, slot, kSlotSize);
        alignas(16) uint8_t next[kMenuChainMax];
        ((chain_push_t)g_fn[CHAIN_PUSH])(next, menu, item);   // moves the menu and the item
        memcpy(menu, next, g_chain_layout.menu);
    }
}

// (out menu, &picker, &emoji, Rc<dyn _> (2 words)): the emoji picker's right-click menu. The emoji
// starts with its image URL as a String ("https://cdn.discordapp.com/emojis/<id>.webp?size=32", checked
// live for a still emoji; an animated one is expected as .gif); a standard emoji has none (u64::MAX).
bool emoji_from_url(u64 s, u64& id, bool& animated) {
    uint64_t found = 0;
    if (!menu_emoji_from_url(s, read_bytes, found, animated)) return false;
    id = found;
    return true;
}

R20 __fastcall emoji_build_hook(ARGS20) {
    R20 r = g_orig[EMOJI_BUILD](PASS20);
    if (!g_failed_chain && a1) {
        u64 id = 0;
        bool animated = false;
        if (!emoji_from_url(a3, id, animated)) id = 0;   // a standard emoji (or not understood)
        Ctx c{"expression-picker", id, animated ? 1ull : 0ull};
        append_chain((uint8_t*)a1, c);
    }
    return r;
}

// ---- the emoji picker's menu made of the server menu's records (2.0.101989, on Linux since 2.0.102221)
// The picker builds the records and hands them to `open(out, window, &args)`: args starts with the Vec and has the
// emoji's image URL (Option<String>, as above) at +0x78. The patcher checks both on each build. Ours go on that
// list before the menu opens. Each builder fills a list of its own, so no menu gets them twice.
constexpr size_t kOpenUrl = 0x78;
R20 __fastcall emoji_open_hook(ARGS20) {
    if (a3 > 0x10000 && !g_failed_b) {
        u64 id = 0;
        bool animated = false;
        if (!emoji_from_url(a3 + kOpenUrl, id, animated)) id = 0;   // a standard emoji (or not understood)
        append_b((void*)a3, Ctx{"expression-picker", id, animated ? 1ull : 0ull});
    }
    return g_orig[EMOJI_OPEN](PASS20);
}

// The closure compares the id with Phoenix's own ("favorite", "copy", ...) and does nothing for any other, so one
// of ours is run here and then left to it.
R20 __fastcall emoji_click_hook(ARGS20) {
    uint8_t s[24];   // SmolStr: 0..23 inline length, then the bytes; 24 &'static str, 25 Arc<str> (bytes at +16)
    if (read_bytes((const void*)a2, s, sizeof s)) {
        if (s[0] <= 23) run_record((const char*)s + 1, s[0]);
        else if (s[0] == 24 || s[0] == 25) run_record(*(const char**)(s + 8) + (s[0] == 25 ? 16 : 0), *(size_t*)(s + 16));
    }
    return g_orig[EMOJI_CLICK](PASS20);
}

// ---- the role menu (right-click on a role in a profile; Vencord's "dev-context" with props { id })
// Its only item, "Copy Role ID", is made by `role_item(out, role id)`; the caller then puts it in a
// one-item Vec of 0x210-byte items and opens the menu with `role_open(cx, view, x, y, &vec, ...)`,
// whose third and fourth arguments are floats (xmm2, xmm3): the hook keeps them as floats.
// On Linux (2.0.101686, 2.0.101989) the opener is `role_open(cx, &_, &vec, &_, x, y)`: SysV passes
// the floats in xmm0/xmm1 and the integers in rdi, rsi, rdx, rcx, ... whatever their position, so
// the Vec is the third integer argument (rdx) there. The hook declares the two floats after the six
// register integers, which puts every argument back where the original reads it.
thread_local u64 t_role = 0;

R20 __fastcall role_item_hook(ARGS20) {
    t_role = a2;
    return g_orig[ROLE_ITEM](PASS20);
}

#if defined(__linux__)
// It takes nothing on the stack, and its caller keeps the Vec right there (rsp + 0x50), so no stack
// arguments are declared.
using role_open_t = R20 (*)(u64, u64, u64, u64, u64, u64, float, float);
role_open_t g_role_open_orig;

R20 role_open_hook(u64 a1, u64 a2, u64 vec, u64 a4, u64 a5, u64 a6, float x, float y) {
    u64 role = t_role;
    t_role = 0;
    // Found by its strings and shape: no items unless role_item was given a role id.
    if (snowflake(role) && vec && !g_failed_a) append_a((void*)vec, Ctx{"dev-context", role, 0});
    return g_role_open_orig(a1, a2, vec, a4, a5, a6, x, y);
}
#else
using role_open_t = u64(__fastcall*)(u64, u64, float, float, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64,
                                     u64, u64, u64, u64, u64);
role_open_t g_role_open_orig;

u64 __fastcall role_open_hook(u64 a1, u64 a2, float x, float y, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10,
                              u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, u64 a17, u64 a18, u64 a19,
                              u64 a20) {
    u64 role = t_role;
    t_role = 0;
    if (role && a5 && !g_failed_a) append_a((void*)a5, Ctx{"dev-context", role, 0});
    return g_role_open_orig(a1, a2, x, y, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20);
}
#endif

// ---- install
// The element size a Vec::push multiplies by: the first `imul r64, r/m64, imm32` (REX.W 69 /r with
// a register operand) in its first 0x80 bytes; 0 if there is none or it is out of range. The two
// push copies share their head, so this also tells them apart.
size_t push_stride(const uint8_t* fn) {
    uint8_t code[0x88];
    if (!fn || !read_bytes(fn, code, sizeof code)) return 0;
    for (size_t i = 0; i + 7 <= 0x80; i++)
        if ((code[i] & 0xf8) == 0x48 && code[i + 1] == 0x69 && (code[i + 2] & 0xc0) == 0xc0) {
            uint32_t v = *(const uint32_t*)(code + i + 3);
            return v >= 0x40 && v <= kItemMax ? v : 0;
        }
    return 0;
}

// The stride on this build, checked against the baseline's on 2.0.101321.
bool learn_stride(const uint8_t* fn, size_t& size, const char* what) {
    size_t v = push_stride(fn);
    if (!v || (cinder_is_baseline() && v != size)) {
        vp_log("menus: %s: no item size in its push function, those menus off", what);
        return false;
    }
    if (v != size) vp_log("menus: %s items are %#zx bytes on this build (%#zx on the baseline)", what, v, size);
    size = v;
    return true;
}

// The element size of a RawVec::grow_one: `sub rsp, 0x28; mov rdx, [rcx]; mov qword ptr
// [rsp + 0x20], size` (Win64), `push rax; mov rsi, [rdi]; mov edx, 1; mov ecx, 8; mov r8d, size`
// (Linux: 2.0.101686, 2.0.101989); 0 if fn does not start so.
size_t grow_stride(const uint8_t* fn) {
#if defined(__linux__)
    static const uint8_t head[] = {0x50, 0x48, 0x8b, 0x37, 0xba, 0x01, 0x00, 0x00, 0x00, 0xb9, 0x08, 0x00, 0x00, 0x00,
                                   0x41, 0xb8};
#else
    static const uint8_t head[] = {0x48, 0x83, 0xec, 0x28, 0x48, 0x8b, 0x11, 0x48, 0xc7, 0x44, 0x24, 0x20};
#endif
    uint8_t code[sizeof head + 4];
    if (!fn || !read_bytes(fn, code, sizeof code) || memcmp(code, head, sizeof head) != 0) return 0;
    uint32_t v = *(const uint32_t*)(code + sizeof head);
    return v <= kItemMax ? v : 0;
}

// How items get onto a menu's list: Phoenix's push function (2.0.101321), else where the builders
// push inline, Cinder's push with the list's grow_one, its items ones whose layout Cinder knows
// (`layout_of(size)`, core/menu_layout.h).
template <class Layout, class LayoutOf>
bool learn_push(Fn push, Fn grow, size_t& size, Layout& layout, LayoutOf layout_of, bool& inline_push, const char* what) {
    if (g_fn[push]) {
        if (!learn_stride(g_fn[push], size, what)) return false;
        if ((layout = layout_of(size))) return true;
        vp_log("menus: %s items are %#zx bytes on this build, a size Cinder does not know: those menus off", what, size);
        return false;
    }
    size_t v = grow_stride(g_fn[grow]);
    if (!v) {
        vp_log("menus: %s: no push function and no grow_one with an item size, those menus off", what);
        return false;
    }
    if (!(layout = layout_of(v))) {
        vp_log("menus: %s items are %#zx bytes on this build, a size Cinder does not know: those menus off", what, v);
        return false;
    }
    if (v != size) vp_log("menus: %s items are %#zx bytes on this build (%#zx on the baseline), pushed by Cinder", what, v, size);
    size = v;
    inline_push = true;
    return true;
}

// The emoji menu's item layout on this build: the push's item stride and the constructor's slot
// (`push rsi; sub rsp, 0x20; mov rsi, rcx; add rcx, slot`; Linux: `push rbx; mov rbx, rdi; add rdi,
// slot`, the slot in one byte or, from 0x80 on, in four).
bool learn_chain() {
    size_t size = push_stride(g_fn[CHAIN_PUSH]);
#if defined(__linux__)
    static const uint8_t head[] = {0x53, 0x48, 0x89, 0xfb, 0x48, 0x83, 0xc7};
#else
    static const uint8_t head[] = {0x56, 0x48, 0x83, 0xec, 0x20, 0x48, 0x89, 0xce, 0x48, 0x83, 0xc1};
#endif
    constexpr size_t kAdd = sizeof head - 2;   // the add's opcode: 0x83 with one byte, 0x81 with four
    uint8_t code[sizeof head + 4];
    bool known = read_bytes(g_fn[CHAIN_ITEM_NEW], code, sizeof code);
    const bool wide = known && code[kAdd] == 0x81;
    if (wide) code[kAdd] = 0x83;
    if (!known || memcmp(code, head, sizeof head) != 0) {
        vp_log("menus: the emoji menu's item constructor does not start as known, those menus off");
        return false;
    }
    size_t slot = code[sizeof head];
    if (wide) { uint32_t v; memcpy(&v, code + sizeof head, sizeof v); slot = v; }
    const MenuChainLayout layout = menu_chain_layout(size, slot, menu_field);
    if (!layout) {
        vp_log("menus: emoji menu items are %#zx bytes with the element at +%#zx, a layout Cinder does not know: those menus off", size, slot);
        return false;
    }
    constexpr size_t kBaseline = 0xe0;
    if (size != kBaseline) vp_log("menus: emoji menu items are %#zx bytes on this build (%#zx on the baseline)", size, kBaseline);
    g_chain_layout = layout;
    return true;
}

bool g_emoji_on = false;   // the emoji and sticker menu takes plugin items
bool hook(Fn f, void* detour) {
    MH_STATUS st = MH_CreateHook(g_fn[f], detour, (void**)&g_orig[f]);
    if (st == MH_OK) st = cinder_enable_hook(g_fn[f], kDef[f]);
    if (st != MH_OK) vp_log("menus: hook %s: %s", kDef[f], MH_StatusToString(st));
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
    // The patcher reads off the code how the user menu is built (field menu_user_by_kind): 0 in one
    // function with its own collector (2.0.101321, 2.0.101652), 1 kind by kind (2.0.101989), where
    // the per-kind builder (KIND_BUILD) must be found too or plugin items could land in a submenu.
    // Without the field (an older map) it is required everywhere but on the baseline.
    const int64_t by_kind = cinder_field_opt("menu_user_by_kind", cinder_is_baseline() ? 0 : -1);
    const bool kinds_optional = by_kind == 0;
    for (int f = 0; f < kFns; f++) {
        g_fn[f] = cinder_symbol_opt(kDef[f]);
#if defined(__linux__)
        // Linux has no rc_alloc: the emoji menu's RcBox comes from __rust_alloc(size, align).
        if (f == RC_ALLOC && (g_rust_alloc = (rust_alloc_t)cinder_symbol_opt("menu_chain_alloc")))
            g_fn[f] = (uint8_t*)&rc_from_rust;
#else
        // Off the baseline Phoenix's allocator stands in for the RcBox allocator the baseline's emoji
        // menu calls (2.0.101652 inlines it): both are (align, size) -> pointer, aborting when out of
        // memory. Resolved here so a build that inlines rc_alloc does not log it as missing.
        if (!g_fn[f] && f == RC_ALLOC && !cinder_is_baseline()) {
            g_fn[f] = cinder_symbol_opt("ui_alloc_or_oom");
            if (g_fn[f]) vp_log("menus: rc_alloc is inlined on this build, using ui_alloc_or_oom");
            else if ((g_rust_alloc = (rust_alloc_t)cinder_symbol_opt("rust_alloc"))) {   // 2.0.101989
                g_fn[f] = (uint8_t*)&rc_from_rust;
                vp_log("menus: rc_alloc is inlined on this build, using rust_alloc");
            }
        }
#endif
        if (g_fn[f]) found++;
        else if (f < KIND_BUILD || (f < EMOJI_OPEN && !kinds_optional))
#if defined(__linux__)
            vp_log("menus: %s not found on this build", f == RC_ALLOC ? "menu_chain_alloc" : kDef[f]);
#else
            vp_log("menus: %s not found on this build", kDef[f]);
#endif
    }
    // The u64 item constructor: its (out, &label, u64) wrapper where there is one (2.0.101321), else
    // the constructor itself (new_item_a proves each item it makes).
    g_inner = !g_fn[ITEM_NEW] && g_fn[ITEM_INNER];
    g_check = !cinder_is_baseline();
    // 2.0.101989: 0x220 and 0x4b0 (the item template grew at its end; label, id, click and the
    // server record's id and label are where they were, checked by reading each item back). Other
    // sizes need the map's fields.
    bool a = (g_fn[ITEM_NEW] || g_inner) && (g_fn[PUSH_A] || g_fn[GROW_A]) && g_fn[FINISH_A] &&
             learn_push(PUSH_A, GROW_A, g_item_a, g_a, [](size_t n) { return menu_item_layout(n, menu_field); }, g_inline_a, "user/channel");
    g_ok_a = a;
    const bool records = g_fn[GUILD_ITEM_NEW] && (g_fn[PUSH_B] || g_fn[GROW_B]) &&
                         learn_push(PUSH_B, GROW_B, g_item_b, g_b, [](size_t n) { return menu_record_layout(n, menu_field); }, g_inline_b, "server");
    bool b = records && g_fn[GUILD_BUILD] && g_fn[GUILD_FINISH] && g_fn[GUILD_CLICK];
    if (a) context_menu_note_item_layout(g_a);   // where Phoenix's disabled flag is, or every part
    int menus = 0;
    if (a && hook(FINISH_A, (void*)&finish_a_hook)) {
        bool user = g_fn[USER_BUILD] && g_fn[USER_COLLECT];
        if (user && !g_fn[KIND_BUILD] && !kinds_optional) {
            vp_log(by_kind < 0 ? "menus: the map does not say how the user menu is built and its per-kind builder "
                                 "is not found, user menu items off"
                               : "menus: the user menu's per-kind builder not found on this build, user menu items off");
            user = false;
        }
        if (user && g_fn[KIND_BUILD] && !hook(KIND_BUILD, (void*)&kind_build_hook)) user = false;
        if (user && hook(USER_COLLECT, (void*)&user_collect_hook) && hook(USER_BUILD, (void*)&build_hook<USER_BUILD>)) {
            menus++;
            if (g_fn[KIND_BUILD] && g_fn[USER_BUILD_GUILD]) hook(USER_BUILD_GUILD, (void*)&build_hook<USER_BUILD_GUILD>);
            if (g_fn[KIND_BUILD] && g_fn[USER_BUILD_MEMBERS]) hook(USER_BUILD_MEMBERS, (void*)&build_hook<USER_BUILD_MEMBERS>);
        }
        if (g_fn[CHAN_BUILD] && hook(CHAN_BUILD, (void*)&build_hook<CHAN_BUILD>)) menus++;
        if (g_fn[GDM_BUILD] && hook(GDM_BUILD, (void*)&build_hook<GDM_BUILD>)) menus++;
    }
    if (b && hook(GUILD_CLICK, (void*)&guild_click_hook) && hook(GUILD_FINISH, (void*)&guild_finish_hook) &&
        hook(GUILD_BUILD, (void*)&build_hook<GUILD_BUILD>))
        menus++;
    bool chain = false, list = false;   // the emoji menu's older kind, and the one of 2.0.101989
    if (g_fn[EMOJI_BUILD] && g_fn[CHAIN_ITEM_NEW] && g_fn[CHAIN_ICON] && g_fn[CHAIN_SET_CLICK] && g_fn[CHAIN_PUSH] &&
        g_fn[RC_ALLOC] && learn_chain() && hook(EMOJI_BUILD, (void*)&emoji_build_hook))
        chain = true;
    // The click first: an item that can't be run should not show.
    if (records && g_fn[EMOJI_OPEN] && g_fn[EMOJI_CLICK] && hook(EMOJI_CLICK, (void*)&emoji_click_hook) &&
        hook(EMOJI_OPEN, (void*)&emoji_open_hook))
        list = true;
    // 2.0.101989 (records of 0x4b0) still has the older kind's builder, but on Windows its picker shows the list:
    // there the older hook alone is no emoji menu. On Linux it shows the list too (seen on 2.0.102204), but maps
    // of builds before 2.0.102221 don't have its functions: the older hook is all there is.
#if defined(__linux__)
    if (list || chain) {
#else
    if (list || (chain && records && g_item_b != 0x4b0)) {
#endif
        menus++;
        g_emoji_on = true;
        vp_log("menus: emoji menu: ready");
    } else {
        std::string lacks;
        for (Fn f : {GUILD_ITEM_NEW, EMOJI_OPEN, EMOJI_CLICK})
            if (!g_fn[f]) lacks += (lacks.empty() ? "" : ", ") + std::string(kDef[f]);
        vp_log("menus: no plugin items in the emoji menu on this build (%s)",
               !lacks.empty() ? ("not found: " + lacks).c_str() : records ? "a hook failed" : "the size of its items is not known");
    }
    // The role, profile "..." and search result menus use the user menu's items (made and pushed as
    // there, each read back off the baseline).
    if (a && g_fn[ROLE_ITEM] && g_fn[ROLE_OPEN] && hook(ROLE_ITEM, (void*)&role_item_hook)) {
        MH_STATUS st = MH_CreateHook(g_fn[ROLE_OPEN], (void*)&role_open_hook, (void**)&g_role_open_orig);
        if (st == MH_OK) st = cinder_enable_hook(g_fn[ROLE_OPEN], kDef[ROLE_OPEN]);
        if (st == MH_OK) menus++;
        else vp_log("menus: hook menu_role_open: %s", MH_StatusToString(st));
    }
    if (a && g_fn[PROFILE_ACTIONS] && hook(PROFILE_ACTIONS, (void*)&profile_actions_hook)) menus++;
    if (a && g_fn[SEARCH_BUILD] && hook(SEARCH_BUILD, (void*)&search_build_hook)) menus++;
#if defined(__linux__)
    if (a) open_ctx_fn();   // says whether plugins can open menus of their own
    vp_log(profile_request_fits() ? "menus: profiles open inside the client" : "menus: no profile opener on this build, profiles open in the browser");
#endif
    vp_log("menus: %d of 8 menus take plugin items (%d of %d functions found)", menus, found, (int)kFns);
    return menus > 0;
}

// Phoenix's full profile of a user, from anywhere (a settings page's button, a plugin's openUserProfile):
// user_profile_open(&WeakEntity<Workspace>, &request, window, &Context), of whose Context it takes only
// the App it begins with. guild and channel may be 0: Phoenix then takes the open channel's server, or
// none (read in the Linux code: its own callers leave them out too). Runs on the UI thread between
// frames. Not on Windows: a stand-in for the Context faulted there on 2.0.101652.
bool nav_user_profile_ready() {
#if defined(__linux__)
    return profile_request_fits() && modal_ready();
#else
    return false;
#endif
}
bool nav_open_user_profile(uint64_t user, uint64_t guild, uint64_t channel) {
#if defined(__linux__)
    if (!user || !nav_user_profile_ready()) return false;
    return modal_run_ui_or([user, guild, channel](const void* ws, void* app, void* window) {
        ProfileRequest req = profile_request(user, guild, channel, false);
        void* cx[4] = {app};
        ((void (*)(const void*, ProfileRequest*, void*, void*))g_fn[PROFILE_OPEN])(ws, &req, window, cx);
    }, [user] { open_link_later("https://discord.com/users/" + std::to_string(user)); });
#else
    (void)user, (void)guild, (void)channel;
    return false;
#endif
}

// Whether a menu takes plugin items here (js/cinder.js's features "menu.<menu>"), and else the functions it lacks. After
// the start's hooks were written.
bool nav_menus_has(const char* menu) {
    const std::string_view m = menu;
    auto in = [](Fn f, bool made) {
        if (!g_fn[f]) cinder_symbol_unchecked(kDef[f]);   // (names it for core/features.h)
        return made && g_fn[f] && !cinder_hook_not_in(g_fn[f]);
    };
    auto built = [&](Fn f) { return in(f, g_orig[f] != nullptr); };
    if (m == "user") return built(USER_BUILD);
    if (m == "channel") return built(CHAN_BUILD) || built(GDM_BUILD);
    if (m == "guild") return built(GUILD_BUILD);
    if (m == "role") return in(ROLE_OPEN, g_role_open_orig != nullptr);
    if (m == "expression") return g_emoji_on;
#if defined(__linux__)
    if (m == "element") return g_ok_a && cinder_symbol_unchecked("context_menu_open") && open_ctx_fn();
#else
    if (m == "element") return g_ok_a && (cinder_is_baseline() || cinder_symbol_unchecked("context_menu_open"));
#endif
    return false;
}
