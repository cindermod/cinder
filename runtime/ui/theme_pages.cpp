// A page's own background (ui/theme_pages.h) in Discord.
#include <windows.h>
#include <atomic>
#include <cmath>
#include <mutex>
#include <new>
#include <string>
#include "MinHook.h"
#include "ui/theme_pages.h"
#include "ui/page_gif.h"
#include "ui/page_picture.h"
#include "core/inline_icons.h"
#include "core/asset_overrides.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/no_throw.h"
#include "core/platform.h"
#include "core/seh.h"
#include "core/settings_entry.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/themes.h"
#include "ui/login_first.h"
#include <chrono>

namespace theme_pages {
namespace {

using u64 = unsigned long long;
std::mutex g_mu;
Pages g_now{};                       // of the themes that are on (g_mu)
// their pictures, but not the login page's (g_mu). Never destroyed: nothing is given back while Discord ends
auto& g_sources = *new std::array<std::shared_ptr<PageSource>, PAGES>{};

std::shared_ptr<PageSource> source_of(const Picture& p) {
    std::string why;
    auto done = [file = p.file](const std::string& bad) { themes_page_picture(file, bad); };
    if (p.kind == Picture::GIF) {
        if (auto moving = page_source_gif(p.file, done, why)) return moving;
        themes_page_picture(p.file, why, true);
    }
    return page_source_still(p.file, p.w, p.h, done);
}

// The login page's size, as far as it is known, and the one its picture was made for. Without a login picture nobody looks.
PageSize g_login_page;                    // (g_mu)
LoginFrom g_login_from;                   // which theme g_now has it from (g_mu)
bool g_login_page_seen = false;           // from the last start or from a window (g_mu)
std::atomic<bool> g_login_shown{false};   // a theme has a background for it
int g_login_top = -1;                     // the lowest place where Discord's login picture began; -1: not painted since it started (UI thread)
std::mutex g_login_mu;                    // one picture is made at a time, never held while one is unpacked; taken before g_mu and the themes' own

// The login page's picture goes to Discord as the file it is, and into the next start. So it is unpacked once before: one that isn't
// whole is left out, its page keeps the colour, and the theme's card says why. That takes a while, and a theme is switched on Discord's
// own thread. So a thread of its own does it, and until it is done all stays as it was.
std::mutex g_look_mu;                                // for these four; taken last
std::shared_ptr<const std::string> g_looked;         // the last one that was unpacked
std::string g_looked_why;                            // "": it is whole
bool g_looking = false, g_look_again = false;        // the thread runs; what it has to look at may be another one by now
void look_at_login();

// Whether it is known what a picture is like, and then that: "" or why it can't be used.
bool looked_at(const std::shared_ptr<const std::string>& file, std::string& why) {
    std::lock_guard<std::mutex> lk(g_look_mu);
    if (!g_looked || (g_looked != file && *g_looked != *file)) return false;
    why = g_looked_why;
    return true;
}

// What the themes say now goes to Discord and into the next start. again: also when the themes are the same as before, for a page of
// another size or a picture that was unpacked meanwhile. no_memory: a picture that couldn't be looked at this time.
void make_login(bool again, const std::shared_ptr<const std::string>& no_memory = nullptr) {
    std::lock_guard<std::mutex> one(g_login_mu);
    LoginFrom from;
    Paint paint;
    PageSize size;
    {
        PageSize was;
        login_first_size(was.w, was.h, was.top);
        std::lock_guard<std::mutex> lk(g_mu);
        from = g_login_from;
        if (!from.read) return;      // (this is called once before the themes are read: a picture kept from the last start stays)
        if (!g_login_page_seen && was.w) g_login_page = was;
        g_login_page_seen = true;
        paint = g_now[LOGIN], size = g_login_page;
    }
    if (paint.picture) {
        std::string why;
        if (!looked_at(paint.picture->file, why)) {
            if (paint.picture->file != no_memory) {
                std::lock_guard<std::mutex> lk(g_look_mu);
                g_look_again = true;
                if (!g_looking) g_looking = cinder_no_throw("themes: the login page's picture", [] { plat::start_thread(1 << 20, &look_at_login); });
                return;
            }
            why = "no memory for it";
        }
        if (!why.empty()) {
            themes_page_picture(paint.picture->file, why);
            paint.picture = nullptr;
        }
    }
    const std::string svg = paint.any() ? login_picture(paint, size) : "";
    // The next start of Discord has it before the themes are read.
    if (login_first_save(from, svg) || again) asset_overrides_theme(kLoginPicture, svg);
    g_login_shown = paint.any();
}

// The thread: unpacks the newest login picture until there is none that it hasn't seen.
void look_at_login() {
    for (;;) {
        std::shared_ptr<const Picture> p;
        {
            std::lock_guard<std::mutex> look(g_look_mu);
            g_look_again = false;
        }
        {
            std::lock_guard<std::mutex> lk(g_mu);
            p = g_now[LOGIN].picture;
        }
        std::string why;
        bool known = true;
        if (p && !looked_at(p->file, why)) {
            known = cinder_no_throw("themes: the login page's picture", [&] { why = page_picture_whole(*p->file, p->w, p->h); });
            if (known) {
                std::lock_guard<std::mutex> look(g_look_mu);
                g_looked = p->file, g_looked_why = why;
            }
        }
        cinder_no_throw("themes: the login picture", [&] { make_login(true, known ? nullptr : p->file); });
        std::lock_guard<std::mutex> look(g_look_mu);
        if (g_look_again) continue;
        g_looking = false;
        return;
    }
}

PageSize g_login_last{0, 0, 0};           // what the last look at the window saw (g_mu)
bool g_login_rests = false;               // the thread below runs (g_mu)
int g_login_rest = 1500;                  // ms. More than the second between two looks while Discord paints

// The thread: the login picture is made again once the window has kept its size for a moment, so not while somebody drags its edge.
// It doesn't wait for Discord to paint again: a login page that nobody touches is painted once.
void wait_for_rest() {
    for (;;) {
        PageSize seen;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            seen = g_login_last;
        }
        Sleep(g_login_rest);
        std::lock_guard<std::mutex> lk(g_mu);
        if (seen.w != g_login_last.w || seen.h != g_login_last.h || seen.top != g_login_last.top) continue;
        g_login_rests = false;
        if (same_shape(seen, g_login_page)) return;
        g_login_page = seen;
        break;
    }
    cinder_no_throw("themes: the login picture", [] { make_login(true); });
}

// UI thread, while Discord paints: whether its window has another shape now than the login picture. Once a second, and whenever
// Discord paints that picture (login), because the next time can be long after.
void look_at_window(void* window, bool login) {
    static uint64_t next = 0;
    if (!g_login_shown.load(std::memory_order_relaxed)) return;
    static LargeWindow large;
    const uint64_t now = plat::now_ms();
    large.paints(window, now);
    if (!login && now < next) return;
    next = now + 1000;
    float w = 0, h = 0;
    PageSize is;
    if (!native_page_window_size(window, w, h)) return;
    int top = g_login_top;
    if (top < 0) {
        std::lock_guard<std::mutex> lk(g_mu);
        top = g_login_page.top;
    }
    if (!login_size(w, h, top, is)) return;
    if (!large.is(window, (long long)is.w * is.h, now)) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_login_last = is;
        if (g_login_rests || same_shape(is, g_login_page)) return;
        g_login_rests = true;
    }
    if (!cinder_no_throw("themes: the login picture", [] { plat::start_thread(0, &wait_for_rest); })) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_login_rests = false;
    }
}

