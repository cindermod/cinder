// Keys and clicks on Linux, for what core/links.cpp does on Windows with window messages: plugin
// keybinds (__native.keyWant), "was this key just pressed" (keyPressedWithin), and right clicks
// that Phoenix gets as left ones (BetterUploadButton).
//
// gpui_input is the closure Phoenix gives its window for input, called on the UI thread for every
// real key, click and mouse move, on X11 and on Wayland alike:
//     gpui_input(closure, &PlatformInput) -> {bool propagate, bool default_prevented}   (al, dl)
// It moves the event out, so an event kept from it is freed here, once, with gpui_input_drop, and
// answered as Phoenix answers for a key it handled: {false, false}, after which the platform code
// inserts no text either. (scanner/src/finders/input.rs has the proof of all that.)
//
// This sees every key typed. Nothing of it is logged. What is kept, in memory, is when a key last
// went down, which is all keyPressedWithin asks, and of letters, digits and Space only for those a
// plugin asked about. Plugins hear only of the combos they named.
#include "platform/linux/input.h"
#include <windows.h>
#include "MinHook.h"
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "platform/linux/input_keys.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <utility>

short cinder_key_state(int vk);   // platform/linux/keys.cpp
int cinder_number_row_key(uint32_t cp, bool* shift);

namespace {
struct Handled { uint64_t propagate, prevented; };   // rax and rdx, as they are
using Input = Handled (*)(void* closure, uint8_t* event);
using Drop = void (*)(uint8_t* event);

Input g_orig = nullptr;
Drop g_drop = nullptr;
KeyLayout g_key;                          // tag 0: key events not known on this build
uint32_t g_press = 0;                     // the tag of a mouse press, a release is the next one; 0: not known
size_t g_pos = 0, g_button = 0;
constexpr uint8_t kLeft = 2, kRight = 3;   // gpui's MouseButton, checked by cinder-scan

InputKeys g_keys;
std::atomic<bool> g_hooked{false}, g_unknown{false};
std::atomic<void (*)(int vk, int mods, bool repeat)> g_listener{nullptr};
std::atomic<bool (*)(float, float)> g_inside{nullptr};
bool g_as_left = false;   // UI thread: the right button went down as the left one
TakenKey g_taken;         // UI thread

bool key_down(int vk) { return (cinder_key_state(vk) & 0x8000) != 0; }

// Whether a plugin takes this key press.
bool taken(const uint8_t* ev) {
    int vk = 0, mods = 0;
    bool held = false;
    // 1: a plugin wants it, 0: not, -1: an event of another layout.
    const int got = [&] {
        SEH_TRY {
            KeyEvent k;
            if (!read_key_event(ev, g_key, &k)) return -1;
            held = k.held;
            return (int)g_keys.press(k, GetTickCount64(), key_down, cinder_number_row_key, &vk, &mods);
        } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
    }();
    if (got < 0) {
        if (!g_unknown.exchange(true)) {
            vp_log("keys: a key event is not laid out as expected on this build, plugin keybinds off");
            cinder_health("hook", "gpui_input", false, "a key event is not laid out as expected: plugin keybinds off");
        }
        return false;
    }
    const auto listener = g_listener.load(std::memory_order_acquire);
    if (!got || !listener) return false;
    listener(vk, mods, g_taken.press(vk, held, GetTickCount64()));
    return true;
}

// Whether a mouse button's press or release is to reach Phoenix as the left button's.
bool as_left(const uint8_t* ev, uint32_t tag) {
    if (ev[g_button] != kRight) return false;
    if (tag != g_press) return std::exchange(g_as_left, false);
    const auto inside = g_inside.load(std::memory_order_acquire);
    float at[2];
    memcpy(at, ev + g_pos, sizeof at);
    return g_as_left = inside && inside(at[0], at[1]);
}

Handled on_input(void* closure, uint8_t* ev) {
    uint32_t tag;
    memcpy(&tag, ev, sizeof tag);
    if (tag == g_key.tag) {
        if (!g_unknown.load(std::memory_order_relaxed) && taken(ev)) {
            g_drop(ev);
            return {0, 0};
        }
    } else if (tag == g_key.tag + 1) {
        g_taken.release(GetTickCount64(), key_down);
    } else if (tag - g_press <= 1 && as_left(ev, tag)) {
        // Presses and releases own nothing: Phoenix gets a changed copy.
        alignas(8) uint8_t copy[kInputEventSize];
        memcpy(copy, ev, sizeof copy);
        copy[g_button] = kLeft;
        return g_orig(closure, copy);
    }
    return g_orig(closure, ev);
}

// A tag or an offset inside the event from the symbol map, 0 if this build has none.
uint32_t field(int64_t v) { return v > 0 && v < (int64_t)kInputEventSize ? (uint32_t)v : 0; }
}  // namespace

void linux_input_install() {
    uint8_t* at = cinder_symbol_opt("gpui_input");
    g_drop = (Drop)cinder_symbol_opt("gpui_input_drop");
    KeyLayout k{field(cinder_field_opt("input_key_down", 0)), field(cinder_field_opt("input_key", 0)),
                field(cinder_field_opt("input_key_mods", 0)), field(cinder_field_opt("input_key_held", 0))};
    const uint32_t press = field(cinder_field_opt("input_mouse_down", 0));
    g_pos = field(cinder_field_opt("input_mouse_pos", 0));
    g_button = field(cinder_field_opt("input_mouse_button", 0));
    // Two strings, then the modifiers, then the held byte, all inside the event.
    const bool keys = g_drop && k.tag && k.key && k.mods >= k.key + 0x30 && k.held >= k.mods + 5;
    const bool mouse = press && g_pos && g_pos + 8 <= kInputEventSize && g_button;
    // A tag no event has where a part is unknown: on_input then leaves those events alone.
    g_key = keys ? k : KeyLayout{~0u, 0, 0, 0};
    g_press = mouse ? press : ~0u - 1;
    if (!at || (!keys && !mouse)) {
        vp_log("input: Phoenix's input handler not found on this build, plugin keybinds and rewritten clicks off");
        return;
    }
    MH_STATUS st = MH_CreateHook(at, (void*)&on_input, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(at, "gpui_input");
    g_hooked = st == MH_OK;
    if (st != MH_OK) { vp_log("input: hook gpui_input: %s, plugin keybinds and rewritten clicks off", MH_StatusToString(st)); return; }
    cinder_hooks_when_out(at, [] { g_hooked = false; });   // queued at start, and not in after all
    vp_log("input: hook gpui_input: MH_OK, plugin keybinds %s, rewritten clicks %s", keys ? "on" : "off (key events unknown on this build)",
           mouse ? "on" : "off (mouse events unknown on this build)");
}

bool linux_keybinds_on() { return g_hooked && !g_unknown && g_key.tag != ~0u; }

bool linux_right_click_as_left(bool (*inside)(float x, float y)) {
    if (!g_hooked || g_press >= kInputEventSize) return false;
    g_inside.store(inside, std::memory_order_release);
    return true;
}

// core/js.cpp's natives, as core/links.cpp has them on Windows.
void cinder_key_want(int vk, int mods, bool on) { g_keys.want(vk, mods, on); }
void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat)) { g_listener.store(fn, std::memory_order_release); }
bool cinder_key_pressed_within(int vk, unsigned ms) { return g_keys.within(vk, ms, GetTickCount64()) || key_down(vk); }
