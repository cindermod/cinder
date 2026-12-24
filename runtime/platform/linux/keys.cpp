// Phoenix's keys on Linux: whether a key is held for a click that asks (GetKeyState / GetAsyncKeyState:
// Backspace + click in MessageClickActions), plugin keybinds (__native.keyWant), and whether a window of
// Phoenix's has the keyboard focus (os_app_focused).
//
//   - Wayland: a client only hears keys through its own wl_keyboard, so Phoenix's is listened to.
//     Phoenix (the wayland-backend crate) loads libwayland-client with dlopen and gives every object
//     one dispatcher with wl_proxy_add_dispatcher. That function is hooked before Phoenix's main()
//     runs; a wl_keyboard gets Cinder's dispatcher, which notes the event and calls Phoenix's. No other
//     object is touched. wl_proxy_destroy tells when a keyboard goes away with keys down. These are
//     libwayland's public ABI, so no Phoenix build matters.
//   - X11: the functions that hand a program its next event (xcb_poll_for_event and the two like it)
//     are hooked the same way, for keybinds and the focus. If Phoenix gets its events some other way
//     none is ever seen: keybinds then do nothing and the focus stays unknown. Held keys are asked
//     of the server at the click (xcb_query_keymap, on a connection of Cinder's own). Keycodes are the
//     evdev code + 8, as on every server that uses evdev or libinput.
//
// Every event goes on to Phoenix but one: the press (its repeats, its release) of a combination a
// plugin asked for, as on Windows (core/links.cpp). That is the only key a plugin is told about. The
// others are not logged, stored or passed on: what is kept, in memory, is which keys are down now and
// when F1 to F24 last went down (NoF1 asks that of F1).
#include <windows.h>
#include "MinHook.h"
#include "core/key_wants.h"
#include "platform/linux/held_keys.h"
#include "platform/linux/os.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <memory>
#include <mutex>
#include <string>
#include <sys/mman.h>
#include <system_error>
#include <thread>
#include <unistd.h>

#include "core/log.h"

