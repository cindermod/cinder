// A page's own background (ui/theme_pages.h, .cpp): what a theme.json may say, and the picture that Discord gets for its login
// page through the hook of core/asset_overrides.cpp. Without Phoenix. Built and run by test/theme_pages_test.sh.
// With a path as its argument it only writes the picture of a gradient there, to be looked at.
#include "core/asset_overrides.cpp"
#include "ui/theme_pages.cpp"

void vp_log(const char*, ...) {}
bool cinder_plugin_enabled(const char*, bool) { return true; }
static bool g_in_map = true;
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "rust_alloc")) return (uint8_t*)+[](size_t size, size_t) -> void* { return malloc(size); };
    return g_in_map ? (uint8_t*)1 : nullptr;
}
// Discord's own lookup: every path is there, and its bytes are borrowed.
static uint64_t* __fastcall own(uint64_t* out, void*, const char*, size_t) {
    static const char kOwn[] = "Discord's";
    out[0] = ~0ull, out[1] = (uint64_t)kOwn, out[2] = sizeof kOwn - 1;
    return out;
}
bool cinder_hook(const char*, void*, void** orig) { *orig = (void*)&own; return true; }
static void (*g_tell)(const theme_pages::Pages&) = nullptr;
void themes_on_pages(void (*fn)(const theme_pages::Pages&)) { g_tell = fn; fn({}); }

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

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
    CHECK(notes(both, 0, out) == "no own background yet for: friends, voice;not possible in this version of Discord, the background of: login;");
    CHECK(out == Pages{});
    g_can = kDone;
    CHECK(notes(both, 1, out) == "no own background yet for: friends, voice;" && out[LOGIN].from == 0x102030ff && !out[VOICE].set());
    out = {};
    CHECK(notes(R"({"login":{"background":"red"},"<b>":{"background":"#102030"},"a":1})", 0, out) ==
          "the background could not be read of: login;2 pages that Cinder doesn't know;");
    for (const char* odd : {"[]", "1", "null", "\"login\""}) CHECK(notes(odd, 0, out) == "\"pages\" could not be read;");
    for (const char* odd : {R"({"login":1})", R"({"login":{}})", R"({"login":{"background":7}})", R"({"login":{"background":"#102030","x":1}})"})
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

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
