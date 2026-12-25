/* A pretend libxcb.so.1 for test/x11_windows_test.cpp: a screen with a root window (1), window managers' frames in
 * it and applications' windows in those. The test sets what is where. */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct { unsigned sequence; } cookie;
typedef struct { const uint32_t *screen; int rem, index; } screens;

int fake_error, fake_screen;             /* no server; which screen DISPLAY names */
uint32_t fake_child[64], fake_pid[64];   /* what the pointer is on inside each window; its _NET_WM_PID */
uint32_t fake_active;                    /* the root's _NET_ACTIVE_WINDOW */
int fake_far;                            /* the pointer is on another screen */
uint8_t fake_keys[32];
uint32_t fake_symbols[248][4];           /* a key's symbols: two of the first layout, two of the second */
int fake_layout;                         /* the one in use */
int fake_no_symbols;

static char conn;
static uint32_t roots[2] = {50, 1};      /* screen 0 and 1 */
static uint32_t asked_window, asked_name;
static char asked_atom[64];

void *xcb_connect(const char *name, int *screen) { (void)name; *screen = fake_screen; return &conn; }
int xcb_connection_has_error(void *c) { (void)c; return fake_error; }
void xcb_disconnect(void *c) { (void)c; }
const void *xcb_get_setup(void *c) { return c; }
screens xcb_setup_roots_iterator(const void *setup) { (void)setup; screens s = {&roots[0], 2, 0}; return s; }
void xcb_screen_next(screens *s) { s->screen++; s->rem--; }
cookie xcb_query_keymap(void *c) { (void)c; cookie k = {1}; return k; }
void *xcb_query_keymap_reply(void *c, cookie k, void **e) {
    (void)c; (void)k; (void)e;
    uint8_t *r = calloc(1, 40);
    memcpy(r + 8, fake_keys, 32);
    return r;
}
cookie xcb_intern_atom(void *c, uint8_t only, uint16_t length, const char *name) {
    (void)c; (void)only;
    memset(asked_atom, 0, sizeof asked_atom);
    memcpy(asked_atom, name, length);
    cookie k = {2};
    return k;
}
void *xcb_intern_atom_reply(void *c, cookie k, void **e) {
    (void)c; (void)k; (void)e;
    uint32_t *r = calloc(1, 32);
    r[2] = !strcmp(asked_atom, "_NET_WM_PID") ? 301 : !strcmp(asked_atom, "_NET_ACTIVE_WINDOW") ? 302 : 0;
    return r;
}
cookie xcb_query_pointer(void *c, uint32_t window) { (void)c; asked_window = window; cookie k = {3}; return k; }
void *xcb_query_pointer_reply(void *c, cookie k, void **e) {
    (void)c; (void)k; (void)e;
    if (asked_window >= 64 || fake_child[asked_window] == 0xFFFFFFFF) return 0;   /* the window is gone */
    uint32_t *r = calloc(1, 32);
    ((uint8_t *)r)[1] = !fake_far;
    r[2] = 1;
    r[3] = fake_child[asked_window];
    ((uint16_t *)r)[12] = fake_layout << 13;
    return r;
}
cookie xcb_get_keyboard_mapping(void *c, uint8_t first, uint8_t count) { (void)c; cookie k = {first == 8 && count == 248 ? 5 : 0}; return k; }
void *xcb_get_keyboard_mapping_reply(void *c, cookie k, void **e) {
    (void)c; (void)e;
    if (fake_no_symbols || k.sequence != 5) return 0;
    uint32_t *r = calloc(1, 32 + sizeof fake_symbols);
    ((uint8_t *)r)[1] = 4;
    r[1] = 248 * 4;
    memcpy(r + 8, fake_symbols, sizeof fake_symbols);
    return r;
}
cookie xcb_get_property(void *c, uint8_t remove, uint32_t window, uint32_t name, uint32_t type, uint32_t offset, uint32_t length) {
    (void)c; (void)remove; (void)type; (void)offset; (void)length;
    asked_window = window; asked_name = name;
    cookie k = {4};
    return k;
}
void *xcb_get_property_reply(void *c, cookie k, void **e) {
    (void)c; (void)k; (void)e;
    uint32_t v = asked_name == 302 ? (asked_window == 1 ? fake_active : 0) : asked_window < 64 ? fake_pid[asked_window] : 0;
    uint32_t *r = calloc(1, v ? 36 : 32);   /* (none: as short as the real one, so that a read past it is seen) */
    if (v) { ((uint8_t *)r)[1] = 32; r[4] = 1; r[8] = v; }
    return r;
}
