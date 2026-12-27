// GetKeyState / GetAsyncKeyState on Linux: whether a key is held, for a click that asks (Backspace +
// click in MessageClickActions). And whether Discord has the keyboard (a notification or a toast) and the
// pointer (a hover that has to end): os_app_focused and os_pointer_inside.
//
//   - Wayland: a client only hears keys through its own wl_keyboard, so Phoenix's is listened to.
//     Phoenix (the wayland-backend crate) loads libwayland-client with dlopen and gives every object
//     one dispatcher with wl_proxy_add_dispatcher. That function is hooked before Phoenix's main()
//     runs; a wl_keyboard or wl_pointer gets Cinder's dispatcher, which notes the key, enter or leave
//     and calls Phoenix's. No other object is touched. wl_proxy_destroy tells when a keyboard goes away
//     with keys down. These are libwayland's public ABI, so no Phoenix build matters.
//   - X11: the server is asked at the click (xcb_query_keymap, on a connection of Cinder's own).
//     Keycodes are the evdev code + 8, as on every server that uses evdev or libinput. A window is
//     Discord's when its _NET_WM_PID says so.
// Which key Backspace is comes from the user's layout on both (platform/linux/layout_keys.h).
//
// Only the held state is kept, in memory: keys are not logged, stored or passed to plugins.
#include <windows.h>
#include "MinHook.h"
#include "platform/linux/held_keys.h"
#include "platform/linux/input_keys.h"
#include "platform/linux/layout_keys.h"
#include "platform/linux/os.h"
#include "platform/linux/seat_focus.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <mutex>
#include <type_traits>
#include <vector>
#include <unistd.h>

#include "core/log.h"

