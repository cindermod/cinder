// A page's own background (ui/theme_pages.h, .cpp): what a theme.json may say, and the picture that Discord gets for its login
// page through the hook of core/asset_overrides.cpp. Without Phoenix. Built and run by test/theme_pages_test.sh.
// With a path as its argument it only writes the picture of a gradient there, to be looked at.
#include "core/asset_overrides.cpp"
#include "ui/theme_pages.cpp"
#include "ui/page_picture.cpp"
// The picture for the next start has a test of its own (test/login_first_test.cpp).
static bool g_themes_read = true, g_login_kept = false;
LoginFrom themes_login_from() { return {{}, "", "", g_themes_read}; }
static theme_pages::PageSize g_kept_size{0, 0, 0};
static std::atomic<int> g_kept_for_next{0};
void login_first_size(int& w, int& h, int& top) { w = g_kept_size.w, h = g_kept_size.h, top = g_kept_size.top; }
static std::string g_last_kept;
bool login_first_save(const LoginFrom&, const std::string& svg) { g_last_kept = svg, g_kept_for_next++; return std::exchange(g_login_kept, false); }
static float g_window[2] = {0, 0};
static uint64_t g_clock = 1000;
namespace plat { uint64_t now_ms() { return g_clock; } }
bool native_page_window_size(const void*, float& w, float& h) { w = g_window[0], h = g_window[1]; return w > 0; }
#include <condition_variable>

#include <cstdarg>
static std::string g_log;
static std::mutex g_log_mu;      // (pictures are read on a thread)
void vp_log(const char* f, ...) {
    char b[400];
    va_list a;
    va_start(a, f), vsnprintf(b, sizeof b, f, a), va_end(a);
    std::lock_guard<std::mutex> lk(g_log_mu);
    g_log = b;
}
bool cinder_plugin_enabled(const char*, bool) { return true; }
static bool g_in_map = true, g_settings_in_map = false, g_chat_in_map = false, g_friends_in_map = false, g_quad_in_map = false;
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strncmp(name, "settings_body", 13)) return g_settings_in_map ? (uint8_t*)1 : nullptr;
    if (!strcmp(name, "rust_alloc")) return (uint8_t*)+[](size_t size, size_t) -> void* { return malloc(size); };
    if (!strncmp(name, "chat_column", 11)) return g_chat_in_map ? (uint8_t*)1 : nullptr;
    if (!strcmp(name, "friends_page")) return g_friends_in_map ? (uint8_t*)1 : nullptr;
    if (!strcmp(name, "paint_quad")) return g_quad_in_map ? (uint8_t*)1 : nullptr;
    return g_in_map ? (uint8_t*)1 : nullptr;
}
static int64_t g_shift = 8;
int64_t cinder_field_opt(const char*, int64_t absent) { return g_shift < 0 ? absent : g_shift; }
static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
// Discord's own lookup: every path is there, and its bytes are borrowed.
static uint64_t* __fastcall own(uint64_t* out, void*, const char*, size_t) {
    static const char kOwn[] = "Discord's";
    out[0] = ~0ull, out[1] = (uint64_t)kOwn, out[2] = sizeof kOwn - 1;
    return out;
}

// User Settings as Discord draws it: a root node and beside the menu the page, which takes background-base-low from the theme. Each
// has its style behind an Arc. What the settings draw comes from body() through the hooks, as in Discord.
struct Style { uint64_t counts[2]; uint8_t at[0x300]; };
struct Node { uint64_t counts[2]; uint8_t before[0x68]; Style* style; };
static Style g_styles[2];
static Node g_root{{1, 1}, {}, &g_styles[0]}, g_page{{1, 1}, {}, &g_styles[1]};
static uint32_t g_low = 0x202024ff, g_drawn = 0, g_moved = 0;      // g_moved: a Discord with its background elsewhere
static int g_shown = -1;
static const void *g_hooked[6], *g_hooked_image;
static void* __fastcall own_image_paint(void* window, const float* area, const float* image, const float*, void* arc, size_t frame, uint8_t grey) {
    return window == (void*)9 && area == image && arc == (void*)8 && frame == 7 && grey == 1 ? (void*)66 : nullptr;
}
int settings_entry_shown() { return g_shown; }
void native_hsla(uint8_t* p, uint32_t rgba) { const float v[4] = {(rgba >> 24) / 255.f, (rgba >> 16 & 255) / 255.f, (rgba >> 8 & 255) / 255.f, 1}; memcpy(p, v, 16); }
static uint32_t g_was = 0, g_lower = 0x1a1a1eff, *g_lent = nullptr;
uint32_t themes_on_screen(const char* token) { return !strcmp(token, "background-base-lower") ? g_lower : !strcmp(token, "background-base-low") ? g_low : 0; }
ThemesDrawWith::ThemesDrawWith(const char* token, uint32_t rgba) {
    if (!rgba || g_was) return;
    g_lent = !strcmp(token, "background-base-lower") ? &g_lower : !strcmp(token, "background-base-low") ? &g_low : nullptr;
    CHECK(g_lent != nullptr);
    g_was = *g_lent, *g_lent = rgba, on_ = true;
}
ThemesDrawWith::~ThemesDrawWith() { if (on_) *g_lent = g_was, g_was = 0; }
static uint8_t* __fastcall own_background(uint8_t* node, unsigned long long rgba) {
    uint8_t* at = ((Node*)node)->style->at + 0x150 + g_moved;
    memset(at, 0, 0x48);
    native_hsla(at + 8, (uint32_t)rgba);
    return node;
}
static unsigned long long __fastcall own_body(unsigned long long a, unsigned long long b, unsigned long long, unsigned long long, unsigned long long, unsigned long long) {
    CHECK(a == 11 && b == 22);
    auto set = (uint8_t* (__fastcall*)(uint8_t*, unsigned long long))g_hooked[1];
    set((uint8_t*)&g_root, 0x123456ff);
    g_drawn = g_low;
    set((uint8_t*)&g_page, g_low);
    return 33;
}