// The place only goes down until Discord is closed: a strip over the page that somebody closes is back at the next start, and that is
// when a picture made now is seen. Discord keeps the one that it drew first.
// Discord paints a picture, whichever (UI thread). Its arguments as core/inline_icons.cpp has them.
using PaintImage = void*(__fastcall*)(void*, const float*, const float*, const float*, void*, size_t, uint8_t);
PaintImage g_paint_image = nullptr;
std::atomic<PaintImage> g_paint_image_too{nullptr};
void* __fastcall paint_image_hook(void* window, const float* area, const float* image, const float* radii, void* arc, size_t frame, uint8_t grey) {
    bool login = false;
    if (g_login_shown.load(std::memory_order_relaxed) && asset_login_asked() && area && area[2] >= 900) {
        float w = 0, h = 0;
        if (native_page_window_size(window, w, h))
            if (const int top = login_top(area, w, h); top >= 0) g_login_top = (std::max)(g_login_top, top), login = true;
    }
    look_at_window(window, login);      // (here, too: not every map has paint_quad)
    const PaintImage next = g_paint_image_too.load(std::memory_order_acquire);
    return (next ? next : g_paint_image)(window, area, image, radii, arc, frame, grey);
}

// Any thread, one call at a time (themes_on_pages).
void changed(const Pages& now) {
    std::array<std::shared_ptr<PageSource>, PAGES> sources{};
    for (int i = 0; i < PAGES; i++)
        if (now[i].picture && i != LOGIN) sources[i] = source_of(*now[i].picture);
    const LoginFrom from = themes_login_from();
    bool login;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        login = !(now[LOGIN] == g_now[LOGIN]);
        g_now = now;
        g_login_from = from;
        g_sources.swap(sources);
    }
    make_login(login);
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
// The page that is drawn now, for the setters (UI thread).
struct Drawn {
    bool on = false;
    Page page = SETTINGS;
    Paint paint;
    uint32_t rgba = 0;               // what the page's element is given: the theme's colour, or for a picture alone Discord's own
} g_node, g_div;
std::atomic<bool> g_server{false};   // a server is open, so the chat is a channel's

