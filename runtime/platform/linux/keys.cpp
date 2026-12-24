// GetKeyState / GetAsyncKeyState on Linux: whether a key is held, for a click that asks (Backspace +
// click in MessageClickActions).
//
//   - Wayland: a client only hears keys through its own wl_keyboard, so Phoenix's is listened to.
//     Phoenix (the wayland-backend crate) loads libwayland-client with dlopen and gives every object
//     one dispatcher with wl_proxy_add_dispatcher. That function is hooked before Phoenix's main()
//     runs; a wl_keyboard gets Cinder's dispatcher, which notes the key and calls Phoenix's. No other
//     object is touched. wl_proxy_destroy tells when a keyboard goes away with keys down. These are
//     libwayland's public ABI, so no Phoenix build matters.
//   - X11: the server is asked at the click (xcb_query_keymap, on a connection of Cinder's own).
//     Keycodes are the evdev code + 8, as on every server that uses evdev or libinput.
//
// Only the held state is kept, in memory: keys are not logged, stored or passed to plugins.
#include <windows.h>
#include "MinHook.h"
#include "platform/linux/held_keys.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <mutex>

#include "core/log.h"

namespace {
using Dispatcher = int (*)(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args);
using AddDispatcher = int (*)(void* proxy, Dispatcher dispatcher, const void* impl, void* data);
using GetClass = const char* (*)(void* proxy);
using Destroy = void (*)(void* proxy);

AddDispatcher g_add = nullptr;
Destroy g_destroy = nullptr;
GetClass g_class = nullptr;
std::atomic<Dispatcher> g_phoenix{nullptr};   // the dispatcher Phoenix gives its keyboards
std::atomic<bool> g_wayland{false};           // a keyboard is listened to
HeldKeys g_held;

int on_keyboard(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args) {
    if (args) g_held.event(opcode, args);
    return g_phoenix.load(std::memory_order_acquire)(impl, proxy, opcode, message, args);
}

int add_dispatcher(void* proxy, Dispatcher dispatcher, const void* impl, void* data) {
    const char* cls = proxy && dispatcher ? g_class(proxy) : nullptr;
    if (!cls || strcmp(cls, "wl_keyboard") != 0) return g_add(proxy, dispatcher, impl, data);
    // One dispatcher serves every keyboard (a second seat's too). Another one would need a table:
    // that keyboard is left alone.
    Dispatcher known = nullptr;
    if (!g_phoenix.compare_exchange_strong(known, dispatcher) && known != dispatcher) {
        vp_log("keys: a keyboard with another dispatcher, not listened to");
        return g_add(proxy, dispatcher, impl, data);
    }
    if (!g_held.listen(proxy)) return g_add(proxy, dispatcher, impl, data);
    int rc = g_add(proxy, &on_keyboard, impl, data);
    if (rc != 0) g_held.gone(proxy);
    if (rc == 0 && !g_wayland.exchange(true)) vp_log("keys: held keys come from Phoenix's Wayland keyboard");
    return rc;
}

// Runs for every Wayland object, a few times a frame: only four pointers are compared.
void destroy(void* proxy) {
    g_held.gone(proxy);   // before the address can belong to another object
    g_destroy(proxy);
}

// ---- X11 (libxcb's public ABI)
struct XCookie { unsigned sequence; };
struct XKeymapReply { uint8_t response_type, pad; uint16_t sequence; uint32_t length; uint8_t keys[32]; };
struct X11 {
    void* conn = nullptr;
    XCookie (*query)(void*) = nullptr;
    XKeymapReply* (*reply)(void*, XCookie, void**) = nullptr;
};

X11 x11_open() {
    X11 x;
    const char* display = getenv("DISPLAY");
    if (!display || !*display) return x;
    void* h = dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!h) return x;
    auto connect = (void* (*)(const char*, int*))dlsym(h, "xcb_connect");
    auto has_error = (int (*)(void*))dlsym(h, "xcb_connection_has_error");
    auto disconnect = (void (*)(void*))dlsym(h, "xcb_disconnect");
    x.query = (XCookie (*)(void*))dlsym(h, "xcb_query_keymap");
    x.reply = (XKeymapReply* (*)(void*, XCookie, void**))dlsym(h, "xcb_query_keymap_reply");
    if (!connect || !has_error || !disconnect || !x.query || !x.reply) return x;
    void* conn = connect(nullptr, nullptr);
    if (has_error(conn)) disconnect(conn);   // never null, even when it failed
    else x.conn = conn;
    vp_log("keys: %s", x.conn ? "held keys come from the X server" : "no connection to the X server, no held keys");
    return x;
}

bool x11_held(EvdevKeys k) {
    static std::mutex mu;
    std::lock_guard<std::mutex> lk(mu);
    static X11 x = x11_open();   // at the first question
    if (!x.conn) return false;
    XKeymapReply* r = x.reply(x.conn, x.query(x.conn), nullptr);
    if (!r) return false;
    auto down = [r](uint32_t key) { uint32_t c = key + 8; return key && c < 256 && (r->keys[c / 8] >> (c % 8) & 1); };
    bool on = down(k.a) || down(k.b);
    free(r);
    return on;
}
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
    bool on = g_wayland.load(std::memory_order_relaxed) ? g_held.held(k.a) || (k.b && g_held.held(k.b)) : x11_held(k);
    return on ? (short)0x8000 : 0;
}