namespace {
using Dispatcher = int (*)(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args);
using AddDispatcher = int (*)(void* proxy, Dispatcher dispatcher, const void* impl, void* data);
using GetClass = const char* (*)(void* proxy);
using Destroy = void (*)(void* proxy);

AddDispatcher g_add = nullptr;
Destroy g_destroy = nullptr;
GetClass g_class = nullptr;
std::atomic<Dispatcher> g_phoenix{nullptr};   // the dispatcher Phoenix gives its keyboards and pointers
std::atomic<bool> g_wayland{false};           // a keyboard is listened to
HeldKeys g_held;
SeatFocus g_keyboards, g_pointers;
LayoutKeys g_layout;

// Both wl_keyboard and wl_pointer: 0 or 1 is enter(serial, surface, ...), the next one leave.
void note_focus(SeatFocus& f, const void* proxy, uint32_t opcode, uint32_t enter, const WlArgument* args) {
    if (opcode == enter) f.enter(proxy, args[1].o);
    else if (opcode == enter + 1) f.leave(proxy);
}
int on_pointer(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args) {
    if (args) note_focus(g_pointers, proxy, opcode, 0, args);
    return g_phoenix.load(std::memory_order_acquire)(impl, proxy, opcode, message, args);
}
int on_keyboard(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args) {
    if (args) {
        g_held.event(opcode, args);
        note_focus(g_keyboards, proxy, opcode, 1, args);
        if (opcode == 0) g_layout.keymap(args[0].u, args[1].h, args[2].u);
        else if (opcode == 4) g_layout.layout(args[4].u);
    }
    return g_phoenix.load(std::memory_order_acquire)(impl, proxy, opcode, message, args);
}

int add_dispatcher(void* proxy, Dispatcher dispatcher, const void* impl, void* data) {
    const char* cls = proxy && dispatcher ? g_class(proxy) : nullptr;
    const bool keyboard = cls && !strcmp(cls, "wl_keyboard"), pointer = cls && !strcmp(cls, "wl_pointer");
    if (!keyboard && !pointer) return g_add(proxy, dispatcher, impl, data);
    // One dispatcher serves them all (a second seat's too). Another one would need a table: that
    // keyboard or pointer is left alone.
    Dispatcher known = nullptr;
    if (!g_phoenix.compare_exchange_strong(known, dispatcher) && known != dispatcher) {
        vp_log("keys: a %s with another dispatcher, not listened to", keyboard ? "keyboard" : "pointer");
        return g_add(proxy, dispatcher, impl, data);
    }
    if (pointer) {
        if (!g_pointers.listen(proxy)) return g_add(proxy, dispatcher, impl, data);
        int rc = g_add(proxy, &on_pointer, impl, data);
        if (rc != 0) g_pointers.gone(proxy);
        return rc;
    }
    if (!g_held.listen(proxy)) return g_add(proxy, dispatcher, impl, data);
    g_keyboards.listen(proxy);
    int rc = g_add(proxy, &on_keyboard, impl, data);
    if (rc != 0) { g_held.gone(proxy); g_keyboards.gone(proxy); }
    if (rc == 0 && !g_wayland.exchange(true)) vp_log("keys: held keys come from Phoenix's Wayland keyboard");
    return rc;
}

// Runs for every Wayland object, a few times a frame: only some pointers are compared.
void destroy(void* proxy) {
    g_held.gone(proxy);   // before the address can belong to another object
    g_keyboards.gone(proxy);
    g_pointers.gone(proxy);
    g_destroy(proxy);
}

// ---- X11 (libxcb's public ABI)
struct XCookie { unsigned sequence; };
struct XKeymapReply { uint8_t response_type, pad; uint16_t sequence; uint32_t length; uint8_t keys[32]; };
struct XMappingReply { uint8_t response_type, per_key; uint16_t sequence; uint32_t length; uint8_t pad[24]; uint32_t symbols[1]; };
struct XPointerReply { uint8_t response_type, same_screen; uint16_t sequence; uint32_t length, root, child; int16_t root_x, root_y, win_x, win_y; uint16_t mask; };
struct XAtomReply { uint8_t response_type, pad; uint16_t sequence; uint32_t length, atom; };
struct XPropertyReply { uint8_t response_type, format; uint16_t sequence; uint32_t length, type, bytes_after, value_len; uint8_t pad[12]; uint32_t value[1]; };
struct XScreens { const uint32_t* screen; int rem, index; };   // (a screen starts with its root window)

class X11 {
public:
    static X11& get() { static X11 x; return x; }   // opened at the first question
    bool held(std::vector<uint32_t> keys, bool backspace) {   // (backspace: keys if the layout can't be read)
        std::lock_guard<std::mutex> lk(mu);
        XKeymapReply* r = conn ? keymap_reply(conn, keymap(conn), nullptr) : nullptr;
        if (!r) return false;
        if (backspace) backspace_keys(keys);
        bool on = false;
        for (uint32_t key : keys) {
            uint32_t c = key + 8;
            if (key && c < 256 && (r->keys[c / 8] >> (c % 8) & 1)) on = true;
        }
        free(r);
        return on;
    }
    // The key of the number row that types this character in the layout in use, and whether with Shift; 0: none, or not known.
    int number_row(uint32_t cp, bool* shift) {
        std::lock_guard<std::mutex> lk(mu);
        XPointerReply* p = conn && root && mapping && unicode ? pointer_reply(conn, pointer(conn, root), nullptr) : nullptr;
        if (!p) return 0;
        const uint32_t group = p->mask >> 13 & 3;   // (as in backspace_keys)
        free(p);
        XMappingReply* r = mapping_reply(conn, mapping(conn, 8, 248), nullptr);
        const int digit = r && r->per_key && r->length >= 248u * r->per_key ? number_row_key(r->symbols, r->per_key, group, cp, unicode, shift) : 0;
        free(r);
        return digit;
    }
    // Whether the pointer is over a window of this process: 1, 0, -1 when the server doesn't answer, or -2 when there is none to ask.
    int pointer_inside() {
        std::lock_guard<std::mutex> lk(mu);
        if (!root || !pid_atom) return -2;
        // From the root down: a window manager puts Discord's window into one of its own.
        uint32_t w = root;
        for (int depth = 0; depth < 16; depth++) {
            XPointerReply* r = pointer_reply(conn, pointer(conn, w), nullptr);
            if (!r) return depth ? 0 : -1;
            w = r->same_screen ? r->child : 0;
            free(r);
            if (!w) return 0;
            if (ours(w)) return 1;
        }
        return 0;
    }
    // Whether the active window is this process's. False too where the window manager doesn't say which it is.
    bool focused() {
        std::lock_guard<std::mutex> lk(mu);
        uint32_t w = root && pid_atom ? number(root, active_atom, 33) : 0;   // XCB_ATOM_WINDOW
        return w && ours(w);
    }

private:
    std::mutex mu;
    void* conn = nullptr;
    uint32_t root = 0, pid_atom = 0, active_atom = 0;
    XCookie (*keymap)(void*) = nullptr;
    XKeymapReply* (*keymap_reply)(void*, XCookie, void**) = nullptr;
    XCookie (*mapping)(void*, uint8_t first, uint8_t count) = nullptr;
    XMappingReply* (*mapping_reply)(void*, XCookie, void**) = nullptr;
    XCookie (*pointer)(void*, uint32_t window) = nullptr;
    XPointerReply* (*pointer_reply)(void*, XCookie, void**) = nullptr;
    XCookie (*property)(void*, uint8_t remove, uint32_t window, uint32_t name, uint32_t type, uint32_t offset, uint32_t length) = nullptr;
    XPropertyReply* (*property_reply)(void*, XCookie, void**) = nullptr;
    uint32_t (*unicode)(uint32_t keysym) = nullptr;   // libxkbcommon's, which Phoenix needs too

