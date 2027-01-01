// A theme's picture on the Home button (ui/theme_home.h).
//
// Discord's server list consists of tiles, and a tile of sprites (mana-gpui, blob_mask/sprite.rs): a shape in a colour, or the
// pixels of an SVG, filled with the text's colour. The Home button's icon is such an SVG, icons/Clyde.svg. Its colours don't
// count, and its bytes are kept until Discord closes, so another file in its place would be a silhouette, after a restart.
// Instead the hook is on the function that draws one sprite: the one with the Home icon is answered with the theme's picture,
// as large as the tile. All else of the button stays Discord's: what a click does, the colour under the mouse, and the number
// of unread messages, which is drawn over it later. With an app icon of Nitro the button has a picture and not this SVG, and
// keeps it.
//
// A sprite has its SVG's bytes and not its name, so they are compared with what Discord was given for that file
// (core/asset_overrides.h). The same SVG may be drawn elsewhere: only the one in the server list's column is taken. When none
// comes by, nothing changes and the Themes page says so.
//
// The button itself is a sprite of its own, right before the icon and in the same place. Under a picture that fills the tile it
// isn't drawn: two soft edges over each other would let its colour through as a thin line. And both leave a gap around the
// number of unread messages. Where and how large it is stands in the sprite, and the picture gets the same one.
//
// Nothing that is drawn is ever freed: Discord keeps pointers to a picture until its atlas drops it. The same picture is
// made only once, and there is a limit for a theme that is edited over and over.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "ui/theme_home.h"
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <deque>
#include <mutex>
#include <system_error>
#include <thread>
#include <vector>
#include "core/asset_overrides.h"
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/ui_scale.h"

bool modal_refresh_views();                                // ui/modal.cpp: these two, Windows and Linux
bool modal_redraw_rail();

