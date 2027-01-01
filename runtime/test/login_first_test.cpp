// The login picture that is kept for the next start of Discord (ui/login_first.h), with real files and without Discord: when it is
// used, when it isn't, and what Discord gets before, during and after. Built and run by test/login_first_test.sh.
#include "core/asset_overrides.cpp"
#include "ui/login_first.cpp"
#include <cstdarg>
#include <functional>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

static std::string g_log;
void vp_log(const char* fmt, ...) {
    static std::mutex mu;
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(mu);
    g_log += std::string(buf) + "\n";
}
static fs::path g_root;
static nlohmann::json g_enabled = nlohmann::json::array();
static int g_writes = 0, g_removes = 0;
std::wstring native_page_cinder_dir() { return cinder_wide(g_root.native()); }
nlohmann::json cinder_setting(const char*, const char*) { return g_enabled; }
bool cinder_plugin_enabled(const char*, bool) { return false; }
uint64_t plat::now_ms() { return GetTickCount64(); }
void cinder_file_put(const fs::path& path, std::string text) { g_writes++; std::ofstream(path, std::ios::binary) << text; }
void cinder_file_remove(const fs::path& path) { g_removes++; fs::remove(path); }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "rust_alloc")) return (uint8_t*)+[](size_t size, size_t) -> void* { return malloc(size); };
    return (uint8_t*)1;
}
static uint64_t* __fastcall own(uint64_t* out, void*, const char*, size_t) {
    static const char kOwn[] = "Discord's";
    out[0] = ~0ull, out[1] = (uint64_t)kOwn, out[2] = sizeof kOwn - 1;
    return out;
}
bool cinder_hook(const char*, void*, void** orig) { *orig = (void*)&own; return true; }

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string asks() {      // Discord, for its login picture
    uint64_t out[3];
    hook_get(out, nullptr, theme_pages::kLoginPicture, strlen(theme_pages::kLoginPicture));
    std::string got((const char*)out[1], out[2]);
    if (out[0] != ~0ull) free((void*)out[1]);
    return got;
}
static void put(const fs::path& p, const std::string& text) { fs::create_directories(p.parent_path()); std::ofstream(p, std::ios::binary) << text; }
static std::string read(const fs::path& p) { std::ifstream f(p, std::ios::binary); return {std::istreambuf_iterator<char>(f), {}}; }
static void start() {            // Discord is started again
    asset_overrides_theme(theme_pages::kLoginPicture, "");
    g_mark.clear(), g_sum = 0, g_given = g_saved = false;
    g_log.clear();
}

