// platform/linux/keys.cpp between a stand-in Phoenix and stand-ins for the libraries it gets its keys
// from (test/linux_keys_libs.c): a combination a plugin wants reaches the plugin and not Phoenix, with its
// release; every other event reaches Phoenix as it was; the log names no key.
// Run: sh test/linux_keys_test.sh (Linux x86-64 only; "wayland" and "x11").
#include <windows.h>
#include <dlfcn.h>
#include <sys/mman.h>
#include <unistd.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <utility>
#include <vector>
#include "platform/linux/held_keys.h"
#include "platform/linux/os.h"

void linux_keys_install();
void cinder_key_want(int vk, int mods, bool on);
void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat));
bool cinder_key_pressed_within(int vk, unsigned ms);

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char b[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    g_log += b;
    g_log += "\n";
}

struct Told { int vk, mods; bool repeat; bool operator==(const Told&) const = default; };
static std::mutex g_mu;
static std::vector<Told> g_told;
static void on_told(int vk, int mods, bool repeat) { std::lock_guard<std::mutex> lk(g_mu); g_told.push_back({vk, mods, repeat}); }
static std::vector<Told> told() { std::lock_guard<std::mutex> lk(g_mu); return std::exchange(g_told, {}); }

constexpr int VK_K_UP = 0x26, CTRL = 1, SHIFT = 2;
constexpr uint32_t UP = 103, Y = 21, F1 = 59, BACKSPACE = 14;

// ---- Wayland
using Dispatcher = int (*)(const void*, void*, uint32_t, const void*, WlArgument*);
struct Proxy { const char* cls; Dispatcher dispatcher; const void* impl; void* data; };
struct Seen { uint32_t opcode, key, state; bool operator==(const Seen&) const = default; };
static std::vector<Seen> g_seen;
static int g_impl;
static int phoenix(const void* impl, void*, uint32_t opcode, const void*, WlArgument* a) {
    CHECK(impl == &g_impl);
    g_seen.push_back({opcode, opcode == 3 ? a[2].u : 0, opcode == 3 ? a[3].u : 0});
    return 7;
}