namespace {

// Discord keeps what the server list looked like, and a new frame alone shows that again: so its view is told. Any thread,
// also while it draws. A whole frame as long as the list wasn't drawn yet.
void redraw_list() {
#ifdef _WIN32
    if (modal_refresh_views()) return;
#else
    if (modal_redraw_rail()) return;
#endif
    native_page_request_redraw();
}

// The same from the drawing itself, at most ten times a second: an icon that is drawn in two places in turns would otherwise ask
// for every frame. One that comes too early is asked for a little later, so the last place always gets its frame.
constexpr ULONGLONG kRedrawMs = 100;
std::atomic<ULONGLONG> g_redrawn{0};
std::atomic<bool> g_redraw_waits{false};
void redraw_list_soon() {
    const ULONGLONG since = GetTickCount64() - g_redrawn;
    if (g_redraw_waits.exchange(true)) return;
    const auto ask = [] { g_redrawn = GetTickCount64(); g_redraw_waits = false; redraw_list(); };
    if (since >= kRedrawMs) return ask();
    try {
        std::thread([ask, since] { Sleep((DWORD)(kRedrawMs - since)); ask(); }).detach();
    } catch (const std::system_error&) { g_redraw_waits = false; }
}

// One sprite: (sprite, its state, -, bounds, -, -, window, app), and from canary 2.0.102335 on without what isn't used.
using TilePaint = void* (*)(const uint8_t* sprite, void* state, void* a3, const float* bounds, void* a5, void* a6, void* window, void* app);
using TilePaint5 = void* (*)(const uint8_t* sprite, void* state, const float* bounds, void* window, void* app);
// In a sprite (the patcher's finder checks these places): its mask, with the SVG as an Arc<[u8]>, and the mask's kind.
constexpr size_t kSvg = 0x280 + 0x18, kSvgSize = 0x280 + 0x20, kKind = 0x280 + 0x50, kArcHead = 0x10;
constexpr uint8_t kShape = 3, kIcon = 4;
constexpr size_t kIconTile = 0x280 + 0x30, kShapeTile = 0x280 + 8;   // the tile, in the mask of an icon and of a shape
constexpr float kColumn = 72, kTile = 40, kRound = 12;     // at a zoom of 100%
constexpr int kSide = 128;                                 // pixels: the tile at the largest zoom, and a sharper screen
constexpr size_t kMost = 32, kMostCut = 64;
constexpr ULONGLONG kWaitMs = 10000;

// A tile, in parts of its own side (40 at a zoom of 100%): what is cut out of it at the lower right for a number, and the
// upper right for a sign. The gap's width is the number's * stretch / 20 + more.
struct Tile { uint16_t side, number_w; uint8_t number_h, stretch, more, line, disc, small_sign, sign, twice; };
static_assert(sizeof(Tile) == 12);

struct Made {
    std::vector<uint8_t> bgra;
    void* image;
    bool fills;                                             // hardly anything can be seen through
    std::vector<std::pair<uint64_t, void*>> cut;            // g_mu: the same with a gap, by gap_of()
};

TilePaint g_orig = nullptr;
TilePaint5 g_orig5 = nullptr;
std::atomic<Made*> g_image{nullptr};       // what the button shows; null: Discord's own
std::atomic<bool> g_found{false};          // the button's icon was drawn at least once
std::atomic<bool> g_missing{false};        // the column was drawn for a while without it
std::atomic<bool> g_unpainted{false};      // Cinder's own drawing of the picture failed the last time
std::mutex g_mu;                           // all below
std::shared_ptr<const theme_assets::Picture> g_want;
std::deque<Made> g_made;                   // (the places of its entries stay)
size_t g_made_cut = 0;
bool g_installed = false, g_hooked = false, g_off = false, g_full = false, g_unmade = false;
ULONGLONG g_shown = 0;                     // when g_image was set
// Where the button was drawn last. Only for the thread that draws.
struct { float x, y, side; bool known, left_out; } g_button{};

// Whether a sprite draws the Home button's icon. Every tile of every frame comes here: nearly all end at the kind or the size.
bool home_icon(const uint8_t* sprite) {
    if (!sprite || sprite[kKind] != kIcon) return false;
    uint64_t arc, size;
    memcpy(&arc, sprite + kSvg, 8);
    memcpy(&size, sprite + kSvgSize, 8);
    if (arc < 0x10000 || arc % 8 || arc >> 47 || !size) return false;
    for (size_t k = 0; const size_t n = asset_home_icon_size(k); k++)
        if (n == size) return asset_is_home_icon((const uint8_t*)arc + kArcHead, size);
    return false;
}

// In the middle of the server list's column, and no larger than the tile.
bool in_column(const float* b, float zoom) {
    const float x = b[0] + b[2] / 2;
    return b[0] >= 0 && x > kColumn * zoom * 0.35f && x < kColumn * zoom * 0.65f && b[2] >= 8 * zoom && b[2] <= (kTile + 1) * zoom &&
           b[3] >= 8 * zoom && b[3] <= (kTile + 1) * zoom;
}

void missing() {
    if (g_missing.exchange(true)) return;
    vp_log("themes: icons: the Home button's own icon wasn't drawn in the server list, so a theme's can't be (Discord %s it)",
           asset_home_icon_size() ? "has loaded" : "hasn't loaded");
}

// What is cut out of the tile: 0 for nothing, or when these aren't the numbers of a tile.
uint64_t gap_of(const uint8_t* sprite) {
    Tile t;
    memcpy(&t, sprite + kIconTile, sizeof t);
    if (t.side < 16 || t.side > 128 || t.number_w > t.side || t.number_h > t.side || t.stretch > 60 || t.more > 40 || t.disc > 1 ||
        t.small_sign > 1 || t.sign > 1 || t.twice > 1) return 0;
    const bool number = t.number_w && t.number_h && (t.stretch || t.more);
    if (!number && !t.sign) return 0;
    return (uint64_t)t.side | (number ? (uint64_t)t.number_w << 8 | (uint64_t)t.number_h << 16 | (uint64_t)t.stretch << 24 | (uint64_t)t.more << 32 : 0) |
           (uint64_t)(t.sign ? 1 + t.small_sign : 0) << 40;
}

// Takes a rectangle with round corners out of a picture of the tile. All in parts of the tile's side.
void cut_out(std::vector<uint8_t>& bgra, float side, float x, float y, float w, float h, float round) {
    const float by = kSide / side, hw = w * by / 2, hh = h * by / 2, cx = x * by + hw, cy = y * by + hh, r = std::min({round * by, hw, hh});
    for (int py = 0; py < kSide; py++)
        for (int px = 0; px < kSide; px++) {
            // How far the pixel's middle is from the edge, below 0 inside
            const float dx = std::fabs(px + 0.5f - cx) - (hw - r), dy = std::fabs(py + 0.5f - cy) - (hh - r);
            const float away = std::hypot(std::max(dx, 0.f), std::max(dy, 0.f)) + std::min(std::max(dx, dy), 0.f) - r;
            uint8_t& alpha = bgra[((size_t)py * kSide + px) * 4 + 3];
            alpha = (uint8_t)std::lround(alpha * std::clamp(away + 0.5f, 0.f, 1.f));
        }
}

// The picture with that gap, made when it is the first time. Without one when there are too many.
void* with_gap(Made& m, uint64_t gap) {
    std::lock_guard<std::mutex> lk(g_mu);
    for (const auto& [which, image] : m.cut) if (which == gap) return image;
    if (g_made_cut >= kMostCut) return m.image;
    std::vector<uint8_t> bgra = m.bgra;
    const float side = gap & 0xff, w = gap >> 8 & 0xff, h = gap >> 16 & 0xff, stretch = (gap >> 24 & 0xff) / 20.f, more = gap >> 32 & 0xff;
    if (w > 0) {
        const float gw = w * stretch + more, gh = h * stretch + more;
        cut_out(bgra, side, side - w / 2 - gw / 2, side - h / 2 - gh / 2, gw, gh, std::min(gh / 2, side / 4));
    }
    if (const int sign = gap >> 40 & 3) {
        const float s = sign == 2 ? 20 : side / 2;
        cut_out(bgra, side, side - s + 2, -2, s, s, s / 2);
    }
    void* image = inline_image_make(bgra.data(), kSide, kSide);
    if (!image) image = m.image;                           // (and not tried again in every frame)
    g_made_cut++;
    m.cut.emplace_back(gap, image);
    return image;
}

// The theme's picture in place of the Home button's icon, and nothing in place of the tile below it. false: neither, or it can't
// be, and Discord draws its own.
bool instead(const uint8_t* sprite, const float* bounds, void* window) {
    Made* made = g_image.load(std::memory_order_acquire);
    if (!made || !bounds || !sprite) return false;
    if (!home_icon(sprite)) {
        if (!g_button.known) return false;
        const float* b = bounds;
        const auto near_to = [](float a, float c) { return std::fabs(a - c) < 0.5f; };
        if (!near_to(b[0], g_button.x) || !near_to(b[2], g_button.side) || !near_to(b[3], g_button.side)) return false;
        if (!near_to(b[1], g_button.y)) {
            // The next tile, and the icon didn't come after the one that was left out: it was another button.
            if (g_button.left_out) g_button.known = g_button.left_out = false, redraw_list_soon();
            return false;
        }
        // (not a line around the button, as for the keyboard)
        return made->fills && sprite[kKind] == kShape && !sprite[kShapeTile + offsetof(Tile, line)] && (g_button.left_out = true);
    }
    const float zoom = ui_scale();
    if (!in_column(bounds, zoom)) return false;
    const float side = kTile * zoom;
    const float at[4] = {bounds[0] + (bounds[2] - side) / 2, bounds[1] + (bounds[3] - side) / 2, side, side};
    const uint64_t gap = gap_of(sprite);
    const bool painted = inline_image_paint(window, at, kRound * zoom, gap ? with_gap(*made, gap) : made->image);
    // In a new place the tile is below it for one frame. Another one follows: to draw it again when the picture failed, too.
    const bool same = g_button.known && g_button.x == at[0] && g_button.y == at[1] && g_button.side == side;
    if (painted ? !same && made->fills : g_button.known) redraw_list_soon();
    g_button = {at[0], at[1], side, painted, false};
    if (!g_found.exchange(true) && painted) vp_log("themes: icons: the Home button's icon is drawn from a theme");
    g_missing = false;
    if (g_unpainted.exchange(!painted) != !painted && !painted) vp_log("themes: icons: the Home button's picture can't be drawn, Discord's own stays");
    return painted;
}

void* tile_hook(const uint8_t* sprite, void* state, void* a3, const float* bounds, void* a5, void* a6, void* window, void* app) {
    if (instead(sprite, bounds, window)) return nullptr;
    return g_orig(sprite, state, a3, bounds, a5, a6, window, app);
}

void* tile_hook_5(const uint8_t* sprite, void* state, const float* bounds, void* window, void* app) {
    if (instead(sprite, bounds, window)) return nullptr;
    return g_orig5(sprite, state, bounds, window, app);
}

bool hook() {
    if (!asset_overrides_active()) return false;       // (then nobody knows the icon's bytes)
    if (cinder_symbol_opt("tile_paint_5")) return cinder_hook("tile_paint_5", (void*)&tile_hook_5, (void**)&g_orig5);
    return cinder_symbol_opt("tile_paint") && cinder_hook("tile_paint", (void*)&tile_hook, (void**)&g_orig);
}

// Under g_mu: what is wanted as an image, made when it is a new one.
Made* image_for(const theme_assets::Picture& p) {
    std::vector<uint8_t> bgra = theme_assets::fitted(p, kSide, kSide, true);
    for (Made& m : g_made) if (m.bgra == bgra) return &m;
    if (g_made.size() >= kMost) { g_full = true; return nullptr; }
    if (void* image = inline_image_make(bgra.data(), kSide, kSide)) {
        size_t solid = 0;
        for (size_t i = 3; i < bgra.size(); i += 4) solid += bgra[i] >= 250;
        g_made.push_back({std::move(bgra), image, solid * 4 >= (size_t)kSide * kSide * 3, {}});   // (also as a disc, or with round corners)
        return &g_made.back();
    }
    g_unmade = true;
    vp_log("themes: icons: the Home button's picture couldn't be made into one of Discord's");
    return nullptr;
}

// Under g_mu.
void apply() {
    if (!g_installed) return;
    g_full = g_unmade = false;
    Made* image = nullptr;
    if (g_want && !g_off) {
        // Only from the first theme with such a picture on: without one, no call of Discord's goes through here.
        if (!g_hooked) g_hooked = inline_images_available() && hook();
        if (g_hooked) image = image_for(*g_want);
        else g_off = true;
    }
    if (Made* before = g_image.exchange(image, std::memory_order_acq_rel); before != image) {
        if (!before) g_shown = GetTickCount64();
        redraw_list();
    }
}

}  // namespace

void theme_home_install() {
    std::lock_guard<std::mutex> lk(g_mu);
    g_installed = true;
    apply();
}

void theme_home_set(std::shared_ptr<const theme_assets::Picture> picture) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (picture == g_want) return;
    g_want = std::move(picture);
    apply();
}

const char* theme_home_note() {
    std::lock_guard<std::mutex> lk(g_mu);
    // The button's icon didn't come by for a while, and the hook can't tell
    if (g_image && !g_found && GetTickCount64() - g_shown >= kWaitMs) missing();
    if (g_missing) return "the Home button shows another icon than usual (one you chose in Discord?), so this theme's can't be there";
    if (g_unmade || (g_image && g_unpainted)) return "the Home button's icon can't be drawn: see cindercore.log";
    if (g_off) return "the Home button's icon can't be changed on this version of Discord";
    return g_full ? "the Home button's icon was changed too often: restart Discord to see it" : "";
}