int main() {
    char made[] = "/tmp/cinder-login-first-test.XXXXXX";
    if (!mkdtemp(made)) return 2;
    g_root = fs::path(made) / "J\xc3\xb6rg \xe6\x97\xa5";
    const fs::path themes = g_root / "themes", file = g_root / "login-picture.bin";
    put(themes / "Dusk.ctheme", "a package"), put(themes / "D\xc3\xa4mmer/theme.json", "{}"), put(themes / "D\xc3\xa4mmer/assets/a.png", "a picture");
    const std::string svg = "<svg>one</svg>", other = "<svg>two</svg>";
    asset_overrides_install();

    // Too early to know Cinder's folder: a file where Discord was started is none of ours, and the log says so.
    {
        const fs::path known = std::exchange(g_root, fs::path()), was = fs::current_path();
        fs::create_directories(known), fs::current_path(known);
        put(known / "login-picture.bin", "somebody's");
        start();
        login_first_load();
        CHECK(asks() == "Discord's" && g_log.find("Cinder's folder isn't known yet") != std::string::npos);
        fs::remove("login-picture.bin"), fs::current_path(was);
        g_root = known;
    }

    // None: nothing happens, and nothing is said.
    start();
    login_first_load();
    CHECK(asks() == "Discord's" && g_log.find("login picture of the last start") == std::string::npos);
    CHECK(!login_first_save({{}, "", "", true}, "") && !g_writes && !g_removes);

    // Kept at one start, there at the next one, and not written again.
    g_enabled = {"plain.json", "Dusk.ctheme"};
    const LoginFrom dusk{{"plain.json", "Dusk.ctheme"}, "Dusk.ctheme", "assets/a.png", true};
    CHECK(!login_first_save(dusk, svg) && g_writes == 1 && fs::exists(file));
    auto used = [&] { start(); login_first_load(); return asks() == svg; };
    CHECK(used());
    CHECK(g_log.find("Dusk") == std::string::npos && g_log.find("themes/") == std::string::npos && g_log.find("assets") == std::string::npos);
    CHECK(login_first_save(dusk, svg) && g_writes == 1);           // true once: Discord had been given it
    CHECK(!login_first_save(dusk, svg) && g_writes == 1);
    CHECK(asset_overrides_set(R"({"auth/welcome-background.svg":{"data":"a plugin's"}})") && asks() == "a plugin's" && asset_overrides_set("{}"));
    login_first_load();                                          // after the themes: it changes nothing any more
    CHECK(asks() == svg);
    CHECK(!login_first_save(dusk, other) && g_writes == 2);
    start(), login_first_load();
    CHECK(asks() == other);
    login_first_save(dusk, svg);
    const std::string good = read(file);
    CHECK(used());
    // The page's size that it was made for is known at the next start, also when the themes have changed since.
    int w = 1, h = 1, top = 1;
    login_first_size(w, h, top);
    CHECK(w == 0 && h == 0);
    const std::string sized = theme_pages::login_picture({0x102030ff}, {1920, 960, 80});
    login_first_save(dusk, sized);
    start(), login_first_load(), login_first_size(w, h, top);
    CHECK(asks() == sized && w == 1920 && h == 960 && top == 80);
    const auto was_on = g_enabled;
    g_enabled = nlohmann::json::array();
    start(), g_size = {0, 0, 0}, login_first_load(), login_first_size(w, h, top);
    CHECK(asks() == "Discord's" && w == 1920 && h == 960 && top == 80);
    g_enabled = was_on;
    start(), login_first_load(), login_first_save(dusk, svg);
    CHECK(used());

    // Cinder's safe start: it is neither used nor thrown away.
    g_safe_mode = (SafeMode)1;
    CHECK(!used());
    CHECK(!login_first_save({{}, "", "", true}, "") && fs::exists(file));
    g_safe_mode = SafeMode::Off;
    CHECK(used());

    // A file that isn't whole, or isn't this one.
    auto with = [&](std::function<void(std::string&)> change) { std::string s = good; change(s); put(file, s); return used(); };
    auto number = [](std::string& s, size_t at, uint32_t v) { memcpy(s.data() + at, &v, 4); };
    CHECK(with([](std::string&) {}));
    for (size_t n : {size_t(0), size_t(1), kHead - 1, kHead, kHead + 1, good.size() - 1}) CHECK(!with([&](std::string& s) { s.resize(n); }));
    CHECK(!with([](std::string& s) { s += 'x'; }));
    CHECK(!with([](std::string& s) { s[0] = 'X'; }));
    for (size_t at : {size_t(16), kHead, good.size() - 1}) CHECK(!with([&](std::string& s) { s[at] ^= 1; }));
    for (uint32_t v : {0u, 1u, 0x7fffffffu, 0xffffffffu}) {
        CHECK(!with([&](std::string& s) { number(s, 8, v); }));
        CHECK(!with([&](std::string& s) { number(s, 12, v); }));
    }
    CHECK(!with([&](std::string& s) { number(s, 8, 0xfffffff0u), number(s, 12, (uint32_t)(s.size() - kHead) + 0x10); }));   // (right together in 32 bits)
    // Whole, with a checksum that is right, and still not one that Cinder wrote.
    auto pack = [&](const std::string& mark, const std::string& picture) {
        std::string s(kHead, '\0');
        s += mark + picture;
        memcpy(s.data(), kMagic, 8), number(s, 8, (uint32_t)mark.size()), number(s, 12, (uint32_t)picture.size());
        const uint64_t sum = checksum(s.data() + kHead, s.size() - kHead);
        memcpy(s.data() + 16, &sum, 8);
        put(file, s);
        return used();
    };
    const std::string mark = mark_of(dusk);
    CHECK(pack(mark, svg));
    CHECK(!pack(mark, "no picture") && !pack("[]", svg) && !pack("{", svg) && !pack(R"({"theme":3,"picture":""})", svg) && !pack(std::string(60000, '['), svg));
    for (const char* theme : {"../Dusk.ctheme", "/etc/passwd", "..\\\\Dusk.ctheme", "a/b/theme.json", ""})
        CHECK(!pack(std::string(R"({"theme":")") + theme + R"(","picture":""})", svg));
    // As large as it may be, and one byte more.
    std::string large = svg + std::string(kMaxFile - kHead - mark.size() - svg.size(), ' ');
    CHECK(!pack(mark, large + " ") && fs::file_size(file) == kMaxFile + 1);
    pack(mark, large);
    start(), login_first_load();
    CHECK(fs::file_size(file) == kMaxFile && asks() == large);
    login_first_save(dusk, large + " ");
    CHECK(!fs::exists(file));
    // A link, a folder, a pipe.
    put(g_root / "elsewhere", good);
    fs::create_symlink(g_root / "elsewhere", file);
    CHECK(!used());
    fs::remove(file), fs::create_directory(file);
    CHECK(!used());
    fs::remove(file), mkfifo(file.c_str(), 0600);
    CHECK(!used());
    fs::remove(file);

    // The themes are others now.
    put(file, good);
    for (const nlohmann::json& on : {nlohmann::json::array(), nlohmann::json{"Dusk.ctheme"}, nlohmann::json{"Dusk.ctheme", "plain.json"}, nlohmann::json{"plain.json", "Dusk.ctheme", "more.css"}, nlohmann::json("Dusk.ctheme")}) {
        g_enabled = on;
        CHECK(!used());
    }
    g_enabled = {"plain.json", "Dusk.ctheme"};
    CHECK(used());
    const auto time = fs::last_write_time(themes / "Dusk.ctheme");
    fs::last_write_time(themes / "Dusk.ctheme", time + std::chrono::seconds(2));
    CHECK(!used());
    put(themes / "Dusk.ctheme", "a package!"), fs::last_write_time(themes / "Dusk.ctheme", time);
    CHECK(!used());
    put(themes / "Dusk.ctheme", "a package"), fs::last_write_time(themes / "Dusk.ctheme", time);
    CHECK(used());
    fs::remove(themes / "Dusk.ctheme");
    CHECK(!used());

    // A theme in a folder: its picture counts, too.
    g_enabled = {"D\xc3\xa4mmer/theme.json"};
    const LoginFrom folder{{"D\xc3\xa4mmer/theme.json"}, "D\xc3\xa4mmer/theme.json", "assets/a.png", true};
    login_first_save(folder, svg);
    CHECK(used());
    put(themes / "D\xc3\xa4mmer/assets/a.png", "another picture");
    CHECK(!used());
    login_first_save({{"D\xc3\xa4mmer/theme.json"}, "D\xc3\xa4mmer/theme.json", "../../secret.png", true}, svg);
    CHECK(!fs::exists(file));

    // The theme goes off: the file goes, also when this start didn't use it.
    login_first_save(folder, svg);
    CHECK(used());
    CHECK(login_first_save({{}, "", "", true}, "") && !fs::exists(file));
    put(file, "rubbish");
    start();
    CHECK(!login_first_save({{}, "", "", true}, "") && !fs::exists(file));

    // Discord asks before, during and after, from several threads: always a whole picture, and never its own again once it is in.
    login_first_save(folder, svg);
    for (int round = 0; round < 50; round++) {
        start();
        std::atomic<bool> in{false}, stop{false};
        std::atomic<int> wrong{0};
        std::vector<std::thread> discord;
        for (int i = 0; i < 3; i++)
            discord.emplace_back([&] {
                while (!stop) {
                    const bool must = in;
                    const std::string got = asks();
                    if (got != svg && (must || got != "Discord's")) wrong++;
                }
            });
        login_first_load();
        in = true;
        login_first_save(folder, svg);
        asset_overrides_theme(theme_pages::kLoginPicture, svg);   // as ui/theme_pages.cpp does when the themes are read
        stop = true;
        for (auto& t : discord) t.join();
        CHECK(!wrong && asks() == svg);
    }

    std::error_code ec;
    fs::remove_all(made, ec);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
