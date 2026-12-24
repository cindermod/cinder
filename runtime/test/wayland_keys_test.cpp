// platform/linux/keys.cpp with the system's own libwayland-client: a pretend compositor (the other end of a socket)
// sends key events to a wl_keyboard, as Phoenix makes one. Built and run by test/wayland_keys_test.sh.
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <dlfcn.h>
#include <sys/socket.h>
#include <unistd.h>

void vp_log(const char*, ...) {}
void linux_keys_install();
short cinder_key_state(int vk);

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
    int fd[2];
    if (!connect || !dispatch || !disconnect || !create || !add || !destroy || !id || !keyboard || !callback ||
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

    disconnect(display);
    close(fd[1]);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
