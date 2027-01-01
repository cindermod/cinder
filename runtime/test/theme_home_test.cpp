// A theme's picture on the Home button (ui/theme_home.cpp), without Discord: with stand-ins for how Discord loads a file, and
// draws one sprite of a tile and a picture. test/theme_home_test.sh
#include "ui/theme_home.cpp"
#include <array>
#include <cstdarg>
#include <cstdio>
#include <deque>

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_log;
void vp_log(const char* f, ...) { char b[600]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log += b; g_log += '\n'; }
static std::atomic<int> g_redraws{0};
static int g_hooks = 0, g_svgs = 0, g_made_images = 0;
static bool g_makes = true;
static int g_frames = 0;                        // (of g_redraws) a frame that shows the server list as it was
static bool g_list_drawn = false;
void native_page_request_redraw() { g_redraws++, g_frames++; }
bool modal_redraw_rail() { if (g_list_drawn) g_redraws++; return g_list_drawn; }
static bool g_pictures = true, g_paints = true;
bool inline_images_available() { return g_pictures; }
void* inline_image_make(const uint8_t* px, int w, int h) { CHECK(w == kSide && h == kSide); if (!g_makes) return nullptr; g_made_images++; static std::deque<std::vector<uint8_t>> all; return all.emplace_back(px, px + w * h * 4).data(); }
struct Painted {
    float b[4], radius;
    uint8_t bgra[4];                 // in the middle
    const uint8_t* px;
    int alpha(float x, float y) const { return px[((int)(y * kSide / 40) * kSide + (int)(x * kSide / 40)) * 4 + 3]; }      // in a tile of 40
};
static std::vector<Painted> g_painted;
bool inline_image_paint(void*, const float* b, float r, void* image) {
    if (!g_paints) return false;
    Painted p{{b[0], b[1], b[2], b[3]}, r, {}, (const uint8_t*)image};
    memcpy(p.bgra, p.px + (kSide / 2 * kSide + kSide / 2) * 4, 4);
    g_painted.push_back(p);
    return true;
}
// Discord's function that draws one sprite, in its two forms (g_five: canary 2.0.102335 on), and the one that gives it a file.
static int g_state, g_window, g_app, g_other;
static bool g_five = false, g_known = true;
static void* own_tile(const uint8_t*, void* state, void* a3, const float*, void* a5, void* a6, void* window, void* app) {
    CHECK(state == &g_state && a3 == &g_other && a5 == &g_other && a6 == &g_other && window == &g_window && app == &g_app);
    g_svgs++;
    return &g_app;
}
static void* own_tile_5(const uint8_t*, void* state, const float*, void* window, void* app) {
    CHECK(state == &g_state && window == &g_window && app == &g_app);
    g_svgs++;
    return &g_app;
}
static TilePaint g_entry = &own_tile;
static TilePaint5 g_entry5 = &own_tile_5;
static std::string g_file = "<svg>home</svg>";
constexpr uint64_t kNone = 0xfffffffffffffffeull;
static uint64_t* own_get(uint64_t* out, void*, const char* path, size_t len) {
    static const std::string compass = "<svg>sweet</svg>";
    const std::string_view p(path, len);
    const std::string* f = p == "icons/Clyde.svg" ? &g_file : p == "icons/Other.svg" ? &compass : nullptr;
    out[0] = f ? ~0ull : kNone, out[1] = f ? (uint64_t)f->data() : 1, out[2] = f ? f->size() : 77;
    return out;
}
using Get = uint64_t* (*)(uint64_t*, void*, const char*, size_t);
static Get g_get = &own_get;
static std::string load(const char* path) {
    uint64_t out[3];
    g_get(out, nullptr, path, strlen(path));
    return out[0] == kNone ? "" : std::string((const char*)out[1], out[2]);
}
bool cinder_plugin_enabled(const char*, bool) { return false; }
uint8_t* cinder_symbol_opt(const char* name) {
    static uint8_t some;
    const std::string n = name;
    if (n == "asset_embedded_get" || n == "tile_paint") return n == "tile_paint" && (g_five || !g_known) ? nullptr : &some;
    return n == "tile_paint_5" && g_five && g_known ? &some : nullptr;
}
bool cinder_hook(const char* name, void* detour, void** orig) {
    if (!strcmp(name, "asset_embedded_get")) { *orig = (void*)g_get; g_get = (Get)detour; return true; }
    CHECK(std::string(name) == (g_five ? "tile_paint_5" : "tile_paint"));
    g_hooks++;
    *orig = g_five ? (void*)g_entry5 : (void*)g_entry;
    if (g_five) g_entry5 = (TilePaint5)detour;
    else g_entry = (TilePaint)detour;
    return true;
}