bool near_to(const uint8_t* at, uint32_t rgba) {
    float is[4], want[4];
    memcpy(is, at, 16);
    native_hsla((uint8_t*)want, rgba);
    for (int i = 0; i < 4; i++) if (!(std::abs(is[i] - want[i]) < 0.002f)) return false;
    return true;
}
// A gradient goes where the solid colour is that the element was given just now, and nowhere else. For a picture the element is
// marked: the last four bytes of a Background are never read and go with it into the rectangle that is painted for it.
constexpr uint32_t kMark = 0xc1de4a00;
bool dress(uint8_t* background, const Drawn& d) {
    if (!background || *(uint64_t*)background || !near_to(background + 8, d.rgba)) return false;
    if (d.paint.gradient()) write_gradient(background, d.paint, &native_hsla);
    if (d.paint.picture || g_can_pictures) *(uint32_t*)(background + 0x44) = kMark | (uint32_t)d.page;      // (a gradient: for title_bar)
    return true;
}
bool dress_node(uint8_t* node, const Drawn& d) {
    SEH_TRY {
        uint8_t* style = *(uint8_t**)(node + 0x10 + 0x68);
        return dress(style ? style + 0x10 + 0x150 : nullptr, d);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
bool dress_div(uint8_t* div, const Drawn& d) {
    SEH_TRY { return dress(native_div_background_at(div), d); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
void say_once(bool put) {
    static bool said = false;
    if (put || said) return;
    said = true;
    vp_log("themes: own backgrounds: an element's background isn't where it is expected, one colour in place of the gradient or picture");
}
uint8_t* __fastcall node_background_hook(uint8_t* node, u64 rgba) {
    uint8_t* r = g_node_background(node, rgba);
    if (g_node.on && (uint32_t)rgba == g_node.rgba) say_once(dress_node(r, g_node));
    return r;
}
uint8_t* __fastcall div_background_hook(uint8_t* out, uint8_t* div, u64 rgba) {
    uint8_t* r = g_div_background(out, div, rgba);
    if (g_div.on && (uint32_t)rgba == g_div.rgba) say_once(dress_div(r, g_div));
    return r;
}

// The rectangle that gpui paints for a marked background, and over it the page's picture: everything else of the page is painted
// later. paint_quad(window, &quad); the quad has its Background at +4, the bounds at +0x4c, the corners at +0x5c and the borders'
// widths at +0x6c, 0x8c bytes in all (from gpui::quad, 0xb869150 on Windows 2.0.102170 and 0x165462d0 on Linux 2.0.102204). It is
// called for every rectangle on the screen, so one without a mark goes on at once.
constexpr size_t kInQuad = 4;
using PaintQuad = u64(__fastcall*)(void*, uint8_t*, u64, u64);
PaintQuad g_paint_quad = nullptr;
// What the pictures cost where Discord paints, in the log after the first 300 paints (UI thread).
struct Cost {
    const std::chrono::steady_clock::time_point began = std::chrono::steady_clock::now();
    ~Cost() {
        using namespace std::chrono;
        static long long sum = 0, most = 0;
        static int count = 0;
        if (count >= 300) return;
        const long long took = duration_cast<microseconds>(steady_clock::now() - began).count();
        sum += took, most = (std::max)(most, took);
        if (++count == 300) vp_log("themes: a page's picture painted 300 times: %lld us each, %lld us at most", sum / 300, most);
    }
};
void paint_page_picture(void* window, uint8_t* quad, int page, u64 c, u64 d) {
    std::shared_ptr<const Picture> picture;
    std::shared_ptr<PageSource> source;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        picture = g_now[page].picture, source = g_sources[page];
    }
    PageFrame now;
    if (!picture || !source || !source->now(window, now) || now.w < 1 || now.h < 1) return;
    Cost cost;
    float area[4], corners[4];
    memcpy(area, quad + 0x4c, 16);
    memcpy(corners, quad + 0x5c, 16);
    if (!(area[2] > 0 && area[3] > 0)) return;
    const Box b = place({area[0], area[1], area[2], area[3]}, now.w, now.h, picture->contain, picture->x, picture->y);
    const float at[4] = {(float)b.x, (float)b.y, (float)b.w, (float)b.h}, square[4] = {};
    if (!inline_image_paint_in(window, area, at, picture->contain ? square : corners, now.image, now.frame) || picture->dim <= 0) return;
    // Over it once more the page's own background, as strong as the theme says.
    const float dim = (float)picture->dim;
    auto fade = [&](size_t alpha) { float a; memcpy(&a, quad + kInQuad + alpha, 4); a *= dim; memcpy(quad + kInQuad + alpha, &a, 4); };
    if (*(uint32_t*)(quad + kInQuad)) fade(0x1c + 12), fade(0x30 + 12);
    else fade(8 + 12);
    memset(quad + 0x6c, 0, 16);
    g_paint_quad(window, quad, c, d);
}
u64 __fastcall paint_quad_hook(void* window, uint8_t* quad, u64 c, u64 d) {
    look_at_window(window, false);
    uint32_t mark;
    memcpy(&mark, quad + kInQuad + 0x44, 4);
    if ((mark & ~0xffu) != kMark || (mark & 0xff) >= PAGES) return g_paint_quad(window, quad, c, d);
    memset(quad + kInQuad + 0x44, 0, 4);
    float high;
    memcpy(&high, quad + 0x4c + 12, 4);
    if (const Page page = (Page)(mark & 0xff); title_bar(page, high)) {      // one plain colour, and no second picture
        Paint paint;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            paint = g_now[page];
        }
        if (paint.gradient() && *(uint32_t*)(quad + kInQuad)) {
            memset(quad + kInQuad, 0, 0x48);
            native_hsla(quad + kInQuad + 8, flat(paint));
        }
        return g_paint_quad(window, quad, c, d);
    }
    alignas(8) uint8_t again[0x8c];          // (the quad is Discord's to change once it is painted)
    memcpy(again, quad, sizeof again);
    const u64 r = g_paint_quad(window, quad, c, d);
    cinder_no_throw("themes: a page's picture", [&] { paint_page_picture(window, again, (int)(mark & 0xff), c, d); });
    return r;
}

// Discord's drawing of a page, with the theme's background for it. `token`: the colour that Discord takes for the page.
u64 draw(Draw original, Drawn& at, const char* token, Page page, u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    Drawn now{true, page, {}, 0};
    {
        std::lock_guard<std::mutex> lk(g_mu);
        now.paint = g_now[page];
    }
    now.rgba = now.paint.set() ? flat(now.paint) : now.paint.picture ? themes_on_screen(token) : 0;
    if (!now.rgba) return original(a, b, c, d, e, f);
    ThemesDrawWith colour(token, now.paint.set() ? now.rgba : 0);
    now.on = now.paint.gradient() || now.paint.picture;
    struct Back { Drawn& at; Drawn was; ~Back() { at = was; } } back{at, at};
    at = now;
    return original(a, b, c, d, e, f);
}
u64 __fastcall settings_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    Page page;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        page = settings_page(g_now, settings_entry_shown());
    }
    return draw(g_settings, g_node, "background-base-low", page, a, b, c, d, e, f);
}
u64 chat_draw(Draw original, Page page, u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) { return draw(original, g_div, "background-base-lower", page, a, b, c, d, e, f); }
u64 __fastcall chat_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) {
    return chat_draw(g_chat, g_server.load(std::memory_order_relaxed) ? CHANNEL : DIRECT, a, b, c, d, e, f);
}
u64 __fastcall friends_hook(u64 a, u64 b, u64 c, u64 d, u64 e, u64 f) { return chat_draw(g_friends, FRIENDS, a, b, c, d, e, f); }

}  // namespace