static int wayland() {
    linux_keys_install();
    void* lib = dlopen("libwayland-client.so.0", RTLD_NOW);
    auto add = (int (*)(Proxy*, Dispatcher, const void*, void*))dlsym(lib, "wl_proxy_add_dispatcher");
    Proxy pointer{"wl_pointer", nullptr, nullptr, nullptr}, board{"wl_keyboard", nullptr, nullptr, nullptr};
    CHECK(add(&pointer, &phoenix, &g_impl, &g_impl) == 0 && pointer.dispatcher == &phoenix);   // not touched
    CHECK(add(&board, &phoenix, &g_impl, &g_impl) == 0 && board.dispatcher != &phoenix && board.data == &g_impl);
    cinder_set_key_listener(&on_told);

    auto send = [&board](uint32_t opcode, WlArgument* a) { return board.dispatcher(board.impl, &board, opcode, nullptr, a); };
    auto key = [&](uint32_t code, uint32_t state) { WlArgument a[4] = {}; a[2].u = code; a[3].u = state; return send(3, a); };
    auto modifiers = [&](uint32_t depressed, uint32_t group = 0) { WlArgument a[5] = {}; a[1].u = depressed; a[4].u = group; send(4, a); };
    auto seen = [] { return std::exchange(g_seen, {}); };

    int fd = memfd_create("keymap", 0);
    CHECK(write(fd, "yz", 2) == 2);
    WlArgument keymap[3];
    keymap[0].u = 1; keymap[1].h = fd; keymap[2].u = 2;
    CHECK(send(0, keymap) == 7);
    CHECK(!os_app_focused());
    WlArray none{0, 0, nullptr};
    WlArgument enter[3] = {};
    enter[2].a = &none;
    send(1, enter);
    CHECK(os_app_focused());
    WlArgument rate[2];
    rate[0].i = 50; rate[1].i = 60;   // per second, ms
    send(5, rate);
    CHECK((seen() == std::vector<Seen>{{0, 0, 0}, {1, 0, 0}, {5, 0, 0}}));

    // Nothing is wanted: everything is Phoenix's, and its answer comes back.
    modifiers(4);
    CHECK(key(UP, 1) == 7 && key(UP, 0) == 7);
    CHECK((seen() == std::vector<Seen>{{4, 0, 0}, {3, UP, 1}, {3, UP, 0}}) && told().empty());

    // Ctrl+Up is a plugin's: press, held, release. Bare Up, Ctrl+Shift+Up and Ctrl+Y are not.
    cinder_key_want(VK_K_UP, CTRL, true);
    CHECK(key(UP, 1) == 0);
    CHECK((told() == std::vector<Told>{{VK_K_UP, CTRL, false}}));
    usleep(200 * 1000);
    std::vector<Told> held = told();
    CHECK(held.size() >= 3 && held.size() <= 9 && held[0] == (Told{VK_K_UP, CTRL, true}));   // from 60 ms on, 20 ms apart
    key(UP, 0);
    usleep(30 * 1000);
    told();
    usleep(80 * 1000);
    CHECK(seen().empty() && told().empty());
    key(Y, 1); key(Y, 0);
    modifiers(4 | 1);
    key(UP, 1); key(UP, 0);
    modifiers(0);
    key(UP, 1); key(UP, 0);
    CHECK((seen() == std::vector<Seen>{{3, Y, 1}, {3, Y, 0}, {4, 0, 0}, {3, UP, 1}, {3, UP, 0}, {4, 0, 0}, {3, UP, 1}, {3, UP, 0}}));
    CHECK(told().empty());

    // The compositor's own repeats go the same way, and Ctrl coming up ends Cinder's.
    modifiers(4);
    key(UP, 1); key(UP, 2);
    CHECK((told() == std::vector<Told>{{VK_K_UP, CTRL, false}, {VK_K_UP, CTRL, true}}));
    modifiers(0);
    usleep(120 * 1000);
    key(UP, 0);
    CHECK(told().empty() && (seen() == std::vector<Seen>{{4, 0, 0}, {4, 0, 0}}));

    // Letters are where the user's layout has them: Ctrl+Z is the US keyboard's Y in the second one.
    cinder_key_want('Z', CTRL, true);
    modifiers(4, 0);
    key(Y, 1); key(Y, 0);
    CHECK(told().empty());
    modifiers(4, 1);
    key(Y, 1); key(Y, 0);
    CHECK((told() == std::vector<Told>{{'Z', CTRL, false}}));
    seen();

    // The focus leaves with the key down: its release and its repeats are over.
    key(UP, 1);
    WlArgument leave[2] = {};
    send(2, leave);
    CHECK(!os_app_focused());
    told();
    usleep(120 * 1000);
    CHECK(told().empty());
    key(UP, 0);
    CHECK((seen() == std::vector<Seen>{{2, 0, 0}, {3, UP, 0}}));

    // Held keys, and F1 a moment ago; no other key's time is kept.
    key(BACKSPACE, 1);
    CHECK(GetKeyState(8) < 0 && cinder_key_pressed_within(8, 0));
    key(BACKSPACE, 0);
    CHECK(GetKeyState(8) == 0 && !cinder_key_pressed_within(8, 60000) && !cinder_key_pressed_within(0x70, 60000));
    key(F1, 1); key(F1, 0);
    CHECK(cinder_key_pressed_within(0x70, 60000));

    // The keyboard goes away with keys down (a seat that loses it sends no leave): nothing stays held or repeats.
    auto destroy = (void (*)(Proxy*))dlsym(lib, "wl_proxy_destroy");
    key(BACKSPACE, 1);
    key(UP, 1);
    destroy(&pointer);
    CHECK(GetKeyState(8) < 0 && pointer.dispatcher == nullptr);
    destroy(&board);
    usleep(30 * 1000);
    told();
    usleep(120 * 1000);
    CHECK(GetKeyState(8) == 0 && told().empty() && board.dispatcher == nullptr);
    board = {"wl_keyboard", nullptr, nullptr, nullptr};   // plugged in again
    CHECK(add(&board, &phoenix, &g_impl, &g_impl) == 0 && board.dispatcher != &phoenix);

    // Given back.
    cinder_key_want(VK_K_UP, CTRL, false);
    cinder_key_want('Z', CTRL, false);
    seen();
    modifiers(4);
    key(UP, 1);
    CHECK(told().empty() && seen().size() == 2);
    CHECK(g_log == "keys: keys and the focus come from Phoenix's Wayland keyboard\n");   // and nothing of any key
    return 0;
}

