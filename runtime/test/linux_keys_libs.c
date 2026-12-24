// Stand-ins for libwayland-client, libxcb and libxkbcommon for test/linux_keys_test.cpp: one source,
// built three times (-DWAYLAND, -DXCB, -DXKB) under the names platform/linux/keys.cpp loads. They
// do what the real functions do with what the test gives them.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef WAYLAND
struct proxy { const char* cls; void* dispatcher; const void* impl; void* data; };
const char* wl_proxy_get_class(struct proxy* p) { return p->cls; }
int wl_proxy_add_dispatcher(struct proxy* p, void* dispatcher, const void* impl, void* data) {
    if (p->dispatcher) return -1;
    p->dispatcher = dispatcher;
    p->impl = impl;
    p->data = data;
    return 0;
}
void wl_proxy_destroy(struct proxy* p) { p->cls = "destroyed"; p->dispatcher = NULL; }
#endif

#ifdef XCB
static struct { uint8_t e[32]; } queue[64];
static int put, got;
void fake_event(const uint8_t* e) { memcpy(queue[put++ % 64].e, e, 32); }
static int connection, layout_changes;   // Cinder's own connection, and what the server has to tell it
static uint32_t second_y = 'z';
// setxkbmap: only a connection without XKB (Cinder's) hears of it as a core MappingNotify.
void fake_layout(uint32_t y) { second_y = y; layout_changes++; }
static __attribute__((noinline)) void* take(void* conn) {
    if (conn == &connection) {
        if (!layout_changes) return NULL;
        layout_changes--;
        uint8_t* m = calloc(1, 32);
        m[0] = 34;
        return m;
    }
    if (!conn || got == put) return NULL;
    void* e = malloc(32);
    memcpy(e, queue[got++ % 64].e, 32);
    return e;
}
void* xcb_poll_for_event(void* conn) { return conn ? take(conn) : NULL; }
void* xcb_wait_for_event(void* conn) { return conn ? take(conn) : NULL; }
void* xcb_poll_for_queued_event(void* conn) { return conn ? take(conn) : NULL; }
struct cookie { unsigned sequence; };
void* xcb_connect(const char* name, int* screen) { (void)name; (void)screen; return &connection; }
int xcb_connection_has_error(void* c) { (void)c; return 0; }
void xcb_disconnect(void* c) { (void)c; }
// The windows asked to draw a pixel again, reached the server at the flush.
static uint32_t cleared[16];
static int n_cleared, n_flushed;
int fake_cleared(uint32_t* out) { int n = n_flushed; memcpy(out, cleared, sizeof cleared); n_cleared = n_flushed = 0; return n; }
struct cookie xcb_clear_area(void* c, uint8_t exposures, uint32_t window, int16_t x, int16_t y, uint16_t w, uint16_t h) {
    if (c == &connection && exposures && !x && !y && w == 1 && h == 1 && n_cleared < 16) cleared[n_cleared++] = window;
    return (struct cookie){3};
}
int xcb_flush(void* c) { (void)c; n_flushed = n_cleared; return 1; }
struct cookie xcb_query_keymap(void* c) { (void)c; return (struct cookie){1}; }
void* xcb_query_keymap_reply(void* c, struct cookie k, void** err) {
    (void)c; (void)k; (void)err;
    uint8_t* r = calloc(1, 40);
    r[8 + 22 / 8] |= 1 << 22 % 8;   // Backspace is down
    return r;
}
// Two layouts, two keysyms each: keycode 29 (a US keyboard's Y) is y in the first and z in the second.
struct cookie xcb_get_keyboard_mapping(void* c, uint8_t first, uint8_t count) { (void)c; (void)first; (void)count; return (struct cookie){2}; }
void* xcb_get_keyboard_mapping_reply(void* c, struct cookie k, void** err) {
    (void)c; (void)k; (void)err;
    uint32_t* r = calloc(1, 32 + 248 * 4 * 4);
    ((uint8_t*)r)[1] = 4;
    r[1] = 248 * 4;
    uint32_t* key = r + 8 + (29 - 8) * 4;
    key[0] = 'y'; key[1] = 'Y'; key[2] = second_y; key[3] = 'Z';
    r[8 + (111 - 8) * 4] = 0xFF52;   // Up
    return r;
}
#endif

#ifdef XKB
// A keymap whose text is "yz": keycode 29 is y in the first layout and z in the second.
void* xkb_context_new(int flags) { (void)flags; return malloc(1); }
void xkb_context_unref(void* c) { free(c); }
void* xkb_keymap_new_from_buffer(void* c, const char* text, size_t n, int format, int flags) {
    (void)c; (void)flags;
    return format == 1 && n == 2 && !memcmp(text, "yz", 2) ? malloc(1) : NULL;
}
void xkb_keymap_unref(void* m) { free(m); }
uint32_t xkb_keymap_num_layouts(void* m) { (void)m; return 2; }
int xkb_keymap_key_get_syms_by_level(void* m, uint32_t key, uint32_t layout, uint32_t level, const uint32_t** out) {
    (void)m;
    static const uint32_t y = 'y', z = 'z', up = 0xFF52;
    *out = key == 29 && !level ? (layout ? &z : &y) : key == 111 ? &up : NULL;
    return *out ? 1 : 0;
}
#endif