    X11() {
        const char* display = getenv("DISPLAY");
        if (!display || !*display) return;
        void* h = dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL);
        if (!h) return;
        auto find = [h](auto& fn, const char* name) { return (fn = (std::remove_reference_t<decltype(fn)>)dlsym(h, name)) != nullptr; };
        void* (*connect)(const char*, int*);
        int (*has_error)(void*);
        void (*disconnect)(void*);
        const void* (*setup)(void*);
        XScreens (*screens)(const void*);
        void (*next_screen)(XScreens*);
        XCookie (*atom)(void*, uint8_t only_if_exists, uint16_t length, const char* name);
        XAtomReply* (*atom_reply)(void*, XCookie, void**);
        if (!find(connect, "xcb_connect") || !find(has_error, "xcb_connection_has_error") || !find(disconnect, "xcb_disconnect") ||
            !find(keymap, "xcb_query_keymap") || !find(keymap_reply, "xcb_query_keymap_reply")) return;
        int number = 0;
        void* c = connect(nullptr, &number);
        if (has_error(c)) disconnect(c);   // never null, even when it failed
        else conn = c;
        vp_log("keys: %s", conn ? "held keys come from the X server" : "no connection to the X server, no held keys");
        if (!conn || !find(setup, "xcb_get_setup") || !find(screens, "xcb_setup_roots_iterator") || !find(next_screen, "xcb_screen_next") ||
            !find(atom, "xcb_intern_atom") || !find(atom_reply, "xcb_intern_atom_reply") || !find(pointer, "xcb_query_pointer") ||
            !find(pointer_reply, "xcb_query_pointer_reply") || !find(property, "xcb_get_property") || !find(property_reply, "xcb_get_property_reply")) return;
        XScreens s = screens(setup(conn));
        while (number-- > 0 && s.rem > 1) next_screen(&s);
        if (s.rem > 0) root = *s.screen;
        if (!find(mapping, "xcb_get_keyboard_mapping") || !find(mapping_reply, "xcb_get_keyboard_mapping_reply")) mapping = nullptr;
        if (void* xkb = dlopen("libxkbcommon.so.0", RTLD_NOW | RTLD_LOCAL)) unicode = (decltype(unicode))dlsym(xkb, "xkb_keysym_to_utf32");
        auto named = [&](const char* name) {
            XAtomReply* r = atom_reply(conn, atom(conn, 0, (uint16_t)strlen(name), name), nullptr);
            uint32_t a = r ? r->atom : 0;
            free(r);
            return a;
        };
        active_atom = named("_NET_ACTIVE_WINDOW");
        pid_atom = named("_NET_WM_PID");
    }
    // The keys whose plain symbol is Backspace in the layout in use. keys stays when that can't be told.
    void backspace_keys(std::vector<uint32_t>& keys) {
        XPointerReply* p = root && mapping ? pointer_reply(conn, pointer(conn, root), nullptr) : nullptr;
        if (!p) return;
        const uint32_t group = p->mask >> 13 & 3;   // (the XKB extension puts the layout's number there)
        free(p);
        // The core protocol's table has the first two layouts, two symbols each.
        XMappingReply* r = group < 2 ? mapping_reply(conn, mapping(conn, 8, 248), nullptr) : nullptr;
        if (r && r->per_key && r->length >= 248u * r->per_key) {
            keys.clear();
            for (uint32_t i = 0; i < 248; i++) {
                const uint32_t* s = r->symbols + i * r->per_key;
                uint32_t plain = group && r->per_key > 3 && (s[2] || s[3]) ? s[2] : s[0];
                if (plain == 0xff08) keys.push_back(i);   // XK_BackSpace
            }
        }
        free(r);
    }
    uint32_t number(uint32_t window, uint32_t name, uint32_t type) {   // a property of one number, 0: there is none
        XPropertyReply* r = property_reply(conn, property(conn, 0, window, name, type, 0, 1), nullptr);
        uint32_t v = r && r->format == 32 && r->value_len ? r->value[0] : 0;
        free(r);
        return v;
    }
    bool ours(uint32_t window) { return number(window, pid_atom, 6) == (uint32_t)getpid(); }   // XCB_ATOM_CARDINAL
};
}  // namespace

