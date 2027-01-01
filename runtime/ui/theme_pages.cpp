// A page's own background (ui/theme_pages.h) in Discord.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <mutex>
#include <new>
#include <string>
#include "MinHook.h"
#include "ui/theme_pages.h"
#include "core/asset_overrides.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/settings_entry.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/themes.h"

namespace theme_pages {
namespace {

using u64 = unsigned long long;
std::mutex g_mu;
Pages g_now{};                       // of the themes that are on (g_mu)

// Any thread, one call at a time (themes_on_pages).
void changed(const Pages& now) {
    bool login;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        login = !(now[LOGIN] == g_now[LOGIN]);
        g_now = now;
    }
    if (login) asset_overrides_theme(kLoginPicture, login_picture(now[LOGIN]));
}

Paint settings_now(int cinder) {
    std::lock_guard<std::mutex> lk(g_mu);
    return settings_paint(g_now, cinder);
}

// The functions that draw the large area of a page. Each takes one colour of the theme for it and has a setter put that on an
// element (docs/themes-research.md, 7). So while one runs, that colour is the page's; and for a gradient the setter's
// background is written over.
//   settings_body(views, cx) -> node                         a node is an Arc with the style behind another Arc, both the one
//   settings_body_background(node, rgba) -> node             holder's while Discord builds them
//   chat_column(out, self, &props, &mut cx) -> out           channels and direct messages
//   friends_page(out, ..) -> out
//   chat_column_background(out, div, rgba) -> out            moves the div to out
using Draw = u64(__fastcall*)(u64, u64, u64, u64, u64, u64);
using NodeBackground = uint8_t*(__fastcall*)(uint8_t*, u64);
using DivBackground = uint8_t*(__fastcall*)(uint8_t*, uint8_t*, u64);
Draw g_settings = nullptr, g_chat = nullptr, g_friends = nullptr;
NodeBackground g_node_background = nullptr;
DivBackground g_div_background = nullptr;
Paint g_node_paint, g_div_paint;      // the gradient of the page that is drawn now (UI thread)
std::atomic<bool> g_server{false};   // a server is open, so the chat is a channel's

bool near_to(const uint8_t* at, uint32_t rgba) {
    float is[4], want[4];
    memcpy(is, at, 16);
    native_hsla((uint8_t*)want, rgba);
    for (int i = 0; i < 4; i++) if (!(std::abs(is[i] - want[i]) < 0.002f)) return false;
    return true;
}
// A gradient goes where the solid colour is that the element was given just now, and nowhere else.
bool put_gradient(uint8_t* background, const Paint& p) {
    if (!background || *(uint64_t*)background || !near_to(background + 8, flat(p))) return false;
    write_gradient(background, p, &native_hsla);
    return true;
}
bool node_gradient(uint8_t* node, const Paint& p) {
    SEH_TRY {
        uint8_t* style = *(uint8_t**)(node + 0x10 + 0x68);
        return put_gradient(style ? style + 0x10 + 0x150 : nullptr, p);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
bool div_gradient(uint8_t* div, const Paint& p) {
    SEH_TRY { return put_gradient(native_div_background_at(div), p); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
void say_once(bool put) {
    static bool said = false;
    if (put || said) return;
    said = true;
    vp_log("themes: own backgrounds: an element's background isn't where it is expected, one colour in place of the gradient");
}
uint8_t* __fastcall node_background_hook(uint8_t* node, u64 rgba) {
    uint8_t* r = g_node_background(node, rgba);
    if (g_node_paint.set() && (uint32_t)rgba == flat(g_node_paint)) say_once(node_gradient(r, g_node_paint));
    return r;
}
uint8_t* __fastcall div_background_hook(uint8_t* out, uint8_t* div, u64 rgba) {
    uint8_t* r = g_div_background(out, div, rgba);
    if (g_div_paint.set() && (uint32_t)rgba == flat(g_div_paint)) say_once(div_gradient(r, g_div_paint));
    return r;
}

// The page's gradient for the setter, for as long as the page is drawn.
struct Drawing {
    Paint& now;
    const Paint before;
    Drawing(Paint& at, const Paint& p) : now(at), before(at) { now = p.gradient() ? p : Paint{}; }
    ~Drawing() { now = before; }
};
Paint paint_of(Page page) {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_now[page];
}
u64 __fastcall settings_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    const Paint p = settings_now(settings_entry_shown());
    if (!p.set()) return g_settings(a, b, c, d, e, f);
    ThemesDrawWith colour("background-base-low", flat(p));
    Drawing gradient(g_node_paint, p);
    return g_settings(a, b, c, d, e, f);
}
u64 draw_in_chat_colour(Draw original, const Paint& p, u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    if (!p.set()) return original(a, b, c, d, e, f);
    ThemesDrawWith colour("background-base-lower", flat(p));
    Drawing gradient(g_div_paint, p);
    return original(a, b, c, d, e, f);
}
u64 __fastcall chat_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    return draw_in_chat_colour(g_chat, paint_of(g_server.load(std::memory_order_relaxed) ? CHANNEL : DIRECT), a, b, c, d, e, f);
}
u64 __fastcall friends_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) { return draw_in_chat_colour(g_friends, paint_of(FRIENDS), a, b, c, d, e, f); }

}  // namespace

SettingsColour::SettingsColour(int cinder) {
    static_assert(sizeof(ThemesDrawWith) <= sizeof draw_);
    const Paint p = g_settings ? settings_now(cinder) : Paint{};
    new (draw_) ThemesDrawWith("background-base-low", p.set() ? flat(p) : 0);
}
SettingsColour::~SettingsColour() { ((ThemesDrawWith*)draw_)->~ThemesDrawWith(); }

bool server_open(bool open) {
    if (g_server.exchange(open) == open || !g_chat) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    return !(g_now[CHANNEL] == g_now[DIRECT]);
}

void install() {
    // Discord keeps a picture it has drawn: a login page that was already on the screen changes after the next start.
    if (asset_overrides_active()) g_can |= 1 << LOGIN;
    // Without the setter a gradient would be one colour, so then these pages have no background of their own at all.
    auto have = [](const char* name) { return cinder_symbol_opt(name) != nullptr; };
    if (have("settings_body") && have("settings_body_background")) {
        HookUnit unit;
        if (cinder_hook("settings_body_background", (void*)&node_background_hook, (void**)&g_node_background) &&
            cinder_hook("settings_body", (void*)&settings_hook, (void**)&g_settings))
            g_can |= 1 << SETTINGS | 1 << PLUGINS | 1 << THEMES;
    }
    if (have("chat_column_background") && (have("chat_column") || have("friends_page"))) {
        HookUnit unit;
        if (cinder_hook("chat_column_background", (void*)&div_background_hook, (void**)&g_div_background)) {
            if (have("chat_column") && cinder_hook("chat_column", (void*)&chat_hook, (void**)&g_chat)) g_can |= 1 << CHANNEL | 1 << DIRECT;
            if (have("friends_page") && cinder_hook("friends_page", (void*)&friends_hook, (void**)&g_friends)) g_can |= 1 << FRIENDS;
        }
    }
    themes_on_pages(&changed);
    std::string on;
    for (int p = 0; p < PAGES; p++) on += std::string(p ? ", " : "") + kNames[p] + (g_can >> p & 1 ? " on" : " off");
    vp_log("themes: own backgrounds: %s", on.c_str());
}

}  // namespace theme_pages
