// A page's own background (ui/theme_pages.h) in Discord.
#include <windows.h>
#include <cmath>
#include <mutex>
#include <new>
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

// User Settings is made of nodes, Arcs with the style behind another Arc; both are the one holder's while Discord builds them.
//   settings_body(views, cx) -> node             draws it; the page beside the menu takes background-base-low
//   settings_body_background(node, rgba) -> node sets the background of one node and gives the node back
using Body = u64(__fastcall*)(u64, u64, u64, u64, u64, u64);
using Background = uint8_t*(__fastcall*)(uint8_t*, u64);
Body g_body = nullptr;
Background g_background = nullptr;
Paint g_drawing;                     // the page that settings_body draws now, if it has a gradient (UI thread)

bool near_to(const uint8_t* at, uint32_t rgba) {
    float is[4], want[4];
    memcpy(is, at, 16);
    native_hsla((uint8_t*)want, rgba);
    for (int i = 0; i < 4; i++) if (!(std::abs(is[i] - want[i]) < 0.002f)) return false;
    return true;
}
// The node has the solid colour that it was given just now, where a style keeps its background: a gradient goes there.
bool put_gradient(uint8_t* node, const Paint& p) {
    SEH_TRY {
        uint8_t* style = *(uint8_t**)(node + 0x10 + 0x68);
        uint8_t* background = style ? style + 0x10 + 0x150 : nullptr;
        if (!background || *(uint64_t*)background || !near_to(background + 8, flat(p))) return false;
        write_gradient(background, p, &native_hsla);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
uint8_t* __fastcall background_hook(uint8_t* node, u64 rgba) {
    uint8_t* r = g_background(node, rgba);
    if (g_drawing.set() && (uint32_t)rgba == flat(g_drawing) && !put_gradient(r, g_drawing)) {
        static bool said = false;
        if (!said) { said = true; vp_log("themes: own backgrounds: the settings' style isn't where it is expected, one colour there"); }
    }
    return r;
}
u64 __fastcall body_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    const Paint p = settings_now(settings_entry_shown());
    if (!p.set()) return g_body(a, b, c, d, e, f);
    ThemesDrawWith colour("background-base-low", flat(p));
    struct Drawing { ~Drawing() { g_drawing = {}; } } off;
    if (p.gradient()) g_drawing = p;
    return g_body(a, b, c, d, e, f);
}

}  // namespace

SettingsColour::SettingsColour(int cinder) {
    static_assert(sizeof(ThemesDrawWith) <= sizeof draw_);
    const Paint p = g_body ? settings_now(cinder) : Paint{};
    new (draw_) ThemesDrawWith("background-base-low", p.set() ? flat(p) : 0);
}
SettingsColour::~SettingsColour() { ((ThemesDrawWith*)draw_)->~ThemesDrawWith(); }

void install() {
    // Discord keeps a picture it has drawn: a login page that was already on the screen changes after the next start.
    if (asset_overrides_active()) g_can |= 1 << LOGIN;
    // Without the second one a gradient would be one colour, so then these pages have no background of their own at all.
    HookUnit unit;
    if (cinder_symbol_opt("settings_body") && cinder_symbol_opt("settings_body_background") &&
        cinder_hook("settings_body_background", (void*)&background_hook, (void**)&g_background) &&
        cinder_hook("settings_body", (void*)&body_hook, (void**)&g_body))
        g_can |= 1 << SETTINGS | 1 << PLUGINS | 1 << THEMES;
    themes_on_pages(&changed);
    vp_log("themes: own backgrounds: login %s, settings %s", g_can >> LOGIN & 1 ? "on" : "off, asset_embedded_get not in this build's map",
           g_can >> SETTINGS & 1 ? "on" : "off, settings_body or settings_body_background not in this build's map");
}

}  // namespace theme_pages