// The chat's area: a div beside the channel list in background-base-lowest, in it one in background-base-lower. A div's setter moves
// it to out, and its style is where a Div keeps it. friends_page has one in background-base-lower.
struct Div { void* first; uint8_t* style; uint8_t rest[0x78]; };
static uint8_t g_area[2][0x300];
uint8_t* native_div_background_at(uint8_t* div) { return ((Div*)div)->style + 0x150; }
static uint8_t* __fastcall own_div_background(uint8_t* out, uint8_t* div, unsigned long long rgba) {
    memcpy(out, div, sizeof(Div));
    memset(div, 0xee, sizeof(Div));
    uint8_t* at = ((Div*)out)->style + 0x150;
    memset(at, 0, 0x48);
    native_hsla(at + 8, (uint32_t)rgba);
    return out;
}
template <int kAreas> static unsigned long long __fastcall own_area(unsigned long long a, unsigned long long b, unsigned long long c, unsigned long long d, unsigned long long, unsigned long long) {
    CHECK(a == 1 && b == 2 && c == 3 && d == 4);
    auto set = (uint8_t* (__fastcall*)(uint8_t*, uint8_t*, unsigned long long))g_hooked[4];
    for (int i = 2 - kAreas; i < 2; i++) {
        Div div{nullptr, g_area[i], {}}, out{};
        CHECK(set((uint8_t*)&out, (uint8_t*)&div, i ? g_lower : 0x121214ff) == (uint8_t*)&out && out.style == g_area[i]);
    }
    g_drawn = g_lower;
    return a;
}
// The painting: what goes to the screen, in its order. A picture file is {..}: one byte for the width in the file is enough here.
static std::vector<std::string> g_painted;
static std::string g_said;                       // what the card says about a picture ("" when it was drawn again)
namespace plat { void start_thread(size_t, std::function<void()> fn) { std::thread(std::move(fn)).detach(); } }
static int g_done = 0, g_read = 0;
static std::mutex g_done_mu;
static int g_no_memory = 0;
static std::condition_variable g_done_cv;
static unsigned long long __fastcall own_quad(void* window, uint8_t* quad, unsigned long long c, unsigned long long d) {
    CHECK(window == (void*)9 && c == 5 && d == 6 && !*(uint32_t*)(quad + 0x48) && *(uint32_t*)quad == 7);
    float at[4], alpha, border;
    memcpy(at, quad + 0x4c, 16), memcpy(&alpha, quad + 4 + (*(uint32_t*)(quad + 4) ? 0x28 : 0x14), 4), memcpy(&border, quad + 0x6c, 4);
    char buf[120];
    snprintf(buf, sizeof buf, "%s %g,%g %gx%g a%.2f b%g", *(uint32_t*)(quad + 4) ? "gradient" : "colour", at[0], at[1], at[2], at[3], alpha, border);
    g_painted.push_back(buf);
    memset(quad, 0xcc, 0x8c);                     // it is moved there
    return 77;
}
bool inline_images_here() { return true; }
void inline_images_wait() {}
namespace plat {
bool decode_image(const std::string& file, uint32_t& w, uint32_t& h, std::string& rgba) {
    static std::atomic<int> at_once{0};
    struct One { One() { CHECK(!at_once++); } ~One() { at_once--; } } one;
    Sleep(file.find("slow") == std::string::npos ? 2 : 300);
    std::lock_guard<std::mutex> lk(g_done_mu);
    g_read++;
    if (file.find("no memory") != std::string::npos && g_no_memory-- > 0) throw std::bad_alloc();
    w = 200, h = 100;
    rgba.assign(200 * 100 * 4, 1);
    return file.find("broken") == std::string::npos;
}
}
static std::atomic<int> g_freed{0};
void inline_image_free(void* image) { CHECK(image == (void*)0x1234); g_freed++; }
void* inline_image_make(const uint8_t*, int w, int h) { CHECK(w == 200 && h == 100); return (void*)0x1234; }
bool inline_image_paint_in(void* window, const float* area, const float* b, const float* radii, void* image, uint32_t frame) {
    CHECK(window == (void*)9 && image == (void*)0x1234 && !frame);
    char buf[120];
    snprintf(buf, sizeof buf, "picture %g,%g %gx%g in %gx%g r%g", b[0], b[1], b[2], b[3], area[2], area[3], radii[0]);
    g_painted.push_back(buf);
    return true;
}
static std::string g_still;
void themes_page_picture(const std::shared_ptr<const std::string>&, const std::string& why, bool still) {
    std::lock_guard<std::mutex> lk(g_done_mu);
    if (still) { g_still = why; return; }
    g_said = why, g_done++;
    g_done_cv.notify_all();
}
// A GIF: one that plays shows its picture (here 100 x 200), one that can't be played is a still picture, and the card says why.
static int g_played = 0;
struct Playing : PageSource {
    bool now(void* window, PageFrame& out) override { CHECK(window == (void*)9); g_played++; out = {(void*)0x1234, 0, 100, 200}; return true; }
};
std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>& file, std::function<void(const std::string&)>, std::string& why) {
    if (file->find("huge") == std::string::npos) return std::make_shared<Playing>();
    why = "the GIF is larger than 1 x 1 pixels";
    return nullptr;
}
static bool wait_done(int n) {
    std::unique_lock<std::mutex> lk(g_done_mu);
    return g_done_cv.wait_for(lk, std::chrono::seconds(20), [&] { return g_done >= n; });
}
static std::string painted() {
    std::string all;
    for (auto& one : g_painted) all += one + "; ";
    g_painted.clear();
    return all;
}
// gpui paints an element: its background goes into a quad at 10,20 with corners of 8 and a border of 1.
static std::string paint(const uint8_t* background, float w, float h) {
    alignas(8) uint8_t quad[0x8c] = {};
    *(uint32_t*)quad = 7;                          // the kind of border
    memcpy(quad + 4, background, 0x48);
    const float at[4] = {10, 20, w, h}, corners[4] = {8, 8, 8, 8}, borders[4] = {1, 1, 1, 1};
    memcpy(quad + 0x4c, at, 16), memcpy(quad + 0x5c, corners, 16), memcpy(quad + 0x6c, borders, 16);
    CHECK(((unsigned long long (__fastcall*)(void*, uint8_t*, unsigned long long, unsigned long long))g_hooked[5])((void*)9, quad, 5, 6) == 77);
    return painted();
}
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
bool cinder_hook(const char* name, void* detour, void** orig) {
    if (!strcmp(name, "settings_body")) g_hooked[0] = detour, *orig = (void*)&own_body;
    else if (!strcmp(name, "settings_body_background")) g_hooked[1] = detour, *orig = (void*)&own_background;
    else if (!strcmp(name, "chat_column")) g_hooked[2] = detour, *orig = (void*)&own_area<2>;
    else if (!strcmp(name, "friends_page")) g_hooked[3] = detour, *orig = (void*)&own_area<1>;
    else if (!strcmp(name, "chat_column_background")) g_hooked[4] = detour, *orig = (void*)&own_div_background;
    else if (!strcmp(name, "paint_quad")) g_hooked[5] = detour, *orig = (void*)&own_quad;
    else if (!strcmp(name, "paint_image")) g_hooked_image = detour, *orig = (void*)&own_image_paint;
    else *orig = (void*)&own;
    return true;
}
static void (*g_tell)(const theme_pages::Pages&) = nullptr;
void themes_on_pages(void (*fn)(const theme_pages::Pages&)) { g_tell = fn; fn({}); }


