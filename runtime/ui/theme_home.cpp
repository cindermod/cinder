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
// Nothing that is drawn is ever freed: Discord keeps pointers to a picture until its atlas drops it. The same picture is
// made only once, and there is a limit for a theme that is edited over and over.
#include "ui/theme_home.h"
#include <windows.h>
#include <atomic>
#include <cstring>
#include <mutex>
#include <vector>
#include "core/asset_overrides.h"
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/ui_scale.h"

namespace {

// One sprite: (sprite, its state, -, bounds, -, -, window, app), and from canary 2.0.102335 on without what isn't used.
using TilePaint = void* (*)(const uint8_t* sprite, void* state, void* a3, const float* bounds, void* a5, void* a6, void* window, void* app);
using TilePaint5 = void* (*)(const uint8_t* sprite, void* state, const float* bounds, void* window, void* app);
// In a sprite (the patcher's finder checks these places): its mask, with the SVG as an Arc<[u8]>, and the mask's kind.
constexpr size_t kSvg = 0x280 + 0x18, kSvgSize = 0x280 + 0x20, kKind = 0x280 + 0x50, kArcHead = 0x10;
constexpr uint8_t kIcon = 4;
constexpr float kColumn = 72, kTile = 40, kRound = 12;     // at a zoom of 100%
constexpr int kSide = 128;                                 // pixels: the tile at the largest zoom, and a sharper screen
constexpr size_t kMost = 32;
constexpr ULONGLONG kWaitMs = 10000;

struct Made { std::vector<uint8_t> bgra; void* image; };

TilePaint g_orig = nullptr;
TilePaint5 g_orig5 = nullptr;
std::atomic<void*> g_image{nullptr};       // what the button shows; null: Discord's own
std::atomic<bool> g_found{false};          // the button's icon was drawn at least once
std::atomic<bool> g_missing{false};        // the column was drawn for a while without it
std::atomic<bool> g_unpainted{false};      // Cinder's own drawing of the picture failed the last time
std::mutex g_mu;                           // all below
std::shared_ptr<const theme_assets::Picture> g_want;
std::vector<Made> g_made;
bool g_installed = false, g_hooked = false, g_off = false, g_full = false, g_unmade = false;
ULONGLONG g_shown = 0;                     // when g_image was set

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

// The theme's picture in place of the Home button's icon. false: not that icon, or it can't be, and Discord draws its own.
bool instead(const uint8_t* sprite, const float* bounds, void* window) {
    void* image = g_image.load(std::memory_order_acquire);
    if (!image || !bounds || !home_icon(sprite)) return false;
    const float zoom = ui_scale();
    if (!in_column(bounds, zoom)) return false;
    const float side = kTile * zoom;
    const float at[4] = {bounds[0] + (bounds[2] - side) / 2, bounds[1] + (bounds[3] - side) / 2, side, side};
    const bool painted = inline_image_paint(window, at, kRound * zoom, image);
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

// Under g_mu: the image for what is wanted, made when it is a new one.
void* image_for(const theme_assets::Picture& p) {
    std::vector<uint8_t> bgra = theme_assets::fitted(p, kSide, kSide, true);
    for (const Made& m : g_made) if (m.bgra == bgra) return m.image;
    if (g_made.size() >= kMost) { g_full = true; return nullptr; }
    void* image = inline_image_make(bgra.data(), kSide, kSide);
    if (image) g_made.push_back({std::move(bgra), image});
    else {
        g_unmade = true;
        vp_log("themes: icons: the Home button's picture couldn't be made into one of Discord's");
    }
    return image;
}

// Under g_mu.
void apply() {
    if (!g_installed) return;
    g_full = g_unmade = false;
    void* image = nullptr;
    if (g_want && !g_off) {
        // Only from the first theme with such a picture on: without one, no call of Discord's goes through here.
        if (!g_hooked) g_hooked = inline_images_available() && hook();
        if (g_hooked) image = image_for(*g_want);
        else g_off = true;
    }
    if (void* before = g_image.exchange(image, std::memory_order_acq_rel); before != image) {
        if (!before) g_shown = GetTickCount64();
        native_page_request_redraw();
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
