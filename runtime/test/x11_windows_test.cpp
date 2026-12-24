// platform/linux/keys.cpp on X11 with a pretend libxcb (test/fake_libxcb.c): whether the pointer is over one of this
// process's windows, and whether one is the active window. Built and run by test/x11_windows_test.sh.
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <unistd.h>

void vp_log(const char*, ...) {}
void linux_keys_install();
short cinder_key_state(int vk);
bool os_app_focused();
int os_pointer_inside();

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main(int argc, char** argv) {
    void* h = dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL);
    auto child = h ? (uint32_t*)dlsym(h, "fake_child") : nullptr;
    if (!child) { printf("FAIL: the pretend libxcb isn't the one found\n"); return 1; }
    auto pid = (uint32_t*)dlsym(h, "fake_pid"), active = (uint32_t*)dlsym(h, "fake_active");
    auto far = (int*)dlsym(h, "fake_far"), error = (int*)dlsym(h, "fake_error"), screen = (int*)dlsym(h, "fake_screen");
    auto keys = (uint8_t*)dlsym(h, "fake_keys");
    setenv("WAYLAND_DISPLAY", "", 1);
    setenv("DISPLAY", ":7.1", 1);
    linux_keys_install();
    *screen = 1;
    if (argc > 1 && !strcmp(argv[1], "none")) {
        *error = 1;
        CHECK(os_pointer_inside() == -1 && !os_app_focused() && cinder_key_state(0x08) >= 0);
        printf("%d checks, %d failed\n", g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    const uint32_t me = (uint32_t)getpid();
    // Root 1 holds two frames: 10 with Discord's window 11 (and 12 in it), 20 with another program's 21.
    pid[11] = me;
    pid[20] = me + 1;   // the window manager's own
    pid[21] = me + 1;

    CHECK(os_pointer_inside() == 0);   // over the desktop
    child[1] = 10; child[10] = 11; child[11] = 12;
    CHECK(os_pointer_inside() == 1);
    child[10] = 0;                     // the frame's title bar
    CHECK(os_pointer_inside() == 0);
    child[1] = 20; child[20] = 21;
    CHECK(os_pointer_inside() == 0);
    child[1] = 11;                     // no window manager: right in the root
    CHECK(os_pointer_inside() == 1);
    *far = 1;
    CHECK(os_pointer_inside() == 0);
    *far = 0;
    child[1] = 10; child[10] = 0xFFFFFFFF;   // the window goes away in between
    CHECK(os_pointer_inside() == 0);

    CHECK(!os_app_focused());
    *active = 11;
    CHECK(os_app_focused());
    *active = 21;
    CHECK(!os_app_focused());

    CHECK(cinder_key_state(0x08) >= 0);
    keys[22 / 8] |= 1 << (22 % 8);     // Backspace: 14 + 8
    CHECK(cinder_key_state(0x08) < 0);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