static std::string asset(const char* path) {
    uint64_t out[3] = {};
    hook_get(out, nullptr, path, strlen(path));
    std::string s((const char*)out[1], out[2]);
    if (out[0] != ~0ull) free((void*)out[1]);
    return s;
}

int main(int argc, char** argv) {
    using namespace theme_pages;
    Paint p;
    if (argc > 1) {
        CHECK(parse("linear-gradient(135deg, #ff7a3d, #5a2a7a)", p));
        FILE* f = fopen(argv[1], "wb");
        return !f || fputs(login_picture(p).c_str(), f) < 0 || fclose(f);
    }
    CHECK(parse("#1d1426", p) && p.from == 0x1d1426ff && !p.gradient());
    CHECK(parse("#000000", p) && p.set() && p.from == 0xff);
    CHECK(parse("linear-gradient(135deg, #ff7a3d, #5A2A7A)", p) && p.angle == 135 && p.from == 0xff7a3dff && p.to == 0x5a2a7aff);
    CHECK(parse("Linear-Gradient(0DEG,#ff7a3d,  #5a2a7a)", p) && p.angle == 0 && p.gradient());
    CHECK(parse("linear-gradient(360deg, #ff7a3d, #5a2a7a)", p) && p.angle == 360);
    const Paint before = p;
    for (const char* bad : {"", "#", "#1d142", "#1d14267", "#1d142g", "1d1426", " #1d1426", "#1d1426 ", "red", "linear-gradient(", "linear-gradient()",
                            "linear-gradient(135deg", "linear-gradient(135deg,", "linear-gradient(135deg, #ff7a3d", "linear-gradient(135deg, #ff7a3d)",
                            "linear-gradient(135deg, #ff7a3d, #5a2a7a", "linear-gradient(135deg, #ff7a3d, #5a2a7a) ", "linear-gradient(135deg, #ff7a3d #5a2a7a)",
                            "linear-gradient(361deg, #ff7a3d, #5a2a7a)", "linear-gradient(1350deg, #ff7a3d, #5a2a7a)", "linear-gradient(-45deg, #ff7a3d, #5a2a7a)",
                            "linear-gradient(135, #ff7a3d, #5a2a7a)", "linear-gradient(135deg, #ff7a3d, #5a2a7a, #000000)", "radial-gradient(135deg, #ff7a3d, #5a2a7a)",
                            "linear-gradient(135deg, #ff7a3d, #5a2a7a)\"/><script>",
                            "linear-gradient(135deg,                                                     #ff7a3d, #5a2a7a)"}) {
        CHECK(!parse(bad, p));
        CHECK(p == before);     // and nothing is half read
    }

    // What the Themes page says about it.
    auto notes = [](const char* text, int shown, Pages& out) {
        std::vector<std::string> n;
        CHECK(load(nlohmann::json::parse(text), out, n) == shown);
        std::string all;
        for (auto& one : n) all += one + ";";
        return all;
    };
    Pages out{};
    const char* both = R"({"login":{"background":"#102030"},"voice":{"background":"#102030"},"friends":{"background":"#102030"}})";
    g_can = 0;
    CHECK(notes(both, 0, out) == "no own background yet for: voice;not possible in this version of Discord, the background of: friends, login;");
    CHECK(out == Pages{});
    g_can = kDone;
    g_can = 1 << LOGIN;
    CHECK(notes(both, 1, out) == "no own background yet for: voice;not possible in this version of Discord, the background of: friends;" && out[LOGIN].from == 0x102030ff && !out[VOICE].set());
    out = {};
    CHECK(notes(R"({"login":{"background":"red"},"<b>":{"background":"#102030"},"a":1})", 0, out) ==
          "the background could not be read of: login;2 pages that Cinder doesn't know;");
    for (const char* odd : {"[]", "1", "null", "\"login\""}) CHECK(notes(odd, 0, out) == "\"pages\" could not be read;");
    // Fields of a newer Cinder take nothing away: the colour shows, and the card says that there is more.
    const std::string more = "this version of Cinder doesn't know everything that the theme has for: login;";
    CHECK(notes(R"({"login":{"background":"#102030","blur":4}})", 1, out) == more && out[LOGIN].from == 0x102030ff);
    out = {};
    CHECK(notes(R"({"login":{"blur":4}})", 0, out) == more && out == Pages{});

    // Pictures: what a file is counts by its content, and its size before anything is unpacked.
    auto png = [](int w, int h) { return std::string("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0", 18) + (char)(w >> 8) + (char)w + std::string(2, 0) + (char)(h >> 8) + (char)h + "rest"; };
    const std::string gif("GIF89a\x80\x02\x68\x01", 10), jpeg("\xff\xd8\xff\xe0\0\x04..\xff\xff\xc2\0\x0b\x08\x04\x38\x07\x80\3...", 22);
    Picture m;
    CHECK(measure(png(1920, 1080), m).empty() && m.kind == Picture::PNG && m.w == 1920 && m.h == 1080);
    CHECK(measure(gif, m).empty() && m.kind == Picture::GIF && m.w == 640 && m.h == 360);
    CHECK(measure(jpeg, m).empty() && m.kind == Picture::JPEG && m.w == 1920 && m.h == 1080);
    CHECK(measure(png(3840, 2160), m).empty() && !measure(png(4097, 1), m).empty() && !measure(png(4000, 4000), m).empty() && !measure(png(0, 5), m).empty());
    for (const std::string& whole : {png(640, 360), gif, jpeg})
        for (size_t n = 0; n < whole.size() - (whole[1] == 'P' ? 4 : 0); n++) { Picture cut; if (measure(whole.substr(0, n), cut).empty()) CHECK(whole == jpeg && cut.w == 1920); }
    CHECK(!measure("<svg/>", m).empty() && !measure(std::string("\xff\xd8\xff\xe0\0\0\0\0\0\0", 10), m).empty());
    double fx = 9, fy = 9;
    CHECK(parse_focus("50% 30%", fx, fy) && fx == 0.5 && fy == 0.3 && parse_focus("0% 100%", fx, fy) && fx == 0 && fy == 1);
    for (const char* bad : {"", "50%", "50 30", "50% 30", "101% 0%", "-1% 0%", "50%  30%", "50% 30% ", "1000% 0%", "center"}) CHECK(!parse_focus(bad, fx, fy));
    auto same = [](Box b, double x, double y, double w, double h) { return std::abs(b.x - x) + std::abs(b.y - y) + std::abs(b.w - w) + std::abs(b.h - h) < 1e-6; };
    CHECK(same(place({10, 20, 100, 100}, 200, 100, false, 0.5, 0.5), -40, 20, 200, 100) && same(place({10, 20, 100, 100}, 200, 100, false, 1, 0), -90, 20, 200, 100));
    CHECK(same(place({10, 20, 100, 100}, 200, 100, true, 0.5, 0.5), 10, 45, 100, 50) && same(place({10, 20, 100, 100}, 200, 100, true, 0, 1), 10, 70, 100, 50));

    std::map<std::string, std::string> files{{"assets/a.png", png(200, 100)}, {"assets/b.gif", gif}, {"assets/text.png", "text"}};
    for (int i = 0; i < 3; i++) files["assets/big" + std::to_string(i) + ".png"] = png(200, 100) + std::string((2 << 20) - 28, (char)('0' + i));
    int reads = 0;
    const Read read = [&](const std::string& path, size_t max, std::string& text) -> std::string {
        reads++;
        if (!files.count(path)) return "it isn't there";
        if (files[path].size() > max) return "too big";
        text = files[path];
        return "";
    };
    auto pictures = [&](const char* text, int shown) {
        std::vector<std::string> n;
        out = {};
        CHECK(load(nlohmann::json::parse(text), out, n, read) == shown);
        std::string all;
        for (auto& one : n) all += one + ";";
        return all;
    };
    g_can = kDone, g_can_pictures = true;
    CHECK(pictures(R"({"settings":{"background":"#102030","image":"assets/a.png","fit":"contain","focus":"50% 30%","dim":0.4},"friends":{"image":"assets/a.png"}})", 2).empty());
    CHECK(reads == 1 && out[SETTINGS].from == 0x102030ff && !out[FRIENDS].set() && out[FRIENDS].any() && out[FRIENDS].picture->file == out[SETTINGS].picture->file);
    CHECK(out[SETTINGS].picture->contain && out[SETTINGS].picture->y == 0.3 && out[SETTINGS].picture->dim == 0.4 && !out[FRIENDS].picture->contain && out[FRIENDS].picture->dim == 0);
    for (const char* bad : {R"("image":7)", R"("image":"assets/text.png")", R"("image":"assets/gone.png")", R"("image":"icons/a.png")", R"("image":"assets/../a.png")", R"("image":"assets/a.svg")",
                            R"("image":"assets/a.png","fit":"fill")", R"("image":"assets/a.png","focus":"center")", R"("image":"assets/a.png","dim":1.5)", R"("image":"assets/a.png","dim":"1")"}) {
        const std::string with = std::string(R"({"settings":{"background":"#102030",)") + bad + "}}";
        CHECK(pictures(with.c_str(), 1).starts_with("the picture of settings can't be used: ") && out[SETTINGS].set() && !out[SETTINGS].picture);      // the colour stays
        CHECK(pictures((std::string(R"({"settings":{)") + bad + "}}").c_str(), 0).starts_with("the picture of settings") && out == Pages{});
    }
    CHECK(pictures(R"({"settings":{"image":"assets/big0.png"},"channel":{"image":"assets/big1.png"},"friends":{"image":"assets/big2.png"}})", 2) ==
          "the picture of settings can't be used: the theme's pictures are too big together;");
    g_can_pictures = false;
    CHECK(pictures(R"({"settings":{"background":"#102030","image":"assets/a.png"},"login":{"image":"assets/a.png"}})", 2) == "no pictures in this version of Discord, only colours, for: settings;");
    CHECK(out[LOGIN].picture && !out[SETTINGS].picture);
    CHECK(login_picture(out[LOGIN]).find("fill=\"#000000\"") != std::string::npos);
    CHECK(pictures(R"x({"login":{"background":"linear-gradient(90deg, #ff7a3d, #5a2a7a)","image":"assets/b.gif","fit":"contain","focus":"0% 0%","dim":0.25}})x", 1).empty());
    const std::string photo = login_picture(out[LOGIN], {1440, 900});
    const std::string embedded = "<image x=\"0\" y=\"0\" width=\"14400\" height=\"8100\" preserveAspectRatio=\"none\" href=\"data:image/gif;base64,R0lGODlhgAJoAQ==\"/>"
                                 "<rect width=\"14400\" height=\"9000\" fill=\"url(#g)\" opacity=\"0.25\"/></svg>";
    CHECK(photo.ends_with(embedded));
    CHECK(base64("").empty() && base64("a") == "YQ==" && base64("ab") == "YWI=" && base64("abc") == "YWJj");
    {
        std::vector<std::string> n;
        out = {};
        CHECK(load(nlohmann::json::parse(R"({"login":{"image":"assets/a.png"}})"), out, n) == 0 && n.size() == 1);      // a .json file alone
    }
    out = {};
    for (const char* odd : {R"({"login":1})", R"({"login":{}})", R"({"login":{"background":7}})"})
        CHECK(notes(odd, 0, out) == "the background could not be read of: login;");
    CHECK(out == Pages{});

    // The line of a gradient has its ends where CSS has them in a box of this size.
    CHECK(login_picture({}).empty());
    CHECK(parse("#1d1426", p) && login_picture(p).find("fill=\"#1d1426\"") != std::string::npos);
    auto line = [&](int angle) {
        const std::string s = login_picture({0xff7a3dff, 0x5a2a7aff, angle}, {1440, 900});
        CHECK(s.find("stop-color=\"#ff7a3d\"") < s.find("stop-color=\"#5a2a7a\"") && s.ends_with("</svg>"));
        return s.substr(s.find("x1="), s.find("><stop") - s.find("x1="));
    };
    CHECK(line(0) == "x1=\"7200\" y1=\"9000\" x2=\"7200\" y2=\"0\"");
    CHECK(line(90) == "x1=\"0\" y1=\"4500\" x2=\"14400\" y2=\"4500\"");
    CHECK(line(180) == "x1=\"7200\" y1=\"0\" x2=\"7200\" y2=\"9000\"");
    CHECK(line(135) == "x1=\"1350\" y1=\"-1350\" x2=\"13050\" y2=\"10350\"");

    // It has the shape of the page that it is stretched over, and what is round in a picture stays so.
    PageSize size;
    CHECK(login_size(1280, 800, 32, size) && size.w == 1280 && size.h == 768 && !login_size(899, 800, 32, size) && !login_size(1280, 449, 32, size) && !login_size(NAN, 800, 32, size) && size.w == 1280);
    CHECK(login_size(1280, 752, 80, size) && size.h == 672 && !login_size(1280, 752, -1, size) && !login_size(1280, 752, 201, size));
    {
        // Discord's login picture goes from side to side and to the bottom edge; nothing else is taken for it.
        auto top = [](float x, float y, float w, float h) { const float area[4] = {x, y, w, h}; return login_top(area, 1280, 752); };
        CHECK(top(0, 32, 1280, 720) == 32 && top(0, 80, 1280, 672) == 80 && top(0, 79.6f, 1280, 672.4f) == 80 && top(0, 0, 1280, 752) == 0);
        CHECK(top(72, 32, 1208, 720) == -1 && top(0, 80, 1280, 600) == -1 && top(0, 300, 1280, 452) == -1 && top(0, 32, NAN, 720) == -1);
    }
    {
        Paint with{0x102030ff};
        Picture square;
        square.file = std::make_shared<const std::string>("x"), square.w = square.h = 500, square.kind = Picture::PNG;
        with.picture = std::make_shared<const Picture>(square);
        for (const PageSize page : {PageSize{1280, 768}, PageSize{1920, 1008}, PageSize{940, 420, 80}, PageSize{900, 1400}})
            for (const Paint& one : {Paint{0x102030ff}, Paint{0xff7a3dff, 0x5a2a7aff, 135}, with}) {
                const std::string s = login_picture(one, page), wide = std::to_string(page.w), high = std::to_string(page.h);
                CHECK(s.find(" width=\"" + wide + "\" height=\"" + high + "\" data-top=\"" + std::to_string(page.top) + "\" viewBox=\"0 0 " + wide) != std::string::npos);
                PageSize was;
                CHECK(login_size(s, was) && was.w == page.w && was.h == page.h && was.top == page.top);
            }
        CHECK(login_picture(with, {1920, 1008}).find("<image x=\"0\" y=\"-456\" width=\"1920\" height=\"1920\"") != std::string::npos);
        for (const char* odd : {"", "<svg>", "<svg width=\"1280\">", "<svg width=\"1\" height=\"1\">", "<svg width=\"-1280\" height=\"768\">", "<svg width=\"99999999\" height=\"768\">"}) CHECK(!login_size(odd, size));
    }

    // In Discord: nothing changes until a theme says so, and its own picture is back when the theme is off.
    g_can = 0, g_can_pictures = false;
    g_in_map = false;
    g_orig = &own;
    asset_overrides_install();
    install();
    CHECK(g_can == 0 && g_log.find("login page's background is off: asset_embedded_get isn't in this build's map") != std::string::npos);
    CHECK(asset(kLoginPicture) == "Discord's");
    g_in_map = true;
    install();              // the function is there, the hook isn't: the log doesn't blame the map
    CHECK(g_can == 0 && g_log.find("login page's background is off: Cinder's hook") != std::string::npos);
    asset_overrides_install();
    install();
    CHECK(g_can == 1 << LOGIN && g_log.find("login on, ") != std::string::npos);
    CHECK(asset(kLoginPicture) == "Discord's");
    Pages on{};
    on[LOGIN] = {0xff7a3dff, 0x5a2a7aff, 135};
    g_tell(on);
    CHECK(asset(kLoginPicture) == login_picture(on[LOGIN]) && asset("auth/wordmark.svg") == "Discord's");
    CHECK(asset_overrides_set(R"({"auth/welcome-background.svg":{"data":"a plugin's"}})"));
    CHECK(asset(kLoginPicture) == "a plugin's");
    CHECK(asset_overrides_set("{}") && asset(kLoginPicture) == login_picture(on[LOGIN]));
    on[LOGIN] = {0x102030ff};
    g_tell(on);
    CHECK(asset(kLoginPicture).find("#102030") != std::string::npos);
    g_tell({});
    CHECK(asset(kLoginPicture) == "Discord's");
    // A picture kept from the last start stays until the themes are read, and goes then if none of them has one.
    CHECK(asset_overrides_theme(kLoginPicture, "<svg kept/>"));
    g_login_kept = true, g_themes_read = false;
    install();
    CHECK(asset(kLoginPicture) == "<svg kept/>");
    g_themes_read = true;
    g_tell({});
    CHECK(asset(kLoginPicture) == "Discord's");

    // The settings. Cinder's own pages have their own, and without one that of the settings.
    g_settings_in_map = true;
    install();
    CHECK(g_can == (1 << LOGIN | 1 << SETTINGS | 1 << PLUGINS | 1 << THEMES));
    auto draw = [&](const Pages& p, int shown) {
        g_tell(p);
        g_shown = shown;
        CHECK(((unsigned long long (__fastcall*)(unsigned long long, unsigned long long, unsigned long long, unsigned long long, unsigned long long, unsigned long long))g_hooked[0])(11, 22, 0, 0, 0, 0) == 33);
        CHECK(g_low == 0x202024ff);      // the theme's colour is back
        float root[4], want[4];
        memcpy(root, g_styles[0].at + 0x158, 16);
        native_hsla((uint8_t*)want, 0x123456ff);
        CHECK(!memcmp(root, want, 16) && !g_styles[0].at[0x150]);      // the other node is as Discord draws it
        return g_drawn;
    };
    const uint8_t* background = g_styles[1].at + 0x150;
    Pages s{};
    CHECK(draw(s, -1) == 0x202024ff);
    s[SETTINGS] = {0x1d1426ff};
    s[THEMES] = {0x334455ff};
    CHECK(draw(s, -1) == 0x1d1426ff && draw(s, 0) == 0x1d1426ff && draw(s, 1) == 0x1d1426ff && draw(s, 2) == 0x334455ff);
    CHECK(!background[0]);
    CHECK(draw({}, -1) == 0x202024ff);
    {
        g_tell(s);
        SettingsColour bar(2);
        CHECK(g_low == 0x334455ff);
        SettingsColour inside(-1);
        CHECK(g_low == 0x334455ff);
    }
    CHECK(g_low == 0x202024ff);
    s[SETTINGS] = {0xff7a3dff, 0x5a2a7aff, 135};
    CHECK(flat(s[SETTINGS]) == 0xd6664cff && draw(s, -1) == 0xd6664cff);
    uint8_t want[0x48] = {1};
    const float angle = 135, last = 1;
    memcpy(want + 0x18, &angle, 4);
    native_hsla(want + 0x1c, 0xff7a3dff);
    native_hsla(want + 0x30, 0x5a2a7aff);
    memcpy(want + 0x40, &last, 4);
    CHECK(!memcmp(background, want, sizeof want));
    CHECK(draw(s, 2) == 0x334455ff && !background[0]);
    g_moved = 0x60;
    memset(g_styles[1].at, 7, sizeof g_styles[1].at);
    CHECK(draw(s, -1) == 0xd6664cff && background[0] == 7);     // nothing is written where the colour isn't
    g_moved = 0;
    CHECK(flat({0x000000ff, 0xffffffff, 180}) == 0x000000ff && flat({0x000000ff, 0xffffffff, 0}) == 0xffffffff && flat({0x000000ff, 0xffffffff, 90}) == 0x808080ff);

    // Channels, direct messages and Friends.
    g_chat_in_map = true, g_settings_in_map = false;
    install();
    CHECK(g_can >> CHANNEL & 1 && g_can >> DIRECT & 1 && !(g_can >> FRIENDS & 1) && !(g_can >> VOICE & 1));     // Canary has no friends_page
    g_friends_in_map = true;
    install();
    CHECK(g_can >> FRIENDS & 1);
    auto area = [&](int hook) {
        CHECK(((unsigned long long (__fastcall*)(unsigned long long, unsigned long long, unsigned long long, unsigned long long, unsigned long long, unsigned long long))g_hooked[hook])(1, 2, 3, 4, 0, 0) == 1);
        CHECK(g_lower == 0x1a1a1eff);
        return g_drawn;
    };
    Pages c{};
    g_tell(c);
    CHECK(area(2) == 0x1a1a1eff && area(3) == 0x1a1a1eff);
    CHECK(!server_open(true) && !server_open(false));       // no page has its own: nothing to draw again
    c[CHANNEL] = {0x112233ff};
    c[DIRECT] = {0xff7a3dff, 0x5a2a7aff, 135};
    c[FRIENDS] = {0x445566ff};
    g_tell(c);
    CHECK(area(3) == 0x445566ff && !g_area[1][0x150]);
    CHECK(area(2) == 0xd6664cff && !memcmp(g_area[1] + 0x150, want, sizeof want) && !g_area[0][0x150]);      // the outer one stays
    CHECK(server_open(true) && !server_open(true));
    CHECK(area(2) == 0x112233ff && !g_area[1][0x150]);
    CHECK(server_open(false));
    g_tell({});
    CHECK(area(2) == 0x1a1a1eff && !g_area[1][0x150]);
    CHECK(g_low == 0x202024ff);

    // A picture made smaller: colours without what can't be seen, and its shape stays.
    {
        int w = 0, h = 0;
        std::string two("\xff\0\0\xff\0\xff\0\0", 8), wide;
        std::vector<uint8_t> px = page_picture_fitted(two, 2, 1, w, h);
        CHECK(w == 2 && h == 1 && px[0] == 0 && px[2] == 255 && px[3] == 255 && px[7] == 0);
        for (int i = 0; i < 3840 * 4; i += 2) wide += two;
        px = page_picture_fitted(wide, 3840, 4, w, h);
        CHECK(w == 1920 && h == 2 && px.size() == 1920 * 2 * 4 && px[0] == 0 && px[1] == 0 && px[2] == 255 && px[3] == 127);
        std::string full;
        for (int i = 0; i < 1080 * 1081; i++) full += "\1\2\3\4";
        px = page_picture_fitted(full, 1080, 1081, w, h);
        CHECK(w == 1079 && h == 1080 && px.back() == 4 && px[0] == 3 && px[px.size() - 2] == 1);
    }

    // Pictures behind pages. The page's rectangle first, the picture on it, and over that the page's colour again as strong as it says.
    CHECK(!g_can_pictures);
    // A map without paint_quad: the login picture still gets the shape of its page.
    {
        CHECK(g_hooked_image && !g_hooked[5]);
        Pages l{};
        l[LOGIN] = {0xff7a3dff, 0x5a2a7aff, 135};
        g_tell(l);
        g_window[0] = 1280, g_window[1] = 752;
        const float at[4] = {0, 80, 1280, 672};
        for (int i = 0; i < 3; i++) {
            g_clock += 1001;
            CHECK(((void* (__fastcall*)(void*, const float*, const float*, const float*, void*, size_t, uint8_t))g_hooked_image)((void*)9, at, at, at, (void*)8, 7, 1) == (void*)66);
        }
        const std::string want_svg = login_picture(l[LOGIN], {1280, 672, 80});
        for (int i = 0; i < 400 && asset(kLoginPicture) != want_svg; i++) Sleep(5);
        CHECK(asset(kLoginPicture) == want_svg);
        g_tell({});
        g_login_page = {}, g_login_top = -1, g_clock += 60000;
    }
    g_quad_in_map = g_settings_in_map = true;
    install();
    CHECK(g_can_pictures);
    auto picture = [&](const std::string& bytes, double dim, bool contain = false) {
        Picture one;
        one.file = std::make_shared<const std::string>(bytes), one.w = 200, one.h = 100, one.dim = dim, one.contain = contain;
        return std::make_shared<const Picture>(one);
    };
    Pages q{};
    g_tell(q);
    area(2);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; ");
    q[CHANNEL] = {0x112233ff}, q[CHANNEL].picture = picture("one", 0.4);
    q[FRIENDS].picture = picture("one", 0, true);
    q[SETTINGS] = {0xff7a3dff, 0x5a2a7aff, 135}, q[SETTINGS].picture = picture("one", 0.5);
    g_tell(q);
    CHECK(wait_done(1) && g_said.empty() && g_read == 1);      // the same file is unpacked once
    server_open(true);
    CHECK(area(2) == 0x112233ff);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; picture -40,20 200x100 in 100x100 r8; colour 10,20 100x100 a0.40 b0; ");
    CHECK(paint(g_area[0] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; ");          // not behind the other area
    CHECK(paint(g_area[1] + 0x150, 0, 100) == "colour 10,20 0x100 a1.00 b1; ");
    CHECK(area(3) == 0x1a1a1eff && paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; picture 10,45 100x50 in 100x100 r0; ");    // Discord's own colour
    CHECK(draw(q, -1) == 0xd6664cff && paint(background, 600, 300) == "gradient 10,20 600x300 a1.00 b1; picture 10,20 600x300 in 600x300 r8; gradient 10,20 600x300 a0.50 b0; ");
    // The bar over the page has one plain colour: no second picture, and no gradient that starts anew.
    CHECK(draw(q, -1) == 0xd6664cff && paint(background, 945, 49) == "colour 10,20 945x49 a1.00 b1; " && paint(background, 340, 98) == "colour 10,20 340x98 a1.00 b1; ");
    {
        const Pages kept = q;
        q[SETTINGS].picture = nullptr;
        g_tell(q);
        CHECK(draw(q, -1) == 0xd6664cff && paint(background, 945, 49) == "colour 10,20 945x49 a1.00 b1; " && paint(background, 945, 669) == "gradient 10,20 945x669 a1.00 b1; ");
        q = kept;
        q[SETTINGS] = {}, q[SETTINGS].picture = kept[SETTINGS].picture;
        CHECK(draw(q, -1) == 0x202024ff && paint(background, 945, 49) == "colour 10,20 945x49 a1.00 b1; ");
        q = kept;
        g_tell(q);
    }
    server_open(false);
    CHECK(area(2) == 0x1a1a1eff && paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; ");          // direct messages have none
    server_open(true);
    area(2);
    uint8_t still_there[0x48];
    memcpy(still_there, g_area[1] + 0x150, sizeof still_there);
    g_tell({});
    CHECK(paint(still_there, 100, 100) == "colour 10,20 100x100 a1.00 b1; ");               // the theme went off since it was built
    q = {}, q[CHANNEL].picture = picture("broken", 0);
    g_tell(q);
    CHECK(wait_done(2) && g_said == "a broken picture");
    area(2);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; ");
    // One that no theme needs any more is given back, one that is still needed isn't.
    for (int i = 0; i < 400 && g_freed < 1; i++) Sleep(5);       // (as below: the thread that read it may still have it)
    CHECK(g_freed == 1);                    // ("one", when the theme went off)
    for (int i = 0; i < 20; i++) {
        q[CHANNEL].picture = picture("more" + std::to_string(i), 0);
        g_tell(q);
        CHECK(wait_done(3 + i) && g_said.empty());
    }
    for (int i = 0; i < 400 && g_freed < 20; i++) Sleep(5);      // (the thread that unpacked the last one may still have it)
    CHECK(g_freed == 20);
    const int unpacked = g_read;
    q[CHANNEL].picture = picture("more19", 0.5), q[FRIENDS].picture = picture("more19", 0);
    g_tell(q);
    CHECK(g_read == unpacked && g_freed == 20);
    // The same theme read again: its login picture isn't made anew, and the chat isn't drawn again.
    CHECK(Paint{}.picture == nullptr && q[CHANNEL] == q[CHANNEL] && !(q[CHANNEL] == q[FRIENDS]) && !(q[CHANNEL] == Paint{}));
    Paint again = q[CHANNEL];
    again.picture = picture("more19", 0.5);
    CHECK(again == q[CHANNEL] && again.picture != q[CHANNEL].picture);
    again.picture = picture("more18", 0.5);
    CHECK(!(again == q[CHANNEL]));
    q[DIRECT].picture = picture("more19", 0.5);
    g_tell(q);
    CHECK(server_open(false) == false && server_open(true) == false);
    // Where the graphics memory can't be given back, there is an end to them. Broken ones don't count.
    g_shift = -1;
    for (int i = 0; i < 13; i++) {
        std::mutex m;
        std::condition_variable said;
        std::string why;
        auto s = page_source_still(std::make_shared<const std::string>("broken " + std::to_string(i)), 200, 100, [&](const std::string& w) { std::lock_guard<std::mutex> lk(m); why = w; said.notify_all(); });
        std::unique_lock<std::mutex> lk(m);
        CHECK(said.wait_for(lk, std::chrono::seconds(5), [&] { return !why.empty(); }) && why == "a broken picture");
    }
    for (int i = 0; i < 13; i++) {
        std::string why = "nothing yet";
        std::mutex m;
        std::condition_variable said;
        auto s = page_source_still(std::make_shared<const std::string>("old map " + std::to_string(i)), 200, 100, [&](const std::string& w) { std::lock_guard<std::mutex> lk(m); why = w; said.notify_all(); });
        std::unique_lock<std::mutex> lk(m);
        CHECK(said.wait_for(lk, std::chrono::seconds(5), [&] { return why != "nothing yet"; }) && why.empty() == (i < 12));
    }
    g_shift = 8;
    q = {};
    q[CHANNEL].picture = picture("one", 0);
    g_tell(q);
    CHECK(wait_done(23));
    area(2);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; picture -40,20 200x100 in 100x100 r8; ");

    // A GIF: the one that plays, and the still picture where it can't.
    auto gif_of = [&](const char* bytes) { Picture g = *picture(bytes, 0); g.kind = Picture::GIF; return std::make_shared<const Picture>(g); };
    q[CHANNEL].picture = gif_of("moves");
    g_tell(q);
    area(2);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; picture 10,-30 100x200 in 100x100 r8; " && g_played == 1 && g_still.empty());
    q[CHANNEL].picture = gif_of("huge");
    g_tell(q);
    CHECK(wait_done(24) && g_still == "the GIF is larger than 1 x 1 pixels");
    area(2);
    CHECK(paint(g_area[1] + 0x150, 100, 100) == "colour 10,20 100x100 a1.00 b1; picture -40,20 200x100 in 100x100 r8; " && g_played == 1);

    // The login picture follows the window: once it has kept its size for a moment, also when Discord doesn't paint again.
    {
        g_login_rest = 100;
        Pages l{};
        l[LOGIN] = {0xff7a3dff, 0x5a2a7aff, 135};
        g_tell(l);
        auto look = [&](float w, float h) {
            alignas(8) uint8_t quad[0x8c] = {};
            g_window[0] = w, g_window[1] = h, g_clock += 1001;
            *(uint32_t*)quad = 7;
            ((unsigned long long (__fastcall*)(void*, uint8_t*, unsigned long long, unsigned long long))g_hooked[5])((void*)9, quad, 5, 6);
        };
        auto is = [&](PageSize page) {
            for (int i = 0; i < 400 && asset(kLoginPicture) != login_picture(l[LOGIN], page); i++) Sleep(5);
            return asset(kLoginPicture) == login_picture(l[LOGIN], page);
        };
        CHECK(is({}));
        // Its picture is unpacked before Discord gets it, on a thread of its own: a switch doesn't wait for that, and until then
        // all stays as it was. One that isn't whole never gets there: its page keeps the colour, and the card says why.
        {
            auto with = [&](const char* file, uint32_t colour = 0x112233ff) {
                Pages b{};
                b[LOGIN] = {colour};
                b[LOGIN].picture = picture(file, 0);
                return b;
            };
            auto comes = [&](const std::string& svg) {
                for (int i = 0; i < 400 && asset(kLoginPicture) != svg; i++) Sleep(5);
                return asset(kLoginPicture) == svg;
            };
            auto rests = [] { for (int i = 0; i < 400; i++) { { std::lock_guard<std::mutex> lk(g_look_mu); if (!g_looking) return true; } Sleep(5); } return false; };
            auto quick = [&](const Pages& p) {
                const auto began = std::chrono::steady_clock::now();
                g_tell(p);
                return std::chrono::steady_clock::now() - began < std::chrono::milliseconds(150);
            };
            const std::string plain = login_picture({0x112233ff}), before = login_picture(l[LOGIN]);
            int done = g_done;
            g_tell(with("broken login"));
            CHECK(comes(plain) && rests() && g_done == done + 1 && g_said == "a broken picture" && g_last_kept == plain);
            g_tell(l);
            CHECK(asset(kLoginPicture) == before);                                    // a gradient is there at once
            const Pages slow = with("slow login");
            const std::string slow_svg = login_picture(slow[LOGIN]);
            CHECK(quick(slow) && asset(kLoginPicture) == before && g_last_kept == before);
            CHECK(comes(slow_svg) && rests() && g_last_kept == slow_svg);
            int read = g_read;
            g_tell(with("slow login", 0x445566ff));
            CHECK(asset(kLoginPicture) == login_picture(with("slow login", 0x445566ff)[LOGIN]) && g_read == read);      // the same one isn't unpacked again
            // On, off and on before it is done, and on and off: the last one counts.
            const Pages more = with("slow more");
            const std::string more_svg = login_picture(more[LOGIN]);
            CHECK(quick(more) && quick({}) && asset(kLoginPicture) == "Discord's" && g_last_kept.empty() && quick(more));
            CHECK(comes(more_svg) && rests() && g_last_kept == more_svg);
            const Pages third = with("slow third");
            CHECK(quick(third));
            Sleep(60);
            CHECK(quick({}) && rests() && asset(kLoginPicture) == "Discord's" && g_last_kept.empty());
            const Pages fourth = with("slow fourth"), fifth = with("slow fifth");
            CHECK(quick(fourth));
            Sleep(60);                                       // (the fourth is being unpacked by now)
            CHECK(quick(fifth));
            CHECK(comes(login_picture(fifth[LOGIN])) && rests() && asset(kLoginPicture) == login_picture(fifth[LOGIN]) && g_last_kept == login_picture(fifth[LOGIN]));
            CHECK(quick(more) && quick(l) && asset(kLoginPicture) == before && rests() && asset(kLoginPicture) == before && g_last_kept == before);
            // The picture kept from the last start stays until the new one was looked at.
            g_tell({});
            CHECK(asset_overrides_theme(kLoginPicture, "<svg kept/>"));
            g_login_kept = true;
            CHECK(quick(slow) && asset(kLoginPicture) == "<svg kept/>" && comes(slow_svg) && rests());
            // Several pages with pictures of their own: one after the other (decode_image above counts them).
            {
                Pages many = with("slow login too");
                many[CHANNEL].picture = picture("slow one", 0), many[DIRECT].picture = picture("slow two", 0), many[FRIENDS].picture = picture("slow three", 0);
                done = g_done;
                CHECK(quick(many) && wait_done(done + 3) && comes(login_picture(many[LOGIN])) && rests());
            }
            // No memory for it is said, and the next time it is tried again.
            g_no_memory = 1, done = g_done;
            const Pages large = with("no memory");
            g_tell(large);
            CHECK(comes(plain) && rests() && g_done == done + 1 && g_said == "no memory for it");
            g_tell(large);
            CHECK(comes(login_picture(large[LOGIN])) && rests() && g_done == done + 1);
            g_tell(l);
        }
        {
            LargeWindow w;
            const int a = 0, b = 0;
            CHECK(w.is(&a, 1000, 10000) && !w.is(&b, 1000, 11000) && !w.is(&b, 900, 14999) && w.is(&a, 800, 15000));
            CHECK(w.is(&b, 801, 15001) && !w.is(&a, 800, 15002));
            w.paints(&b, 19000), w.paints(&a, 23000);
            CHECK(!w.is(&a, 800, 23999) && w.is(&a, 800, 24000) && !w.is(&b, 800, 24001));      // it was closed: the smaller one counts
        }
        int before_look = g_kept_for_next;
        look(1280, 800), look(1290, 800);
        look(1920, 1040);                         // somebody drags its edge, and back again
        look(1900, 1030), look(300, 200), look(0, 0), look(1280, 800);
        Sleep(400);
        CHECK(g_kept_for_next == before_look && is({}));
        for (float w = 1400; w < 1900; w += 50) look(w, 1040), Sleep(20);        // (longer than it has to rest)
        CHECK(g_kept_for_next == before_look);
        look(1920, 1040);                         // one look is enough: nothing is painted after it
        CHECK(is({1920, 1008}) && g_kept_for_next == before_look + 1);
        look(1920, 1040), look(1920, 1040);
        Sleep(400);
        CHECK(g_kept_for_next == before_look + 1);
        // A strip over the page takes some of its height. Discord paints its picture below it, and from then on Cinder knows.
        auto paints = [&](float x, float y, float w, float h) {
            const float at[4] = {x, y, w, h};
            CHECK(((void* (__fastcall*)(void*, const float*, const float*, const float*, void*, size_t, uint8_t))g_hooked_image)((void*)9, at, at, at, (void*)8, 7, 1) == (void*)66);
        };
        look(1280, 752);
        CHECK(is({1280, 720}) && g_kept_for_next == before_look + 2);
        paints(100, 80, 1000, 672), paints(0, 0, 40, 40);
        Sleep(400);
        CHECK(g_kept_for_next == before_look + 2);
        paints(0, 80, 1280, 672);                 // once, right after a look, and then the page rests
        CHECK(is({1280, 672, 80}));
        Sleep(400);
        CHECK(g_kept_for_next == before_look + 3);
        // Somebody closes the strip. It's there again at the next start, which is when the picture is seen: it keeps its shape.
        paints(0, 32, 1280, 720), look(1280, 752), paints(0, 0, 1280, 752), look(1280, 752);
        Sleep(400);
        CHECK(is({1280, 672, 80}) && g_kept_for_next == before_look + 3);
        look(1920, 1040);
        CHECK(is({1920, 960, 80}));
        // A start without it, where the page can go up to the window's edge.
        g_login_top = -1;
        paints(0, 0, 1920, 1040);
        CHECK(is({1920, 1040, 0}));
        g_login_top = -1;
        paints(0, 32, 1920, 1008);
        look(1920, 1040), look(1920, 1040);
        CHECK(is({1920, 1008}));
        // What else wants to see the pictures gets them all, and calls Discord's own.
        static void* (__fastcall* own_image)(void*, const float*, const float*, const float*, void*, size_t, uint8_t) = nullptr;
        static int too = 0;
        CHECK(also_at_paint_image((void*)+[](void* a, const float* b, const float* c, const float* d, void* e, size_t f, uint8_t g) -> void* { too++; return own_image(a, b, c, d, e, f, g); }, (void**)&own_image));
        paints(0, 0, 40, 40);
        CHECK(too == 1);
        g_tell({});
        CHECK(asset(kLoginPicture) == "Discord's");
        look(1280, 800), look(1280, 800);      // without a login picture nobody looks
        Sleep(50);
        g_tell(l);
        CHECK(is({1920, 1008}));
        g_tell({});
    }

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
