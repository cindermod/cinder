// A theme's picture on the Home button (ui/theme_home.cpp), without Discord: with stand-ins for how Discord draws an SVG and
// a picture. test/theme_home_test.sh
#include "ui/theme_home.cpp"
#include <array>
#include <cstdarg>
#include <cstdio>
#include <deque>

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_log;
void vp_log(const char* f, ...) { char b[600]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log += b; g_log += '\n'; }
static int g_redraws = 0, g_hooks = 0, g_svgs = 0, g_made_images = 0;
static bool g_makes = true;
void native_page_request_redraw() { g_redraws++; }
static bool g_pictures = true, g_paints = true;
bool inline_images_available() { return g_pictures; }
void* inline_image_make(const uint8_t* px, int w, int h) { CHECK(w == kSide && h == kSide); if (!g_makes) return nullptr; g_made_images++; static std::deque<std::array<uint8_t, 4>> all; memcpy(all.emplace_back().data(), px + (h / 2 * w + w / 2) * 4, 4); return all.back().data(); }
struct Painted { float b[4], radius; uint8_t bgra[4]; };
static std::vector<Painted> g_painted;
bool inline_image_paint(void*, const float* b, float r, void* image) {
    if (!g_paints) return false;
    Painted p{{b[0], b[1], b[2], b[3]}, r, {}};
    memcpy(p.bgra, image, 4);
    g_painted.push_back(p);
    return true;
}
// Discord's function with 9 arguments, and the wrapper Cinder calls. Discord's own icons go to the first one. Where there is
// no wrapper (g_wrapped is off), both are the one with 8.
static int g_option;
static bool g_wrapped = true;
static void* own_svg(void*, const float*, void*, const uint8_t*, size_t, const float*, const float*, void* app) { CHECK(app == &g_option); g_svgs++; return nullptr; }
static void* own_inner(void*, const float*, void*, const uint8_t*, size_t, const float*, void* option, const float*, void* app) { CHECK(option == &g_option && app == &g_option); g_svgs++; return nullptr; }
static PaintSvg g_entry = &own_svg;
static PaintSvgInner g_entry_inner = &own_inner;
uint8_t* cinder_symbol_opt(const char* name) { return g_wrapped && !strcmp(name, "paint_svg_inner") ? (uint8_t*)&own_inner : nullptr; }
bool cinder_hook(const char* name, void* detour, void** orig) {
    CHECK(std::string(name) == (g_wrapped ? "paint_svg_inner" : "paint_svg"));
    g_hooks++;
    *orig = g_wrapped ? (void*)g_entry_inner : (void*)g_entry;
    if (g_wrapped) g_entry_inner = (PaintSvgInner)detour;
    else g_entry = (PaintSvg)detour;
    return true;
}

static std::shared_ptr<theme_assets::Picture> one(uint8_t r, uint8_t g, uint8_t b) {
    auto p = std::make_shared<theme_assets::Picture>();
    p->w = p->h = 32;
    for (int i = 0; i < 32 * 32; i++) for (uint8_t v : {r, g, b, (uint8_t)255}) p->rgba.push_back(v);
    return p;
}
enum Kind { Static, Short, Shared };
static bool draw(float x, float y, float side, const char* name = "icons/Clyde.svg", Kind kind = Static, const char* svg = nullptr) {   // true: a picture
    alignas(8) uint8_t s[24] = {};
    const size_t n = strlen(name);
    static char arc[16 + 200];
    if (kind == Shared) { memcpy(arc + 16, name, n); name = arc; }
    if (kind == Short) { s[0] = (uint8_t)n; memcpy(s + 1, name, n); }
    else { s[0] = kind == Static ? 0x18 : 0x19; memcpy(s + 8, &name, 8); memcpy(s + 16, &n, 8); }
    const float b[4] = {x, y, side, side};
    const int svgs = g_svgs;
    const size_t painted = g_painted.size();
    const size_t len = svg ? strlen(svg) : 0;
    CHECK(!(g_wrapped ? g_entry_inner(nullptr, b, s, (const uint8_t*)svg, len, nullptr, &g_option, nullptr, &g_option)
                      : g_entry(nullptr, b, s, (const uint8_t*)svg, len, nullptr, nullptr, &g_option)));
    CHECK((g_svgs - svgs) + (g_painted.size() - painted) == 1);      // one of the two, never both or none
    return g_painted.size() > painted;
}

static float g_zoom = 100;
static float spacing(uint8_t) { return g_zoom; }