static std::shared_ptr<theme_assets::Picture> one(uint8_t r, uint8_t g, uint8_t b) {
    auto p = std::make_shared<theme_assets::Picture>();
    p->w = p->h = 32;
    for (int i = 0; i < 32 * 32; i++) for (uint8_t v : {r, g, b, (uint8_t)255}) p->rgba.push_back(v);
    return p;
}
// A sprite as Discord has it: the icon's bytes behind the 16 bytes of an Arc, in a block that ends right after them.
struct Sprite {
    std::vector<uint64_t> arc;
    alignas(8) uint8_t mem[0x338] = {};
    Sprite(const std::string& svg, uint8_t kind = 4) : arc(2 + (svg.size() + 7) / 8) {
        memcpy(arc.data() + 2, svg.data(), svg.size());
        set(arc.data(), svg.size(), kind);
    }
    void set(const void* p, size_t n, uint8_t kind) { memcpy(mem + 0x298, &p, 8); memcpy(mem + 0x2a0, &n, 8); mem[0x2d0] = kind; }
};
static bool draw(const Sprite& s, float x, float y, float side) {   // true: a picture
    const float b[4] = {x, y, side, side};
    const int svgs = g_svgs;
    const size_t painted = g_painted.size();
    void* r = g_five ? g_entry5(s.mem, &g_state, b, &g_window, &g_app)
                     : g_entry(s.mem, &g_state, &g_other, b, &g_other, &g_other, &g_window, &g_app);
    CHECK((g_svgs - svgs) + (g_painted.size() - painted) == 1);      // one of the two, never both or none
    CHECK(!r == (g_painted.size() > painted));
    return g_painted.size() > painted;
}
// A sprite that has nothing drawn for it
static bool left_out(const Sprite& s, float x, float y, float side) {
    const float b[4] = {x, y, side, side};
    const int svgs = g_svgs;
    const size_t painted = g_painted.size();
    if (g_five) g_entry5(s.mem, &g_state, b, &g_window, &g_app);
    else g_entry(s.mem, &g_state, &g_other, b, &g_other, &g_other, &g_window, &g_app);
    CHECK(g_painted.size() == painted);
    return g_svgs == svgs;
}
// The same icon on a tile with these numbers (side, number's width, height, stretch, more, line, disc, small sign, sign, twice)
static Sprite on_tile(Tile t) { Sprite s("<svg>home</svg>"); memcpy(s.mem + 0x2b0, &t, sizeof t); return s; }
static Sprite shape(uint8_t line = 0) { Sprite s("", 3); s.mem[0x288 + 7] = line; return s; }
static bool draw(float x, float y, float side) { return draw(Sprite("<svg>home</svg>"), x, y, side); }

// Long enough that no frame is still to be asked for, and the next one is asked for at once
static void settle() { Sleep(2 * kRedrawMs + 50); }

static float g_zoom = 100;
static float spacing(uint8_t) { return g_zoom; }

