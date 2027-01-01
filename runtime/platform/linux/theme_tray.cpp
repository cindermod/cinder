// A theme's tray icons on Linux (ui/theme_icons.h; Windows: ui/theme_icons.cpp).
//
// Discord gets each of its tray pictures from one function (tray_icon_load): for a state (plain, unread, in a call, ...)
// it gives back the pixels in a buffer of its own. The detour lets it run and then draws the theme's picture over them, in
// the size they have, so nothing is allocated or freed here, and it holds for both ways a picture gets to the desktop (a
// StatusNotifierItem on the session bus, and the older X11 tray).
//
// Discord asks for the picture again when its state changes. So that a theme shows, and goes, at once, the item on the bus
// is told of a scroll by nothing: after any call the library behind it asks for the picture anew and tells the desktop if it
// is another one. Discord does nothing for a scroll. In the X11 tray a change shows with the next state.
//
// The taskbar's icon and badge are the desktop's own: it takes them from Discord's menu entry and from a number.
#include "ui/theme_icons.h"
#include <unistd.h>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "core/log.h"
#include "core/symbols.h"
#include "core/thread_name.h"
#include "platform/linux/dbus.h"
#include "ui/theme_assets.h"
#include "ui/themes.h"

namespace {

using namespace theme_assets;
using Pic = std::shared_ptr<const Picture>;
constexpr int kStates = ICONS - TRAY;
constexpr uint32_t kMostSide = 512;

// What Discord's function gives back: a Vec<u8> with RGBA, and its size. Without a picture, cap is no size a Vec can have.
struct Loaded { uint64_t cap; uint8_t* data; uint64_t len; uint32_t w, h; };
static_assert(offsetof(Loaded, w) == 0x18 && sizeof(Loaded) == 0x20);
using Load = Loaded* (*)(Loaded* out, uint64_t state, uint64_t has_size, uint64_t size);
Load g_orig = nullptr;
std::atomic<bool> g_ok{false};
std::atomic<int (*)(int)> g_shows{nullptr};  // NoSystemBadge's: the state to show in place of this one

std::mutex g_mu;                            // all below
Pic g_icons[kStates];
uint32_t g_gen = 0;                         // grows with every change of g_icons
uint32_t g_shown = 0;                       // the one the last picture was given under
bool g_loaded = false;                      // Discord asked for a picture at least once
bool g_telling = false;                     // the thread runs

// Speaking is a call too, and deafened is also muted: without a picture of their own they show that one.
Pic pick(int state) {
    if (state < 0 || state >= kStates) return nullptr;
    if (g_icons[state]) return g_icons[state];
    const int i = TRAY + state;
    return i == TRAY_SPEAKING ? g_icons[TRAY_CALL - TRAY] : i == TRAY_DEAFENED ? g_icons[TRAY_MUTED - TRAY] : nullptr;
}

Loaded* load_hook(Loaded* out, uint64_t state, uint64_t has_size, uint64_t size) {
    if (auto shows = g_shows.load(std::memory_order_acquire)) state = (state & ~uint64_t(0xff)) | (uint8_t)shows((int)(state & 0xff));
    Loaded* r = g_orig(out, state, has_size, size);
    Pic pic;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_loaded = true;
        g_shown = g_gen;
        pic = pick((int)(state & 0xff));
    }
    if (!pic || !out || out->cap > INT64_MAX || out->len > out->cap || !out->data || !out->w || !out->h || out->w > kMostSide ||
        out->h > kMostSide || out->len != (uint64_t)out->w * out->h * 4) return r;
    const std::vector<uint8_t> px = fitted(*pic, (int)out->w, (int)out->h, false);
    if (px.size() == out->len) memcpy(out->data, px.data(), px.size());
    return r;
}

// Discord's own items on the bus, by the name the specification gives them: org.kde.StatusNotifierItem-<process>-<number>.
std::vector<std::string> items(dbus::Bus& bus) {
    std::vector<std::string> mine;
    dbus::Message m;
    if (!bus.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", "", dbus::Writer(), m, 2000)) return mine;
    const std::string start = "org.kde.StatusNotifierItem-" + std::to_string(getpid()) + "-";
    dbus::Reader r(m.body);
    for (size_t end = r.array(4); r.more(end);) {
        std::string name = r.str();
        if (r.ok && name.starts_with(start) && mine.size() < 4) mine.push_back(std::move(name));
    }
    return mine;
}

// Until Discord has asked for its picture again since the last change, or a few times: a tray that is being made is on the
// bus a moment later, and one that isn't there (the X11 tray, no tray at all) can't be told.
void tell() {
    cinder_thread_name("cinder-tray");
    dbus::Bus bus;
    for (int tries = 0;;) {
        uint32_t gen;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_shown == g_gen || tries == 5) { g_telling = false; return; }
            gen = g_gen;
        }
        if (bus.fd() >= 0 || bus.open(2000))
            for (const std::string& name : items(bus)) {
                dbus::Writer w;
                w.i32(0);
                w.str("vertical");
                dbus::Message m;
                bus.call(name.c_str(), "/StatusNotifierItem", "org.kde.StatusNotifierItem", "Scroll", "is", w, m, 2000);
            }
        for (int i = 0; i < 20; i++) {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_shown == g_gen) break;
            if (gen != g_gen) { tries = -1; break; }       // another change meanwhile: that one from the start
        }
        tries++;
    }
}

// The themes that are on have these now (any thread, one call at a time).
void media_changed(const Media& m) {
    std::lock_guard<std::mutex> lk(g_mu);
    bool other = false;
    for (int i = 0; i < kStates; i++) {
        other = other || g_icons[i] != m.icons[TRAY + i];
        g_icons[i] = m.icons[TRAY + i];
    }
    if (!other) return;
    g_gen++;
    if (!g_loaded) { g_shown = g_gen; return; }            // no tray yet: its first picture is already the right one
    if (g_telling) return;
    try { std::thread(tell).detach(); g_telling = true; } catch (...) { vp_log("themes: icons: no thread for the tray"); }
}

}  // namespace

void theme_icons_early() {
    g_ok = cinder_symbol_opt("tray_icon_load") && cinder_hook("tray_icon_load", (void*)&load_hook, (void**)&g_orig);
    if (!g_ok) vp_log("themes: icons: the tray's pictures aren't known on this Discord, its icon stays");
}

bool theme_icons_tray_shows(int (*shows)(int state)) {
    if (g_ok) g_shows.store(shows, std::memory_order_release);
    return g_ok;
}

void theme_icons_install() { themes_on_media(&media_changed); }

const char* theme_icons_note(bool, bool tray, bool taskbar) {
    if (tray && !g_ok)
        return taskbar ? "the tray icon can't be changed on this version of Discord, and the taskbar icon and its badge can't be changed on Linux"
                       : "the tray icon can't be changed on this version of Discord";
    return taskbar ? "the taskbar icon and its badge can't be changed on Linux" : "";
}