int main() {
    // Nothing of Discord's is touched until a theme has such a picture, and then not before Cinder can draw one
    theme_home_set(nullptr);
    const auto red = one(255, 0, 0);
    theme_home_set(red);
    CHECK(!g_hooks && !draw(26, 50, 20));
    theme_home_set(nullptr);
    theme_home_install();
    CHECK(!g_hooks && !*theme_home_note());

    theme_home_set(red);
    CHECK(g_hooks == 1 && g_redraws == 1);
    CHECK(draw(26, 50, 20));
    // As large as the button's tile, its middle where the icon's was
    Painted p = g_painted.back();
    CHECK(p.b[0] == 16 && p.b[1] == 40 && p.b[2] == 40 && p.b[3] == 40 && p.radius == 12);
    CHECK(p.bgra[0] == 0 && p.bgra[2] == 255 && p.bgra[3] == 255);
    CHECK(draw(26, 50, 20, "icons/Clyde.svg", Short));
    // The same when Discord gives the SVG's bytes along with the path
    CHECK(draw(26, 50, 20, "icons/Clyde.svg", Static, "<svg/>") && draw(26, 50, 20, "icons/Clyde.svg", Short, "<svg/>"));

    // Everything else stays Discord's own
    CHECK(!draw(26, 50, 20, "icons/Compass.svg"));
    CHECK(!draw(300, 50, 20));                                                         // the same icon in a chat
    CHECK(!draw(2, 50, 20) && !draw(56, 50, 20) && !draw(0, 50, 72) && !draw(33, 50, 6));
    CHECK(!draw(26, 50, 20, "icons/Compass.svg", Static, "<svg/>") && !draw(300, 50, 20, "icons/Clyde.svg", Static, "<svg/>"));
    CHECK(!draw(26, 50, 20, "icons/Clyde.svg", Shared));                               // one that has to be freed
    CHECK(!draw(26, 50, 20, ""));
    CHECK(!*theme_home_note());

    // Discord's zoom
    g_ui_spacing = &spacing;
    g_zoom = 200;
    CHECK(draw(52, 100, 40) && g_painted.back().b[0] == 32 && g_painted.back().b[2] == 80 && g_painted.back().radius == 24);
    CHECK(!draw(26, 50, 9));
    g_zoom = 100;

    // A picture that can't be painted: Discord's own is there
    g_paints = false;
    g_log.clear();
    CHECK(!draw(26, 50, 20) && !draw(26, 50, 20) && std::string(theme_home_note()).find("can't be drawn") != std::string::npos);
    CHECK(g_log.find("can't be drawn") != std::string::npos && g_log.find("can't be drawn") == g_log.rfind("can't be drawn"));
    g_paints = true;
    CHECK(draw(26, 50, 20) && !*theme_home_note());

    // Another theme, off, and on again: at once, and the same picture is made only once
    const int redraws = g_redraws;
    theme_home_set(one(0, 0, 255));
    CHECK(g_redraws == redraws + 1 && draw(26, 50, 20) && g_painted.back().bgra[0] == 255 && g_made_images == 2);
    theme_home_set(nullptr);
    CHECK(g_redraws == redraws + 2 && !draw(26, 50, 20));
    theme_home_set(one(255, 0, 0));
    CHECK(draw(26, 50, 20) && g_painted.back().bgra[2] == 255 && g_made_images == 2 && g_hooks == 1);
    // A theme that is edited over and over
    for (int i = 0; i < 60; i++) theme_home_set(one(1, 2, (uint8_t)i));
    CHECK(g_made_images == (int)kMost && *theme_home_note() && !draw(26, 50, 20));
    theme_home_set(one(255, 0, 0));
    CHECK(!*theme_home_note() && draw(26, 50, 20));

    // The button's icon isn't found: a note after a while, what the column has goes into the log once, and nothing else changes
    g_found = false;
    g_log.clear();
    CHECK(!draw(26, 50, 20, "icons/Home.svg") && !draw(26, 90, 20, "icons/Plus.svg") && !draw(26, 90, 20, "web/secret.svg"));
    CHECK(!*theme_home_note());
    g_since -= kWaitMs;
    CHECK(!draw(26, 50, 20, "icons/Home.svg") && !draw(26, 50, 20, "icons/Home.svg"));
    CHECK(std::string(theme_home_note()).find("wasn't found") != std::string::npos);
    CHECK(g_log.find("icons/Home.svg, icons/Plus.svg\n") != std::string::npos && g_log.find("secret") == std::string::npos && g_log.find("icons/Home") == g_log.rfind("icons/Home"));
    CHECK(draw(26, 50, 20) && !*theme_home_note());                                    // there after all

    // The icon is there, but as a path that has to be freed: Discord draws it, and that is said too
    g_found = false, g_missing = false, g_since = 0, g_others.clear(), g_log.clear();
    CHECK(!draw(26, 50, 20, "icons/Clyde.svg", Shared));
    g_since -= kWaitMs;
    CHECK(!draw(26, 50, 20, "icons/Clyde.svg", Shared) && *theme_home_note() && g_log.find("drawn there: icons/Clyde.svg\n") != std::string::npos);

    // No icon of the server list comes by at all: a note after a while, and one line
    g_found = false, g_missing = false, g_since = 0, g_others.clear(), g_log.clear();
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(!*theme_home_note() && g_log.empty());
    g_shown -= kWaitMs;
    CHECK(std::string(theme_home_note()).find("wasn't found") != std::string::npos && *theme_home_note());
    CHECK(g_log == "themes: icons: the Home button's own icon wasn't drawn in the server list, so a theme's can't be; drawn there: nothing that Cinder saw\n");
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(draw(26, 50, 20) && !*theme_home_note());

    // A picture that can't be made
    g_makes = false, g_made.clear(), g_log.clear();
    theme_home_set(one(9, 9, 9));
    CHECK(!draw(26, 50, 20) && *theme_home_note() && g_log.find("couldn't be made") != std::string::npos);
    g_makes = true;

    // Without a wrapper, paint_svg is the function itself
    g_wrapped = false, g_hooked = false, g_hooks = 0;
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(g_hooks == 1 && draw(26, 50, 20) && !draw(300, 50, 20) && !*theme_home_note());
    CHECK(draw(26, 50, 20, "icons/Clyde.svg", Static, "<svg/>") && !draw(300, 50, 20, "icons/Clyde.svg", Static, "<svg/>"));

    // A Discord where pictures can't be drawn: a note, and no hook
    g_hooked = false, g_pictures = false, g_hooks = 0;
    g_entry = &own_svg;
    theme_home_set(nullptr);
    theme_home_set(red);
    CHECK(!g_hooks && *theme_home_note() && !draw(26, 50, 20));

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