namespace {
HeldKeys g_held;                      // from Wayland
std::atomic<bool> g_wayland{false};   // a keyboard is listened to
std::atomic<int> g_x_focus{-1};       // X11: a window of Phoenix's has the focus (-1: no event said so yet)

// ---- plugin keybinds, for both
KeyWants g_wants;
std::atomic<void (*)(int vk, int mods, bool repeat)> g_listener{nullptr};
KeyGrab g_grab;                                  // Phoenix's window thread only
std::atomic<ULONGLONG> g_fkey_at[24] = {};       // when F1..F24 last went down

// The user's layout, read only once a plugin wants a key.
std::mutex g_table_mu;
std::shared_ptr<const KeyTable> g_table;         // null: not read yet (places on a US keyboard then)
std::string g_keymap;                            // Wayland: the keymap to read it from, "" once read
bool g_x_table_old = true;                       // X11: not asked of the server yet

int vk_of(uint32_t code, uint32_t group) {
    std::shared_ptr<const KeyTable> t;
    {
        std::lock_guard<std::mutex> lk(g_table_mu);
        t = g_table;
    }
    return t ? t->of(code, group) : vk_of_place(code);
}

void note_press(uint32_t code) {
    const int vk = code >= 59 && code <= 194 ? vk_of_place(code) : 0;   // KEY_F1 .. KEY_F24
    if (vk >= 0x70 && vk <= 0x87) g_fkey_at[vk - 0x70].store(GetTickCount64(), std::memory_order_relaxed);
}

// A key event: what to do with it, and (when it is a plugin's) the key and its modifiers.
KeyGrab::Do on_key(uint32_t code, uint32_t state, int held_mods, uint32_t group, int* vk, int* mods) {
    if (state == 1) note_press(code);
    int m = -1;
    if (state && g_wants.any() && g_listener.load(std::memory_order_relaxed)) {
        *vk = vk_of(code, group);
        if (*vk) m = g_wants.match(*vk, held_mods);
    }
    *mods = m;
    return g_grab.key(code, state, m >= 0);
}

void tell(int vk, int mods, bool repeat) {
    if (auto fn = g_listener.load()) fn(vk, mods, repeat);   // hands it to the JS thread
}

// ---- Wayland
using Dispatcher = int (*)(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args);
using AddDispatcher = int (*)(void* proxy, Dispatcher dispatcher, const void* impl, void* data);
using GetClass = const char* (*)(void* proxy);
using Destroy = void (*)(void* proxy);

AddDispatcher g_add = nullptr;
Destroy g_destroy = nullptr;
GetClass g_class = nullptr;
std::atomic<Dispatcher> g_phoenix{nullptr};   // the dispatcher Phoenix gives its keyboards

// A Wayland client repeats a held key itself, and Phoenix never saw this one: Cinder does it, at the
// rate the user set. It ends with the key, its modifiers, the focus or the plugin's wish.
std::atomic<int> g_rate{0}, g_delay{0};   // per second (0: none), ms
std::atomic<unsigned> g_repeat{0};        // the one that runs; anything that ends it counts it up
void repeat(int vk, int mods) {
    const unsigned mine = ++g_repeat;
    const int rate = g_rate.load(), delay = g_delay.load(), held = g_held.mods();
    if (rate <= 0) return;
    try {
        std::thread([=] {
            usleep((useconds_t)(delay < 0 ? 0 : delay) * 1000);
            while (g_repeat.load() == mine && g_held.mods() == held && g_wants.match(vk, held) >= 0) {
                tell(vk, mods, true);
                usleep(1000000u / (unsigned)rate);
            }
        }).detach();
    } catch (const std::system_error&) {}   // no thread: it just doesn't repeat
}

// libxkbcommon's public ABI (Phoenix reads the keymap with it too).
struct Xkb {
    void* (*context_new)(int) = nullptr;
    void (*context_unref)(void*) = nullptr;
    void* (*keymap_new)(void*, const char*, size_t, int, int) = nullptr;
    void (*keymap_unref)(void*) = nullptr;
    uint32_t (*num_layouts)(void*) = nullptr;
    int (*syms)(void*, uint32_t key, uint32_t layout, uint32_t level, const uint32_t** out) = nullptr;
    bool ok = false;
};
const Xkb& xkb() {
    static const Xkb lib = [] {
        Xkb x;
        void* h = dlopen("libxkbcommon.so.0", RTLD_NOW | RTLD_LOCAL);
        if (!h) return x;
        x.context_new = (decltype(x.context_new))dlsym(h, "xkb_context_new");
        x.context_unref = (decltype(x.context_unref))dlsym(h, "xkb_context_unref");
        x.keymap_new = (decltype(x.keymap_new))dlsym(h, "xkb_keymap_new_from_buffer");
        x.keymap_unref = (decltype(x.keymap_unref))dlsym(h, "xkb_keymap_unref");
        x.num_layouts = (decltype(x.num_layouts))dlsym(h, "xkb_keymap_num_layouts");
        x.syms = (decltype(x.syms))dlsym(h, "xkb_keymap_key_get_syms_by_level");
        x.ok = x.context_new && x.context_unref && x.keymap_new && x.keymap_unref && x.num_layouts && x.syms;
        return x;
    }();
    return lib;
}

std::shared_ptr<KeyTable> table_of_keymap(const std::string& text) {
    const Xkb& x = xkb();
    void* ctx = x.ok ? x.context_new(0) : nullptr;
    void* map = ctx ? x.keymap_new(ctx, text.data(), strnlen(text.data(), text.size()), 1 /* text v1 */, 0) : nullptr;
    std::shared_ptr<KeyTable> t;
    if (map) {
        t = std::make_shared<KeyTable>();
        t->fill(x.num_layouts(map), [&](uint32_t code, uint32_t group) -> uint32_t {
            const uint32_t* out = nullptr;
            return x.syms(map, code + 8, group, 0, &out) == 1 && out ? out[0] : 0;
        });
        x.keymap_unref(map);
    }
    if (ctx) x.context_unref(ctx);
    return t;
}

// The layout from the keymap last sent, if a plugin wants a key and it isn't read yet.
void read_keymap() {
    std::lock_guard<std::mutex> lk(g_table_mu);
    if (g_keymap.empty() || !g_wants.any()) return;
    g_table = table_of_keymap(g_keymap);
    g_keymap.clear();
    if (!g_table) vp_log("keys: the keyboard layout could not be read, keybinds go by a US keyboard's places");
}

// keymap(format, fd, size): the descriptor is Phoenix's, which closes it when it has read it.
void keep_keymap(const WlArgument* args) {
    const size_t size = args[2].u;
    if (args[0].u != 1 || !size || size > (16u << 20)) return;
    void* p = mmap(nullptr, size, PROT_READ, MAP_PRIVATE, args[1].h, 0);
    if (p == MAP_FAILED) return;
    {
        std::lock_guard<std::mutex> lk(g_table_mu);
        g_keymap.assign((const char*)p, size);
    }
    munmap(p, size);
    read_keymap();
}

int on_keyboard(const void* impl, void* proxy, uint32_t opcode, const void* message, WlArgument* args) {
    if (args) {
        g_held.event(opcode, args);
        if (opcode == 0) {
            keep_keymap(args);
        } else if (opcode == 1 || opcode == 2) {
            g_grab.clear();
            ++g_repeat;
        } else if (opcode == 3) {
            int vk = 0, mods = 0;
            switch (on_key(args[2].u, args[3].u, g_held.mods(), g_held.group(), &vk, &mods)) {
                case KeyGrab::kPass: break;
                case KeyGrab::kDrop: if (!args[3].u) ++g_repeat; return 0;
                case KeyGrab::kFire: tell(vk, mods, false); repeat(vk, mods); return 0;
                case KeyGrab::kFireAgain: tell(vk, mods, true); return 0;
            }
        } else if (opcode == 5) {   // repeat_info(rate, delay)
            g_rate = args[0].i;
            g_delay = args[1].i;
        }
    }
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
    if (rc == 0 && !g_wayland.exchange(true)) vp_log("keys: keys and the focus come from Phoenix's Wayland keyboard");
    return rc;
}

// Runs for every Wayland object, a few times a frame: only four pointers are compared.
void destroy(void* proxy) {
    if (g_held.gone(proxy)) {   // before the address can belong to another object
        g_grab.clear();
        ++g_repeat;
    }
    g_destroy(proxy);
}

// ---- X11 (libxcb's public ABI)
struct XCookie { unsigned sequence; };
struct XKeymapReply { uint8_t response_type, pad; uint16_t sequence; uint32_t length; uint8_t keys[32]; };
struct XMappingReply { uint8_t response_type, per_key; uint16_t sequence; uint32_t length; uint8_t pad[24]; };   // the keysyms follow
struct X11 {
    void* conn = nullptr;
    XCookie (*query)(void*) = nullptr;
    XKeymapReply* (*reply)(void*, XCookie, void**) = nullptr;
    XCookie (*mapping)(void*, uint8_t first, uint8_t count) = nullptr;
    XMappingReply* (*mapping_reply)(void*, XCookie, void**) = nullptr;
    XCookie (*clear)(void*, uint8_t exposures, uint32_t window, int16_t x, int16_t y, uint16_t w, uint16_t h) = nullptr;
    int (*flush)(void*) = nullptr;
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
    x.mapping = (XCookie (*)(void*, uint8_t, uint8_t))dlsym(h, "xcb_get_keyboard_mapping");
    x.mapping_reply = (XMappingReply* (*)(void*, XCookie, void**))dlsym(h, "xcb_get_keyboard_mapping_reply");
    x.clear = (XCookie (*)(void*, uint8_t, uint32_t, int16_t, int16_t, uint16_t, uint16_t))dlsym(h, "xcb_clear_area");
    x.flush = (int (*)(void*))dlsym(h, "xcb_flush");
    if (!connect || !has_error || !disconnect || !x.query || !x.reply) return x;
    void* conn = connect(nullptr, nullptr);
    if (has_error(conn)) disconnect(conn);   // never null, even when it failed
    else x.conn = conn;
    vp_log("keys: %s", x.conn ? "held keys come from the X server" : "no connection to the X server, no held keys");
    return x;
}
std::mutex g_x11_mu;
X11& x11() {   // under g_x11_mu
    static X11 x = x11_open();   // at the first question
    return x;
}

bool x11_held(EvdevKeys k) {
    std::lock_guard<std::mutex> lk(g_x11_mu);
    const X11& x = x11();
    if (!x.conn) return false;
    XKeymapReply* r = x.reply(x.conn, x.query(x.conn), nullptr);
    if (!r) return false;
    auto down = [r](uint32_t key) { uint32_t c = key + 8; return key && c < 256 && (r->keys[c / 8] >> (c % 8) & 1); };
    bool on = down(k.a) || down(k.b);
    free(r);
    return on;
}

using NextEvent = void* (*)(void* conn);
constexpr int kNextEvents = 3;
const char* const kNextNames[kNextEvents] = {"xcb_poll_for_event", "xcb_wait_for_event", "xcb_poll_for_queued_event"};
NextEvent g_next[kNextEvents] = {};

// Whether the keyboard changed since the last look. The server tells Cinder's own connection: one that
// uses XKB, as Phoenix's does, gets no core MappingNotify when setxkbmap changes the layout.
bool x_mapping_changed() {
    std::lock_guard<std::mutex> lk(g_x11_mu);
    void* conn = x11().conn;
    if (!conn || !g_next[0]) return false;
    bool changed = false;
    while (auto* e = (uint8_t*)g_next[0](conn)) {   // (one read that doesn't wait, when there is nothing)
        changed |= (e[0] & 0x7f) == 34;   // MappingNotify
        free(e);
    }
    return changed;
}

// The layout from the server, if a plugin wants a key and the one here is out of date. The core
// protocol gives the first two layouts (two keysyms each).
void read_x_mapping() {
    if (!g_wants.any()) return;
    const bool changed = x_mapping_changed();
    {
        std::lock_guard<std::mutex> lk(g_table_mu);
        if (!g_x_table_old && !changed) return;
        g_x_table_old = false;
    }
    std::shared_ptr<KeyTable> t;
    {
        std::lock_guard<std::mutex> lk(g_x11_mu);
        const X11& x = x11();
        if (x.conn && x.mapping && x.mapping_reply) {
            if (XMappingReply* r = x.mapping_reply(x.conn, x.mapping(x.conn, 8, 248), nullptr)) {
                const uint32_t per = r->per_key, *syms = (const uint32_t*)(r + 1), n = r->length;
                t = std::make_shared<KeyTable>();
                t->fill(per > 2 ? 2 : 1, [&](uint32_t code, uint32_t group) -> uint32_t {
                    const uint32_t at = code * per;
                    if (!per || at + per > n) return 0;
                    const uint32_t sym = syms[at + group * 2];
                    return sym ? sym : syms[at];
                });
                free(r);
            }
        }
    }
    std::lock_guard<std::mutex> lk(g_table_mu);
    g_table = std::move(t);
    if (!g_table) vp_log("keys: the keyboard layout could not be read, keybinds go by a US keyboard's places");
}

uint32_t u32_at(const uint8_t* e, size_t at) { uint32_t v; memcpy(&v, e + at, 4); return v; }

// Phoenix's windows, for os_wake_windows: the ones the server asked it to draw. 0: free.
constexpr int kWindows = 8;
std::atomic<uint32_t> g_x_windows[kWindows] = {};
void window_seen(uint32_t id) {
    for (auto& w : g_x_windows) if (w.load(std::memory_order_relaxed) == id) return;
    for (auto& w : g_x_windows) {
        uint32_t none = 0;
        if (w.compare_exchange_strong(none, id)) return;
    }
}
void window_gone(uint32_t id) {
    for (auto& w : g_x_windows) { uint32_t was = id; w.compare_exchange_strong(was, 0); }
}

// An X event on its way to Phoenix: true when it is a plugin's key and Phoenix doesn't get it.
bool x_event(const uint8_t* e, const char* from) {
    const uint8_t type = e[0] & 0x7f;
    if (type == 12) { window_seen(u32_at(e, 4)); return false; }   // Expose
    if (type == 17) { window_gone(u32_at(e, 8)); return false; }   // DestroyNotify
    if (type == 9 || type == 10) {   // FocusIn, FocusOut
        // Not those only about the pointer (detail 5 to 7), nor those of a keyboard grab, which is not a
        // change of window (mode 1 and 2, at +8).
        if (e[1] < 5 && e[8] != 1 && e[8] != 2) {
            g_x_focus = type == 9;
            g_grab.clear();   // a release may have gone to another window
        }
        return false;
    }
    if (type != 2 && type != 3) return false;   // KeyPress, KeyRelease
    static std::once_flag once;
    std::call_once(once, [from] { vp_log("keys: Phoenix gets its X11 keys from %s", from); });
    if (e[1] < 8 || u32_at(e, 12) == u32_at(e, 8)) return false;   // (event == root: a hotkey grabbed for every window)
    const uint32_t code = e[1] - 8u;
    // A held key repeats as release and press with one time: that press is the same one still down.
    static uint32_t up_code = 0, up_at = 0;
    const uint32_t at = u32_at(e, 4);
    uint16_t state;
    memcpy(&state, e + 28, 2);
    if (type == 2) read_x_mapping();
    int vk = 0, mods = 0;
    const KeyGrab::Do what = on_key(code, type == 2, HeldKeys::mods_of_x(state), state >> 13 & 3, &vk, &mods);
    if (type == 3) {
        up_code = what == KeyGrab::kDrop ? code : 0;
        up_at = at;
    }
    if (what == KeyGrab::kFire || what == KeyGrab::kFireAgain)
        tell(vk, mods, what == KeyGrab::kFireAgain || (code == up_code && at == up_at));
    return what != KeyGrab::kPass;
}

template <int I> void* next_event(void* conn) {
    void* e = g_next[I](conn);
    while (e && x_event((const uint8_t*)e, kNextNames[I])) {
        free(e);   // libxcb's events are malloc's, the receiver frees them
        e = g_next[I](conn);
    }
    return e;
}

bool hook(void* target, void* detour, void** orig, const char* what) {
    MH_Initialize();   // the runtime's own call later finds it done
    MH_STATUS st = MH_CreateHook(target, detour, orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    if (st != MH_OK) vp_log("keys: %s: %s", what, MH_StatusToString(st));
    return st == MH_OK;
}

bool set(const char* name) { const char* v = getenv(name); return v && *v; }
bool on_wayland() { return set("WAYLAND_DISPLAY") || set("WAYLAND_SOCKET"); }
}  // namespace

// From the constructor, before Phoenix's main(): its keyboard's dispatcher is set once, at start.
void linux_keys_install() {
    const bool wayland = on_wayland();
    if (wayland) {
        void* h = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_LOCAL);   // the copy Phoenix's dlopen returns
        void* add = h ? dlsym(h, "wl_proxy_add_dispatcher") : nullptr;
        void* gone = h ? dlsym(h, "wl_proxy_destroy") : nullptr;
        g_class = h ? (GetClass)dlsym(h, "wl_proxy_get_class") : nullptr;
        if (!add || !gone || !g_class) vp_log("keys: no libwayland-client, no keys on Wayland");
        // wl_proxy_destroy first: without it no keyboard is listened to, or its keys could stay down for good.
        else if (hook(gone, (void*)&destroy, (void**)&g_destroy, "wl_proxy_destroy"))
            hook(add, (void*)&add_dispatcher, (void**)&g_add, "wl_proxy_add_dispatcher");
    }
    // On a Wayland desktop only if it is loaded anyway: Phoenix may still have been told to use X11.
    if (void* h = set("DISPLAY") ? dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL | (wayland ? RTLD_NOLOAD : 0)) : nullptr) {
        void* const detours[kNextEvents] = {(void*)&next_event<0>, (void*)&next_event<1>, (void*)&next_event<2>};
        for (int i = 0; i < kNextEvents; i++)
            if (void* fn = dlsym(h, kNextNames[i])) hook(fn, detours[i], (void**)&g_next[i], kNextNames[i]);
    }
}

