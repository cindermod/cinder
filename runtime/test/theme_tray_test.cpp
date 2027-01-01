// A theme's tray icons on Linux (platform/linux/theme_tray.cpp) without Discord: what its function gives back for each
// state, and that the item on a session bus of the test's own (test/fake_dbus.h) is asked again after a change, as long as
// it takes and no longer. Run: runtime/test/theme_tray_test.sh (Linux only).
#include <atomic>
#include <functional>
#include <cstdio>
#include "platform/linux/theme_tray.cpp"
#include "test/fake_dbus.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
void vp_log(const char*, ...) {}

static bool g_in_map = true;
static uint8_t g_fn[16];
uint8_t* cinder_symbol_opt(const char* n) { return g_in_map && !strcmp(n, "tray_icon_load") ? g_fn : nullptr; }
static Load g_hook = nullptr;
static void (*g_listener)(const Media&) = nullptr;
void themes_on_media(void (*fn)(const Media&)) { g_listener = fn; }

// Discord's: a picture of one value, state + 1, in a buffer of its own.
static uint32_t g_w = 22, g_h = 22;
static uint64_t g_len_off = 0;
static bool g_none = false;
static Loaded* discord(Loaded* out, uint64_t state, uint64_t, uint64_t) {
    if (g_none) { memset(out, 0xab, sizeof *out); out->cap = 0x8000000000000000ull; return out; }
    const uint64_t n = (uint64_t)g_w * g_h * 4;
    *out = {n, (uint8_t*)malloc(n), n - g_len_off, g_w, g_h};
    memset(out->data, (int)(state & 0xff) + 1, n);
    return out;
}
bool cinder_hook(const char* name, void* detour, void** orig) {
    CHECK(!strcmp(name, "tray_icon_load"));
    g_hook = (Load)detour;
    *orig = (void*)&discord;
    return true;
}

static std::shared_ptr<const Picture> plain(uint8_t v, int side = 64) {
    return std::make_shared<Picture>(Picture{side, side, std::vector<uint8_t>((size_t)side * side * 4, v)});
}
// The value of the picture that is given back for a state: every byte has it, or -1.
static int shown(int state) {
    Loaded l{};
    CHECK(g_hook(&l, 0xffffff00u | (uint64_t)state, 1, 22) == &l);
    if (l.cap > INT64_MAX) return -2;
    int v = l.data[0];
    for (uint64_t i = 1; i < l.len; i++) if (l.data[i] != v) v = -1;
    free(l.data);
    return v;
}
static bool telling() { std::lock_guard<std::mutex> lk(g_mu); return g_telling; }
static bool over(int ms = 15000) { for (; ms > 0 && telling(); ms -= 20) usleep(20000); return !telling(); }

int main(int, char** argv) {
    CHECK(!strstr(theme_icons_note(true, false, false), "tray") && strstr(theme_icons_note(true, true, true), "tray") && strstr(theme_icons_note(true, true, true), "Linux"));
    g_in_map = false;
    theme_icons_early();
    CHECK(!g_hook && *theme_icons_note(true, true, false));        // not on this Discord: nothing is hooked, and it says so
    CHECK(!theme_icons_tray_shows([](int) { return 0; }));         // (NoSystemBadge hears it, too)
    g_in_map = true;
    theme_icons_early();
    theme_icons_install();
    CHECK(g_hook && g_listener && !*theme_icons_note(true, true, false));
    CHECK(!strcmp(theme_icons_note(true, true, true), "the taskbar icon and its badge can't be changed on Linux"));

    // Before the tray is made: no thread, and the first picture is the theme's.
    Media m;
    m.icons[TRAY] = plain(200);
    m.icons[TRAY_CALL] = plain(210);
    m.icons[TRAY_MUTED] = plain(220);
    g_listener(m);
    CHECK(!telling());
    CHECK(shown(0) == 200 && shown(2) == 210 && shown(3) == 210 && shown(4) == 220 && shown(5) == 220);
    CHECK(shown(1) == 2 && shown(6) == 7 && shown(255) == 0);      // not in the theme, or no state at all: Discord's own
    // NoSystemBadge has the unread state shown as the plain one: here the theme's, and below Discord's own.
    auto shows = [](int state) { return state == 1 ? 0 : state; };
    CHECK(theme_icons_tray_shows(shows));
    CHECK(shown(1) == 200 && shown(0) == 200 && shown(2) == 210 && shown(6) == 7 && shown(255) == 0);
    m.icons[TRAY_SPEAKING] = plain(230);
    // What Discord gives back is only drawn over when it is a picture as expected.
    g_none = true;
    CHECK(shown(0) == -2);
    g_none = false;
    g_len_off = 4;
    CHECK(shown(0) == 1);
    g_len_off = 0, g_w = 1024, g_h = 2;
    CHECK(shown(0) == 1);
    g_w = 48, g_h = 48;
    CHECK(shown(0) == 200);
    g_w = g_h = 22;

    // The tray is there. Discord's item, and one of another process that is left alone.
    Daemon daemon(argv[1]);
    Service other(argv[1], "org.kde.StatusNotifierItem-1-1");
    Service item(argv[1], ("org.kde.StatusNotifierItem-" + std::to_string(getpid()) + "-1").c_str());
    std::atomic<int> scrolls{0}, last{-1}, astray{0};
    std::atomic<bool> stop{false}, answers{true};
    std::thread desktop([&] {
        while (!stop) {
            dbus::Message x;
            if (other.get(x, 0) && x.type == dbus::Message::call) astray++;
            if (!item.get(item.last, 20) || item.last.type != dbus::Message::call) continue;
            dbus::Reader r(item.last.body);
            CHECK(item.last.member == "Scroll" && item.last.interface == "org.kde.StatusNotifierItem" && item.last.path == "/StatusNotifierItem");
            CHECK(item.last.signature == "is" && r.u32() == 0 && r.str() == "vertical" && r.ok);
            scrolls++;
            if (answers) last = shown(0);                          // (the library asks for the picture after every call)
            item.reply("", dbus::Writer());
        }
    });
    m.icons[TRAY] = plain(100);
    g_listener(m);
    CHECK(over() && scrolls == 1 && last == 100);
    g_listener(m);
    CHECK(!telling() && scrolls == 1);                             // nothing new: nothing is asked
    Media sounds = m;
    sounds.icons[HOME] = plain(1);
    g_listener(sounds);
    CHECK(!telling());                                             // not the tray's
    g_listener({});
    CHECK(over() && scrolls == 2 && last == 1);                    // off: Discord's own, at once
    CHECK(shown(1) == 1);                                          // (the plain one for unread, as NoSystemBadge wants)
    // Nobody asks for a picture: a few times, then it stops.
    answers = false;
    g_listener(m);
    CHECK(over() && scrolls == 7);
    usleep(300000);
    CHECK(scrolls == 7);
    answers = true;
    g_listener({});
    CHECK(over() && last == 1);
    stop = true;
    desktop.join();
    CHECK(astray == 0);
    // No bus: it ends too.
    daemon.stop();
    g_listener(m);
    CHECK(over(20000));
    CHECK(shown(0) == 100);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