SettingsColour::SettingsColour(int cinder) {
    static_assert(sizeof(ThemesDrawWith) <= sizeof draw_);
    Paint p;
    if (g_settings) {
        std::lock_guard<std::mutex> lk(g_mu);
        p = settings_paint(g_now, cinder);
    }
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
    // The login picture needs only this one, for the place where Discord paints it.
    if (g_can >> LOGIN & 1 && have("paint_image") && !cinder_hook("paint_image", (void*)&paint_image_hook, (void**)&g_paint_image)) g_paint_image = nullptr;
    // (paint_image: also what inline_image_paint_in draws with)
    if (have("paint_quad") && have("paint_image") && inline_images_here() && cinder_hook("paint_quad", (void*)&paint_quad_hook, (void**)&g_paint_quad))
        g_can_pictures = true;
    themes_on_pages(&changed);
    std::string on;
    for (int p = 0; p < PAGES; p++) on += std::string(p ? ", " : "") + kNames[p] + (g_can >> p & 1 ? " on" : " off");
    vp_log("themes: own backgrounds: %s, pictures %s", on.c_str(), g_can_pictures ? "on" : "off");
    if (!(g_can >> LOGIN & 1))
        vp_log("themes: the login page's background is off: %s", cinder_symbol_opt("asset_embedded_get")
               ? "Cinder's hook for Discord's pictures isn't in (the lines above say why)" : "asset_embedded_get isn't in this build's map");
}

bool also_at_paint_image(void* hook, void** orig) {
    if (!g_paint_image) return false;
    *orig = (void*)g_paint_image;
    g_paint_image_too.store((PaintImage)hook, std::memory_order_release);
    return true;
}

}  // namespace theme_pages