int main() {
    // What Discord loads stays as it is, and only the one file is kept
    asset_overrides_install();
    CHECK(asset_overrides_active() && load("icons/Other.svg") == "<svg>sweet</svg>" && load("icons/None.svg").empty() && !asset_home_icon_size());
    { const std::string had = g_file; g_file.clear(); CHECK(load("icons/Clyde.svg").empty() && !asset_home_icon_size()); g_file = had; }
    CHECK(load("icons/Clyde.svg") == g_file && asset_home_icon_size() == g_file.size() && !asset_home_icon_size(1));
    CHECK(load("icons/Clyde.svg") == g_file && !asset_home_icon_size(1) && asset_is_home_icon(g_file.data(), g_file.size()));
    CHECK(!asset_is_home_icon(g_file.data(), g_file.size() - 1) && !asset_is_home_icon("<svg>sweet</svg>", 15));

    // Nothing of Discord's is touched until a theme has such a picture, and then not before Cinder can draw one
    theme_home_set(nullptr);
    const auto red = one(255, 0, 0);
    theme_home_set(red);
    CHECK(!g_hooks && !draw(26, 50, 20));
    theme_home_set(nullptr);
    theme_home_install();
    CHECK(!g_hooks && !*theme_home_note());

    theme_home_set(red);
    CHECK(g_hooks == 1 && g_redraws == 1 && g_frames == 1);
    g_list_drawn = true;                                                               // from here on its view is told
    CHECK(draw(26, 50, 20));
    // As large as the button's tile, its middle where the icon's was
    Painted p = g_painted.back();
    CHECK(p.b[0] == 16 && p.b[1] == 40 && p.b[2] == 40 && p.b[3] == 40 && p.radius == 12);
    CHECK(p.bgra[0] == 0 && p.bgra[2] == 255 && p.bgra[3] == 255);
    CHECK(draw(16, 40, 40) && g_painted.back().b[0] == 16 && g_painted.back().b[2] == 40);   // a sprite as large as the tile

    // Everything else stays Discord's own
    CHECK(!draw(Sprite("<svg>sweet</svg>"), 26, 50, 20) && !draw(Sprite("<svg>hxme</svg>"), 26, 50, 20));   // another icon, also of the same size
    for (int kind = 0; kind < 256; kind++) CHECK(draw(Sprite("<svg>home</svg>", (uint8_t)kind), 26, 50, 20) == (kind == 4));
    CHECK(!draw(300, 50, 20));                                                         // the same icon in a chat
    CHECK(!draw(2, 50, 20) && !draw(56, 50, 20) && !draw(0, 50, 72) && !draw(33, 50, 6));
    Sprite odd("<svg>home</svg>");
    for (const void* p : {(const void*)nullptr, (const void*)8, (const void*)0x10001, (const void*)~7ull}) { odd.set(p, 15, 4); CHECK(!draw(odd, 26, 50, 20)); }
    odd.set(odd.arc.data(), 0, 4);
    CHECK(!draw(odd, 26, 50, 20));
    CHECK(!*theme_home_note());

    // A plugin's own file in its place: that one is the Home button's icon then, and the one before it still is
    g_file = "<svg>a plugin's</svg>";
    CHECK(!draw(Sprite(g_file), 26, 50, 20) && load("icons/Clyde.svg") == g_file && draw(Sprite(g_file), 26, 50, 20) && draw(26, 50, 20));
    for (int i = 0; i < 9; i++) { g_file = "<svg>" + std::string(i + 40, 'x') + "</svg>"; load("icons/Clyde.svg"); }
    CHECK(asset_home_icon_size(3) && !asset_home_icon_size(4) && draw(26, 50, 20));

    // Discord's zoom
    g_ui_spacing = &spacing;
    g_zoom = 200;
    CHECK(draw(52, 100, 40) && g_painted.back().b[0] == 32 && g_painted.back().b[2] == 80 && g_painted.back().radius == 24);
    CHECK(!draw(26, 50, 9));
    g_zoom = 100;

    // The gap around a number, which Discord cuts out of the button and of its icon: 4 wider and higher, in the corner
    CHECK(draw(on_tile({40, 0, 0, 20, 4}), 16, 40, 40) && g_painted.back().alpha(39, 39) == 255);
    CHECK(draw(on_tile({40, 16, 16, 20, 4}), 16, 40, 40));
    p = g_painted.back();
    CHECK(p.alpha(32, 32) == 0 && p.alpha(39, 32) == 0 && p.alpha(23, 32) == 0 && p.alpha(21, 32) == 255 && p.alpha(32, 21) == 255 && p.alpha(23, 23) == 255);
    CHECK(p.alpha(20, 20) == 255 && p.alpha(5, 5) == 255 && p.bgra[2] == 255);
    { bool soft = false; for (int i = 0; i < kSide * kSide; i++) soft |= p.px[i * 4 + 3] > 20 && p.px[i * 4 + 3] < 235; CHECK(soft); }
    const int made_cut = g_made_images;
    CHECK(draw(on_tile({40, 16, 16, 20, 4}), 16, 40, 40) && g_painted.back().px == p.px && g_made_images == made_cut);      // made once
    CHECK(draw(on_tile({40, 28, 16, 20, 4}), 16, 40, 40) && g_painted.back().alpha(12, 32) == 0 && g_painted.back().alpha(8, 32) == 255);
    CHECK(draw(on_tile({40, 0, 0, 20, 4, 0, 0, 0, 1}), 16, 40, 40) && g_painted.back().alpha(32, 8) == 0 && g_painted.back().alpha(32, 32) == 255);
    // Not the numbers of a tile: no gap
    for (Tile t : {Tile{0, 16, 16, 20, 4}, Tile{9999, 16, 16, 20, 4}, Tile{40, 41, 16, 20, 4}, Tile{40, 16, 200, 20, 4}, Tile{40, 16, 16, 61, 4},
                   Tile{40, 16, 16, 20, 99}, Tile{40, 16, 16, 20, 4, 0, 2}, Tile{40, 16, 16, 20, 4, 0, 0, 0, 7}, Tile{40, 16, 16, 20, 4, 0, 0, 0, 0, 9}})
        CHECK(draw(on_tile(t), 16, 40, 40) && g_painted.back().alpha(32, 32) == 255 && g_painted.back().alpha(32, 8) == 255);

    // The button's own tile under a picture that fills it isn't drawn, but only there, and only while the icon follows it
    settle();
    int asked = g_redraws;
    CHECK(draw(16, 40, 40) && g_redraws == asked && left_out(shape(), 16, 40, 40) && draw(16, 40, 40) && g_redraws == asked);
    CHECK(!left_out(shape(), 16, 88, 40) && !left_out(shape(), 300, 40, 40) && !left_out(shape(), 16, 40, 20) && !left_out(shape(1), 16, 40, 40));
    for (int kind = 0; kind < 256; kind++) CHECK(left_out(Sprite("", (uint8_t)kind), 16, 40, 40) == (kind == 3) && draw(16, 40, 40));
    CHECK(g_redraws == asked);
    // The list moved: one more frame, and no more once it stands still
    CHECK(!left_out(shape(), 16, 30, 40) && draw(16, 30, 40) && g_redraws == asked + 1 && left_out(shape(), 16, 30, 40) && draw(16, 30, 40) && g_redraws == asked + 1);
    settle();
    // Another button is there now (the next tile comes, and no icon did): it is drawn from the next frame on
    CHECK(left_out(shape(), 16, 30, 40) && !left_out(shape(), 16, 78, 40) && g_redraws == asked + 2);
    CHECK(!left_out(shape(), 16, 30, 40) && !left_out(shape(), 16, 78, 40) && g_redraws == asked + 2);
    // The icon in two places in turns: ten frames a second at most, and the last place still gets one
    settle();
    asked = g_redraws;
    const ULONGLONG from = GetTickCount64();
    while (GetTickCount64() - from < 450) { draw(16, 40, 40); draw(16, 90, 40); Sleep(1); }
    CHECK(g_redraws >= asked + 2 && g_redraws <= asked + 6);
    settle();
    asked = g_redraws;
    settle();
    CHECK(g_redraws == asked);
    draw(16, 40, 40), draw(16, 50, 40);
    CHECK(g_redraws == asked + 1);
    settle();
    CHECK(g_redraws == asked + 2);
    // A sign on nothing: the button's colour is around it
    auto sign = one(0, 255, 0);
    for (size_t i = 0; i < sign->rgba.size() / 3; i++) if (i % 4 == 3) sign->rgba[i] = 0;
    theme_home_set(sign);
    asked = g_redraws;
    CHECK(draw(16, 40, 40) && !left_out(shape(), 16, 40, 40) && draw(16, 40, 40) && g_redraws == asked);
    theme_home_set(red);
    CHECK(draw(16, 40, 40) && left_out(shape(), 16, 40, 40));
    theme_home_set(nullptr);
    CHECK(!left_out(shape(), 16, 40, 40));
    theme_home_set(red);
    // It can't be painted any more: the tile is back, with one redraw
    settle();
    asked = g_redraws, g_paints = false;
    CHECK(!draw(16, 40, 40) && g_redraws == asked + 1 && !left_out(shape(), 16, 40, 40) && !draw(16, 40, 40) && g_redraws == asked + 1);
    g_paints = true;
    CHECK(draw(16, 40, 40));

    // A picture that can't be painted: Discord's own is there
    g_paints = false;
    g_log.clear();
    CHECK(!draw(26, 50, 20) && !draw(26, 50, 20) && std::string(theme_home_note()).find("can't be drawn") != std::string::npos);
    CHECK(g_log.find("can't be drawn") != std::string::npos && g_log.find("can't be drawn") == g_log.rfind("can't be drawn"));
    g_paints = true;
    CHECK(draw(26, 50, 20) && !*theme_home_note());

    // Another theme, off, and on again: at once, and the same picture is made only once
    settle();
    const int redraws = g_redraws, before = g_made_images;
    theme_home_set(one(0, 0, 255));
    CHECK(g_redraws == redraws + 1 && draw(26, 50, 20) && g_painted.back().bgra[0] == 255 && g_made_images == before + 1);
    theme_home_set(nullptr);
    CHECK(g_redraws == redraws + 2 && !draw(26, 50, 20));
    theme_home_set(one(255, 0, 0));
    CHECK(draw(26, 50, 20) && g_painted.back().bgra[2] == 255 && g_made_images == before + 1 && g_hooks == 1);
    // A theme that is edited over and over
    for (int i = 0; i < 60; i++) theme_home_set(one(1, 2, (uint8_t)i));
    CHECK(g_made.size() == kMost && *theme_home_note() && !draw(26, 50, 20));
    theme_home_set(one(255, 0, 0));
    CHECK(!*theme_home_note() && draw(26, 50, 20));

    // The button has another icon (an app icon of Nitro): a note after a while, and one line
    g_found = false, g_log.clear();
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(!draw(Sprite("<svg>sweet</svg>"), 26, 50, 20) && !*theme_home_note() && g_log.empty());
    g_shown -= kWaitMs;
    CHECK(std::string(theme_home_note()).find("another icon than usual") != std::string::npos && *theme_home_note());
    CHECK(g_log == "themes: icons: the Home button's own icon wasn't drawn in the server list, so a theme's can't be (Discord has loaded it)\n");
    CHECK(draw(26, 50, 20) && !*theme_home_note());                                    // there after all

    // A picture that can't be made
    g_makes = false, g_made.clear(), g_log.clear();
    theme_home_set(one(9, 9, 9));
    CHECK(!draw(26, 50, 20) && *theme_home_note() && g_log.find("couldn't be made") != std::string::npos);
    g_makes = true;

    // The form with 5 arguments
    g_five = true, g_hooked = false, g_hooks = 0;
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(g_hooks == 1 && draw(26, 50, 20) && !draw(300, 50, 20) && !draw(Sprite("<svg>sweet</svg>"), 26, 50, 20) && !*theme_home_note());

    // A map without the function: a note, and no hook
    g_known = g_hooked = false, g_hooks = 0, g_entry5 = &own_tile_5;
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(!g_hooks && std::string(theme_home_note()).find("can't be changed") != std::string::npos && !draw(26, 50, 20));
    g_known = true, g_five = false;

    // A Discord where pictures can't be drawn: a note, and no hook
    g_hooked = false, g_pictures = false, g_hooks = 0;
    g_entry = &own_tile;
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(!g_hooks && *theme_home_note() && !draw(26, 50, 20));

    CHECK(g_frames == 1 && g_redraws > 9);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
