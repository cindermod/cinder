// A theme's picture on the Home button (ui/theme_home.h).
//
// Discord draws the Home button as a coloured tile of 40 x 40 with one of its own SVGs in the middle, icons/Clyde.svg, and
// every SVG of its own goes through gpui's Window::paint_svg (core/inline_icons.cpp has its arguments). So that one call
// is answered with the theme's picture, as large as the tile. All else of the button stays Discord's: what a click does,
// the colour under the mouse, and the number of unread messages, which is drawn over it later.
//
// The same SVG may be drawn elsewhere, so only the one in the server list's column is taken. When it isn't found there,
// nothing changes, the Themes page says so, and the log has which of Discord's icons the column does have.
//
// Nothing that is drawn is ever freed: Discord keeps pointers to a picture until its atlas drops it. The same picture is
// made only once, and there is a limit for a theme that is edited over and over.
#include "ui/theme_home.h"
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cstring>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/ui_scale.h"

namespace {

using PaintSvg = void* (*)(void* window, const float* bounds, void* path, const uint8_t* svg, size_t len,
                           const float* transform, const float* hsla, void* app);
constexpr std::string_view kGlyph = "icons/Clyde.svg";
constexpr float kColumn = 72, kTile = 40, kRound = 12;     // at a zoom of 100%
constexpr int kSide = 128;                                 // pixels: the tile at the largest zoom, and a sharper screen
constexpr size_t kMost = 32;
constexpr ULONGLONG kWaitMs = 10000;

struct Made { std::vector<uint8_t> bgra; void* image; };

PaintSvg g_orig = nullptr;
std::atomic<void*> g_image{nullptr};       // what the button shows; null: Discord's own
std::atomic<bool> g_found{false};          // the button's SVG was drawn at least once
std::atomic<bool> g_missing{false};        // the column was drawn for a while without it
std::mutex g_mu;                           // all below
std::shared_ptr<const theme_assets::Picture> g_want;
std::vector<Made> g_made;
bool g_installed = false, g_hooked = false, g_off = false, g_full = false;
std::vector<std::string> g_others;         // UI thread only
ULONGLONG g_since = 0;                     // UI thread only

// The path of one of Discord's own SVGs, when nothing has to be freed for it: a &'static str (0x18, pointer, length) or a
// short one inside (its length, then its letters).
std::string_view plain_path(const uint8_t* s) {
    if (!s) return {};
    if (s[0] < 0x18) return {(const char*)s + 1, s[0]};
    if (s[0] != 0x18) return {};
    const char* p;
    size_t n;
    memcpy(&p, s + 8, 8);
    memcpy(&n, s + 16, 8);
    return p && n && n < 200 ? std::string_view(p, n) : std::string_view();
}

// In the middle of the server list's column, and no larger than the tile.
bool in_column(const float* b, float zoom) {
    const float x = b[0] + b[2] / 2;
    return b[0] >= 0 && x > kColumn * zoom * 0.35f && x < kColumn * zoom * 0.65f && b[2] >= 8 * zoom && b[2] <= (kTile + 1) * zoom &&
           b[3] >= 8 * zoom && b[3] <= (kTile + 1) * zoom;
}

// Another icon of the column, while the button's own was never seen.
void other(std::string_view path) {
    if (g_found.load(std::memory_order_relaxed) || g_missing.load(std::memory_order_relaxed) || path.substr(0, 6) != "icons/") return;
    const ULONGLONG now = GetTickCount64();
    if (!g_since) g_since = now;
    if (g_others.size() < 12 && std::find(g_others.begin(), g_others.end(), path) == g_others.end()) g_others.emplace_back(path);
    if (now - g_since < kWaitMs) return;
    std::string all;
    for (const std::string& o : g_others) all += (all.empty() ? "" : ", ") + o;
    vp_log("themes: icons: the Home button's own icon wasn't drawn in the server list, so a theme's can't be; drawn there: %s", all.c_str());
    g_missing = true;
}

void* svg_hook(void* window, const float* bounds, void* path, const uint8_t* svg, size_t len, const float* transform,
               const float* hsla, void* app) {
    void* image = g_image.load(std::memory_order_acquire);
    if (image && !svg && bounds) {
        const float zoom = ui_scale();
        if (in_column(bounds, zoom)) {
            const std::string_view p = plain_path((const uint8_t*)path);
            if (p == kGlyph) {
                if (!g_found.exchange(true)) vp_log("themes: icons: the Home button's icon is drawn from a theme");
                g_missing = false;
                const float side = kTile * zoom;
                const float at[4] = {bounds[0] + (bounds[2] - side) / 2, bounds[1] + (bounds[3] - side) / 2, side, side};
                if (inline_image_paint(window, at, kRound * zoom, image)) return nullptr;
            } else other(p);
        }
    }
    return g_orig(window, bounds, path, svg, len, transform, hsla, app);
}

// Under g_mu: the image for what is wanted, made when it is a new one.
void* image_for(const theme_assets::Picture& p) {
    std::vector<uint8_t> bgra = theme_assets::fitted(p, kSide, kSide, true);
    for (const Made& m : g_made) if (m.bgra == bgra) return m.image;
    if (g_made.size() >= kMost) { g_full = true; return nullptr; }
    void* image = inline_image_make(bgra.data(), kSide, kSide);
    if (image) g_made.push_back({std::move(bgra), image});
    return image;
}

// Under g_mu.
void apply() {
    if (!g_installed) return;
    g_full = false;
    void* image = nullptr;
    if (g_want && !g_off) {
        // Only from the first theme with such a picture on: without one, no call of Discord's goes through here.
        if (!g_hooked) g_hooked = inline_images_available() && cinder_hook("paint_svg", (void*)&svg_hook, (void**)&g_orig);
        if (g_hooked) image = image_for(*g_want);
        else g_off = true;
    }
    if (g_image.exchange(image, std::memory_order_acq_rel) != image) native_page_request_redraw();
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
    if (g_missing) return "the Home button's icon wasn't found on this version of Discord";
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_off) return "the Home button's icon can't be changed on this version of Discord";
    return g_full ? "the Home button's icon was changed too often: restart Discord to see it" : "";
}
