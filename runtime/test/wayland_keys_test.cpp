// platform/linux/keys.cpp with the system's own libwayland-client: a pretend compositor (the other end of a socket)
// sends events to a wl_keyboard and a wl_pointer, as Phoenix makes them: held keys, and whether the keyboard and
// the pointer are on Discord. Built and run by test/wayland_keys_test.sh.
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <initializer_list>
#include <sys/mman.h>
#include <sys/socket.h>
#include <unistd.h>

void vp_log(const char*, ...) {}
void linux_keys_install();
short cinder_key_state(int vk);
int cinder_number_row_key(uint32_t cp, bool* shift);
bool os_app_focused();
int os_pointer_inside();

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

constexpr uint32_t BACKSPACE = 14, KEY = 3;
constexpr int VK_BACKSPACE = 0x08;
static int g_phoenix_events = 0;
static int phoenix(const void*, void*, uint32_t, const void*, void*) { g_phoenix_events++; return 0; }
static int phoenix_too(const void*, void*, uint32_t, const void*, void*) { g_phoenix_events++; return 0; }

int main() {
    void* h = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!h) { printf("SKIP: no libwayland-client.so.0 here\n"); return 0; }
    setenv("WAYLAND_DISPLAY", "pretend", 1);
    unsetenv("DISPLAY");
    linux_keys_install();

    auto connect = (void* (*)(int))dlsym(h, "wl_display_connect_to_fd");
    auto dispatch = (int (*)(void*))dlsym(h, "wl_display_dispatch");
    auto disconnect = (void (*)(void*))dlsym(h, "wl_display_disconnect");
    auto create = (void* (*)(void*, const void*))dlsym(h, "wl_proxy_create");
    auto add = (int (*)(void*, int (*)(const void*, void*, uint32_t, const void*, void*), const void*, void*))dlsym(h, "wl_proxy_add_dispatcher");
    auto destroy = (void (*)(void*))dlsym(h, "wl_proxy_destroy");
    auto id = (uint32_t (*)(void*))dlsym(h, "wl_proxy_get_id");
    const void* keyboard = dlsym(h, "wl_keyboard_interface");
    const void* callback = dlsym(h, "wl_callback_interface");
    const void* pointer = dlsym(h, "wl_pointer_interface");
    const void* surface = dlsym(h, "wl_surface_interface");
    int fd[2];
    if (!connect || !dispatch || !disconnect || !create || !add || !destroy || !id || !keyboard || !callback || !pointer || !surface ||
        socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, fd)) { printf("FAIL: libwayland-client isn't as expected\n"); return 1; }
    void* display = connect(fd[0]);
    auto send_key = [&](void* kb, uint32_t code, uint32_t state) {
        const uint32_t event[6] = {id(kb), 24u << 16 | KEY, 1, 2, code, state};   // object, size and event, serial, time, key, state
        return write(fd[1], event, sizeof event) == (ssize_t)sizeof event && dispatch(display) == 1;
    };
    auto held = [] { return cinder_key_state(VK_BACKSPACE) < 0; };

    void* kb = create(display, keyboard);
    CHECK(add(kb, &phoenix, nullptr, nullptr) == 0);
    CHECK(!held());
    CHECK(send_key(kb, BACKSPACE, 1) && held() && g_phoenix_events == 1);
    CHECK(send_key(kb, BACKSPACE, 0) && !held() && g_phoenix_events == 2);

    // Another object goes away with the key down, then the keyboard itself: no leave, no release.
    CHECK(send_key(kb, BACKSPACE, 1) && held());
    destroy(create(display, callback));
    CHECK(held());
    destroy(kb);
    CHECK(!held());

    // The next keyboard is listened to again.
    kb = create(display, keyboard);
    CHECK(add(kb, &phoenix, nullptr, nullptr) == 0);
    CHECK(send_key(kb, BACKSPACE, 1) && held());

    // One with another dispatcher keeps its own, and is not listened to.
    void* odd = create(display, keyboard);
    CHECK(add(odd, &phoenix_too, nullptr, nullptr) == 0);
    const int before = g_phoenix_events;
    CHECK(send_key(odd, BACKSPACE, 0) && held() && g_phoenix_events == before + 1);
    destroy(odd);
    CHECK(held());
    destroy(kb);
    CHECK(!held());

    // Which of Discord's surfaces the keyboard and the pointer are on.
    auto send = [&](void* to, uint32_t opcode, std::initializer_list<uint32_t> args) {
        uint32_t event[8] = {id(to), (uint32_t)(8 + 4 * args.size()) << 16 | opcode};
        size_t n = 2;
        for (uint32_t a : args) event[n++] = a;
        return write(fd[1], event, 4 * n) == (ssize_t)(4 * n) && dispatch(display) == 1;
    };
    CHECK(os_pointer_inside() == -1);   // nobody can tell yet
    CHECK(!os_app_focused());
    void *window = create(display, surface), *menu = create(display, surface), *mouse = create(display, pointer);
    kb = create(display, keyboard);
    CHECK(add(mouse, &phoenix, nullptr, nullptr) == 0 && add(kb, &phoenix, nullptr, nullptr) == 0);
    CHECK(os_pointer_inside() == 0 && !os_app_focused());
    const int seen = g_phoenix_events;
    CHECK(send(mouse, 0, {1, id(window), 256, 256}) && os_pointer_inside() == 1 && !os_app_focused());
    CHECK(send(kb, 1, {2, id(window), 0}) && os_app_focused());
    CHECK(send(mouse, 2, {0, 512, 512}) && os_pointer_inside() == 1);   // it moves
    CHECK(send(mouse, 1, {3, id(window)}) && os_pointer_inside() == 0 && os_app_focused());
    CHECK(send(kb, 2, {4, id(window)}) && !os_app_focused());
    CHECK(g_phoenix_events == seen + 5);   // Phoenix got them all
    // A menu closes under the pointer: no leave comes.
    CHECK(send(mouse, 0, {5, id(menu), 0, 0}) && os_pointer_inside() == 1);
    destroy(menu);
    CHECK(os_pointer_inside() == 0);
    // The mouse is unplugged over the window.
    CHECK(send(mouse, 0, {6, id(window), 0, 0}) && os_pointer_inside() == 1);
    destroy(mouse);
    CHECK(os_pointer_inside() == -1);
    // The layout says which key is Backspace: here Caps Lock (evdev 58), in the second layout only.
    static const char kKeymap[] = "xkb_keymap { xkb_keycodes \"k\" { minimum = 8; maximum = 255; <BKSP> = 22; <CAPS> = 66; <AE02> = 11; };\n"
        "xkb_types \"t\" { type \"ONE_LEVEL\" { modifiers = none; level_name[Level1] = \"Any\"; };\n"
        "type \"TWO_LEVEL\" { modifiers = Shift; map[Shift] = Level2; level_name[Level1] = \"Base\"; level_name[Level2] = \"Shift\"; }; }; xkb_compatibility \"c\" { };\n"
        "xkb_symbols \"s\" { key <BKSP> { type = \"ONE_LEVEL\", symbols[Group1] = [ BackSpace ], symbols[Group2] = [ Escape ] };\n"
        "key <CAPS> { type = \"ONE_LEVEL\", symbols[Group1] = [ Caps_Lock ], symbols[Group2] = [ BackSpace ] };\n"
        "key <AE02> { type = \"TWO_LEVEL\", symbols[Group1] = [ 2, at ] }; }; };";
    auto send_keymap = [&] {
        int file = memfd_create("keymap", MFD_CLOEXEC);
        if (write(file, kKeymap, sizeof kKeymap) != (ssize_t)sizeof kKeymap) return false;
        uint32_t event[4] = {id(kb), 16u << 16, 1, (uint32_t)sizeof kKeymap};
        iovec part = {event, sizeof event};
        alignas(cmsghdr) char control[CMSG_SPACE(sizeof(int))] = {};
        msghdr m = {};
        m.msg_iov = &part;
        m.msg_iovlen = 1;
        m.msg_control = control;
        m.msg_controllen = sizeof control;
        cmsghdr* c = CMSG_FIRSTHDR(&m);
        c->cmsg_level = SOL_SOCKET;
        c->cmsg_type = SCM_RIGHTS;
        c->cmsg_len = CMSG_LEN(sizeof(int));
        memcpy(CMSG_DATA(c), &file, sizeof file);
        bool sent = sendmsg(fd[1], &m, 0) == (ssize_t)sizeof event;
        close(file);
        return sent && dispatch(display) == 1;
    };
    if (dlopen("libxkbcommon.so.0", RTLD_NOW)) {
        CHECK(send_keymap());
        CHECK(send_key(kb, 58, 1) && !held());
        CHECK(send(kb, 4, {5, 0, 0, 0, 1}) && held());   // modifiers: the second layout is in use
        CHECK(send_key(kb, 58, 0) && send_key(kb, BACKSPACE, 1) && !held());
        CHECK(send(kb, 4, {6, 0, 0, 0, 0}) && held());
        bool shift = false;   // the number row's 2 types it, with no key held
        CHECK(cinder_number_row_key('@', &shift) == '2' && shift && cinder_number_row_key('#', &shift) == 0);
    } else printf("SKIP the layout's part: no libxkbcommon.so.0 here\n");
    destroy(kb);
    destroy(window);

    disconnect(display);
    close(fd[1]);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