// ---- X11
static int x11() {
    linux_keys_install();
    void* lib = dlopen("libxcb.so.1", RTLD_NOW);
    auto fake = (void (*)(const uint8_t*))dlsym(lib, "fake_event");
    void* (*next[3])(void*) = {(void* (*)(void*))dlsym(lib, "xcb_poll_for_event"), (void* (*)(void*))dlsym(lib, "xcb_wait_for_event"),
                               (void* (*)(void*))dlsym(lib, "xcb_poll_for_queued_event")};
    cinder_set_key_listener(&on_told);
    int conn = 0, way = 0;
    uint32_t now = 1000;
    auto put = [&](uint8_t type, uint8_t detail, uint16_t state = 0, uint32_t time = 0, bool grabbed = false) {
        uint8_t e[32] = {type, detail};
        uint32_t t = time ? time : ++now, root = 1, window = grabbed ? 1 : 2;
        memcpy(e + 4, &t, 4); memcpy(e + 8, &root, 4); memcpy(e + 12, &window, 4); memcpy(e + 28, &state, 2);
        fake(e);
    };
    auto focus = [&](uint8_t type, uint8_t detail, uint8_t mode) { uint8_t e[32] = {type, detail}; e[8] = mode; fake(e); };
    // What Phoenix gets of the events put, by the three functions in turn: type and detail.
    auto got = [&] {
        std::vector<std::pair<int, int>> out;
        while (auto* e = (uint8_t*)next[way % 3](&conn)) { out.push_back({e[0], e[1]}); free(e); }
        way++;
        return out;
    };
    using Got = std::vector<std::pair<int, int>>;
    constexpr uint8_t X_UP = UP + 8, X_Y = Y + 8;

    CHECK(!os_app_focused());
    focus(9, 3, 0);
    CHECK(got() == (Got{{9, 3}}) && os_app_focused());
    focus(10, 3, 1); focus(10, 5, 0);   // a grab, and one about the pointer
    CHECK(got().size() == 2 && os_app_focused());

    put(2, X_UP, 4); put(3, X_UP, 4);   // nothing wanted
    CHECK(got() == (Got{{2, X_UP}, {3, X_UP}}) && told().empty());

    cinder_key_want(VK_K_UP, CTRL, true);
    cinder_key_want('Z', CTRL | SHIFT, true);
    for (int i = 0; i < 3; i++) {   // each of the three functions
        put(6, 0); put(2, X_UP, 4 | 16); put(3, X_UP, 4 | 16); put(6, 1);   // Num Lock on
        CHECK(got() == (Got{{6, 0}, {6, 1}}) && (told() == std::vector<Told>{{VK_K_UP, CTRL, false}}));
    }
    // Held down: the server repeats the press, or a release and press with one time.
    put(2, X_UP, 4); put(2, X_UP, 4); put(3, X_UP, 4, 5000); put(2, X_UP, 4, 5000); put(3, X_UP, 4, 5010);
    CHECK(got().empty() && (told() == std::vector<Told>{{VK_K_UP, CTRL, false}, {VK_K_UP, CTRL, true}, {VK_K_UP, CTRL, true}}));
    // Not these: bare Up, one more modifier, a hotkey grabbed on the whole screen.
    put(2, X_UP, 0); put(3, X_UP, 0); put(2, X_UP, 5); put(3, X_UP, 5); put(2, X_UP, 4, 0, true); put(3, X_UP, 4, 0, true);
    CHECK(got().size() == 6 && told().empty());
    // Z of the second layout.
    put(2, X_Y, 5); put(3, X_Y, 5); put(2, X_Y, 5 | 1 << 13); put(3, X_Y, 5 | 1 << 13);
    CHECK(got() == (Got{{2, X_Y}, {3, X_Y}}) && (told() == std::vector<Told>{{'Z', CTRL | SHIFT, false}}));
    // The user changes the layout: Phoenix's connection hears nothing of it, the next press is right.
    ((void (*)(uint32_t))dlsym(lib, "fake_layout"))('x');
    put(2, X_Y, 5 | 1 << 13); put(3, X_Y, 5 | 1 << 13);
    CHECK(got().size() == 2 && told().empty());
    ((void (*)(uint32_t))dlsym(lib, "fake_layout"))('z');
    put(2, X_Y, 5 | 1 << 13); put(3, X_Y, 5 | 1 << 13);
    CHECK(got().empty() && told().size() == 1);
    // Sent by another program (the top bit): the same.
    put(0x82, X_UP, 4); put(0x83, X_UP, 4);
    CHECK(got().empty() && told().size() == 1);

    put(2, X_UP, 4);
    focus(10, 3, 0);
    CHECK(got() == (Got{{10, 3}}) && !os_app_focused() && told().size() == 1);
    focus(9, 3, 0); put(2, X_UP, 4); put(3, X_UP, 4);
    CHECK(got().size() == 1 && os_app_focused() && (told() == std::vector<Told>{{VK_K_UP, CTRL, false}}));

    // A frame is asked of the windows the server told Phoenix to draw, until they are gone.
    auto cleared = [&] {
        uint32_t w[16];
        const int n = ((int (*)(uint32_t*))dlsym(lib, "fake_cleared"))(w);
        return std::vector<uint32_t>(w, w + n);
    };
    auto window = [&](uint8_t type, size_t at, uint32_t id) { uint8_t e[32] = {type}; memcpy(e + at, &id, 4); fake(e); };
    CHECK(!os_wake_windows() && cleared().empty());
    window(12, 4, 70); window(12, 4, 71); window(12, 4, 70);
    CHECK(got().size() == 3 && os_wake_windows() && (cleared() == std::vector<uint32_t>{70, 71}));
    window(17, 8, 70);
    CHECK(got().size() == 1 && os_wake_windows() && (cleared() == std::vector<uint32_t>{71}));
    window(17, 8, 71);
    CHECK(got().size() == 1 && !os_wake_windows() && cleared().empty());

    CHECK(GetKeyState(8) < 0 && GetKeyState(9) == 0);
    CHECK(g_log == "keys: Phoenix gets its X11 keys from xcb_poll_for_queued_event\nkeys: held keys come from the X server\n");
    return 0;
}

int main(int argc, char** argv) {
    if (argc > 1 && !strcmp(argv[1], "x11")) x11();
    else wayland();
    if (g_fail) printf("%s", g_log.c_str());
    printf("%s: %d checks, %d failed\n", argc > 1 ? argv[1] : "wayland", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