// From the constructor, before Phoenix's main(): its keyboard's dispatcher is set once, at start.
void linux_keys_install() {
    const char* display = getenv("WAYLAND_DISPLAY");
    const char* socket = getenv("WAYLAND_SOCKET");
    if ((!display || !*display) && (!socket || !*socket)) return;
    void* h = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_LOCAL);   // the copy Phoenix's dlopen returns
    void* add = h ? dlsym(h, "wl_proxy_add_dispatcher") : nullptr;
    void* gone = h ? dlsym(h, "wl_proxy_destroy") : nullptr;
    g_class = h ? (GetClass)dlsym(h, "wl_proxy_get_class") : nullptr;
    if (!add || !gone || !g_class) { vp_log("keys: no libwayland-client, no held keys on Wayland"); return; }
    MH_Initialize();   // the runtime's own call later finds it done
    // wl_proxy_destroy first: without it no keyboard is listened to, or its keys could stay down for good.
    MH_STATUS st = MH_CreateHook(gone, (void*)&destroy, (void**)&g_destroy);
    if (st == MH_OK) st = MH_EnableHook(gone);
    if (st == MH_OK) st = MH_CreateHook(add, (void*)&add_dispatcher, (void**)&g_add);
    if (st == MH_OK) st = MH_EnableHook(add);
    if (st != MH_OK) vp_log("keys: %s, no held keys on Wayland", MH_StatusToString(st));
}

// The high bit of GetKeyState's result: held. Its low bit (a lock key's toggle) is not known here.
short cinder_key_state(int vk) {
    EvdevKeys k = evdev_of_vk(vk);
    if (!k.a) return 0;
    std::vector<uint32_t> keys = {k.a, k.b};
    bool on = false;
    if (g_wayland.load(std::memory_order_relaxed)) {
        if (vk == VK_BACK) g_layout.backspace(keys);
        for (uint32_t key : keys) on = on || (key && g_held.held(key));
    } else on = X11::get().held(keys, vk == VK_BACK);
    return on ? (short)0x8000 : 0;
}

// Wayland: 0. There a key's own event is heard before Phoenix's (on_keyboard), so what is held is never late.
int cinder_number_row_key(uint32_t cp, bool* shift) { return g_wayland.load(std::memory_order_relaxed) ? 0 : X11::get().number_row(cp, shift); }

bool os_app_focused() { return g_wayland.load(std::memory_order_relaxed) ? g_keyboards.on() == 1 : X11::get().focused(); }

int os_pointer_inside() {
    int on = g_pointers.on();
    return on >= 0 ? on : g_wayland.load(std::memory_order_relaxed) ? -1 : X11::get().pointer_inside();
}
