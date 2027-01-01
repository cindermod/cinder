// A page's own background (ui/theme_pages.h, .cpp): what a theme.json may say, and the picture that Discord gets for its login
// page through the hook of core/asset_overrides.cpp. Without Phoenix. Built and run by test/theme_pages_test.sh.
// With a path as its argument it only writes the picture of a gradient there, to be looked at.
#include "core/asset_overrides.cpp"
#include "ui/theme_pages.cpp"

void vp_log(const char*, ...) {}
bool cinder_plugin_enabled(const char*, bool) { return true; }
static bool g_in_map = true, g_settings_in_map = false, g_chat_in_map = false, g_friends_in_map = false;
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strncmp(name, "settings_body", 13)) return g_settings_in_map ? (uint8_t*)1 : nullptr;
    if (!strcmp(name, "rust_alloc")) return (uint8_t*)+[](size_t size, size_t) -> void* { return malloc(size); };
    if (!strncmp(name, "chat_column", 11)) return g_chat_in_map ? (uint8_t*)1 : nullptr;
    if (!strcmp(name, "friends_page")) return g_friends_in_map ? (uint8_t*)1 : nullptr;
    return g_in_map ? (uint8_t*)1 : nullptr;
}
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
static const void* g_hooked[5];
int settings_entry_shown() { return g_shown; }
void native_hsla(uint8_t* p, uint32_t rgba) { const float v[4] = {(rgba >> 24) / 255.f, (rgba >> 16 & 255) / 255.f, (rgba >> 8 & 255) / 255.f, 1}; memcpy(p, v, 16); }
static uint32_t g_was = 0, g_lower = 0x1a1a1eff, *g_lent = nullptr;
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
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
bool cinder_hook(const char* name, void* detour, void** orig) {
    if (!strcmp(name, "settings_body")) g_hooked[0] = detour, *orig = (void*)&own_body;
    else if (!strcmp(name, "settings_body_background")) g_hooked[1] = detour, *orig = (void*)&own_background;
    else if (!strcmp(name, "chat_column")) g_hooked[2] = detour, *orig = (void*)&own_area<2>;
    else if (!strcmp(name, "friends_page")) g_hooked[3] = detour, *orig = (void*)&own_area<1>;
    else if (!strcmp(name, "chat_column_background")) g_hooked[4] = detour, *orig = (void*)&own_div_background;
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
    // Fields of a newer Cinder take nothing away: the colour shows, and the card says what this one knows.
    const std::string more = "this version of Cinder only knows the background of: login;";
    CHECK(notes(R"({"login":{"background":"#102030","image":"a.png","dim":0.4}})", 1, out) == more && out[LOGIN].from == 0x102030ff);
    out = {};
    CHECK(notes(R"({"login":{"image":"a.png"}})", 0, out) == more && out == Pages{});
    CHECK(notes(R"({"login":{"background":"red","image":"a.png"}})", 0, out) == "the background could not be read of: login;" + more);
    for (const char* odd : {R"({"login":1})", R"({"login":{}})", R"({"login":{"background":7}})"})
        CHECK(notes(odd, 0, out) == "the background could not be read of: login;");
    CHECK(out == Pages{});

    // The line of a gradient has its ends where CSS has them in a box of this size.
    CHECK(login_picture({}).empty());
    CHECK(parse("#1d1426", p) && login_picture(p).find("fill=\"#1d1426\"") != std::string::npos);
    auto line = [&](int angle) {
        const std::string s = login_picture({0xff7a3dff, 0x5a2a7aff, angle});
        CHECK(s.find("stop-color=\"#ff7a3d\"") < s.find("stop-color=\"#5a2a7a\"") && s.ends_with("</svg>"));
        return s.substr(s.find("x1="), s.find("><stop") - s.find("x1="));
    };
    CHECK(line(0) == "x1=\"7200\" y1=\"9000\" x2=\"7200\" y2=\"0\"");
    CHECK(line(90) == "x1=\"0\" y1=\"4500\" x2=\"14400\" y2=\"4500\"");
    CHECK(line(180) == "x1=\"7200\" y1=\"0\" x2=\"7200\" y2=\"9000\"");
    CHECK(line(135) == "x1=\"1350\" y1=\"-1350\" x2=\"13050\" y2=\"10350\"");

    // In Discord: nothing changes until a theme says so, and its own picture is back when the theme is off.
    g_can = 0;
    g_in_map = false;
    g_orig = &own;
    asset_overrides_install();
    install();
    CHECK(g_can == 0 && asset(kLoginPicture) == "Discord's");
    g_in_map = true;
    asset_overrides_install();
    install();
    CHECK(g_can == 1 << LOGIN && asset(kLoginPicture) == "Discord's");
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

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