// Whether Phoenix's keys can be seen at all: plugin keybinds (js/cinder.js's feature "keys").
bool linux_keys_on() { return g_add || g_next[0] || g_next[1] || g_next[2]; }

// The high bit of GetKeyState's result: held. Its low bit (a lock key's toggle) is not known here.
short cinder_key_state(int vk) {
    EvdevKeys k = evdev_of_vk(vk);
    if (!k.a) return 0;
    bool on = g_wayland.load(std::memory_order_relaxed) ? g_held.held(k.a) || (k.b && g_held.held(k.b)) : x11_held(k);
    return on ? (short)0x8000 : 0;
}

void cinder_key_want(int vk, int mods, bool on) {
    g_wants.want(vk, mods, on);
    // The layout is read here, on the thread of the plugins, not at the first key.
    if (g_wayland.load(std::memory_order_relaxed)) read_keymap();
    else if (g_next[0] && !on_wayland()) read_x_mapping();
}
void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat)) { g_listener = fn; }

// Held now, or (F1 to F24 only) pressed in Phoenix's window within the last ms.
bool cinder_key_pressed_within(int vk, unsigned ms) {
    if (vk < 0 || vk > 255) return false;
    if (cinder_key_state(vk)) return true;
    if (vk < 0x70 || vk > 0x87) return false;
    ULONGLONG at = g_fkey_at[vk - 0x70].load(std::memory_order_relaxed);
    return at && GetTickCount64() - at <= ms;
}

// An exposure is what makes Phoenix run a frame on X11 without any input: the server is asked for one, from Cinder's own
// connection. Of the whole window (0: to its edge), as a part that is covered or off screen gives none. Nothing is
// painted (its windows have no background).
bool os_wake_windows() {
    uint32_t ids[kWindows];
    int n = 0;
    for (auto& w : g_x_windows) if (uint32_t id = w.load(std::memory_order_relaxed)) ids[n++] = id;
    if (!n) return false;
    std::lock_guard<std::mutex> lk(g_x11_mu);
    const X11& x = x11();
    if (!x.conn || !x.clear || !x.flush) return false;
    for (int i = 0; i < n; i++) x.clear(x.conn, 1, ids[i], 0, 0, 0, 0);
    return x.flush(x.conn) > 0;
}

bool os_app_focused() {
    if (g_wayland.load(std::memory_order_relaxed)) return g_held.focused();
    return g_x_focus.load(std::memory_order_relaxed) == 1;
}
