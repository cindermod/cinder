// platform/linux/held_keys.h: the keys held after wl_keyboard's events, the key a Win32 virtual key
// asks for, and which key events are a plugin's (with core/key_wants.h). Built and run by test/held_keys_test.sh.
#include <cstdio>
#include <cstring>
#include <vector>
#include "core/key_wants.h"
#include "platform/linux/held_keys.h"

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

enum { KEYMAP, ENTER, LEAVE, KEY, MODIFIERS, REPEAT_INFO };
constexpr uint32_t BACKSPACE = 14, LEFT_SHIFT = 42, RIGHT_SHIFT = 54, A = 30, LAST = 767;

static void key(HeldKeys& h, uint32_t code, uint32_t state) {
    WlArgument a[4];
    memset(a, 0xEE, sizeof a);   // serial and time are not looked at
    a[2].u = code;
    a[3].u = state;
    h.event(KEY, a);
}
static void enter(HeldKeys& h, std::vector<uint32_t> held, bool null_array = false) {
    WlArray keys{held.size() * 4, held.size() * 4, held.empty() ? nullptr : held.data()};
    WlArgument a[3];
    memset(a, 0xEE, sizeof a);
    a[2].a = null_array ? nullptr : &keys;
    h.event(ENTER, a);
}

int main() {
    HeldKeys h;
    CHECK(!h.held(BACKSPACE));

    // Pressed, repeated (wl_keyboard 10) and released.
    key(h, BACKSPACE, 1);
    CHECK(h.held(BACKSPACE) && !h.held(A));
    key(h, BACKSPACE, 2);
    CHECK(h.held(BACKSPACE));
    key(h, A, 1);
    key(h, BACKSPACE, 0);
    CHECK(!h.held(BACKSPACE) && h.held(A));

    // The focus leaves with a key down: its release is never seen, so it counts as up.
    key(h, BACKSPACE, 1);
    WlArgument none[2] = {};
    h.event(LEAVE, none);
    CHECK(!h.held(BACKSPACE) && !h.held(A));

    // It comes back with keys already down, and only those.
    key(h, A, 1);
    enter(h, {BACKSPACE, LEFT_SHIFT});
    CHECK(h.held(BACKSPACE) && h.held(LEFT_SHIFT) && !h.held(A));
    enter(h, {});
    CHECK(!h.held(BACKSPACE) && !h.held(LEFT_SHIFT));
    enter(h, {}, true);
    CHECK(!h.held(BACKSPACE));

    // Other events change nothing (their arguments are of other kinds).
    key(h, BACKSPACE, 1);
    WlArgument junk[5];
    memset(junk, 0xEE, sizeof junk);
    h.event(KEYMAP, junk);
    h.event(MODIFIERS, junk);
    h.event(REPEAT_INFO, junk);
    CHECK(h.held(BACKSPACE));

    // The keyboard goes away with a key down (no leave, no release). Other objects change nothing.
    int one = 0, two = 0, other = 0;
    CHECK(h.listen(&one) && h.listen(&one) && h.listen(&two));
    h.gone(&other);
    h.gone(nullptr);
    CHECK(h.held(BACKSPACE));
    h.gone(&one);
    CHECK(!h.held(BACKSPACE));
    key(h, A, 1);
    h.gone(&one);   // its address belongs to another object now
    CHECK(h.held(A));
    h.gone(&two);
    CHECK(!h.held(A));
    // Four at a time, and a place is free again when one is gone.
    int more[5] = {};
    for (int i = 0; i < 4; i++) CHECK(h.listen(&more[i]));
    CHECK(!h.listen(&more[4]) && h.listen(&more[2]));
    h.gone(&more[1]);
    CHECK(h.listen(&more[4]));

    // The last key there is, and codes past it.
    key(h, LAST, 1);
    CHECK(h.held(LAST));
    key(h, LAST + 1, 1);
    key(h, 0xFFFFFFFF, 1);
    CHECK(!h.held(LAST + 1) && !h.held(0xFFFFFFFF));

    // Win32's names for them.
    CHECK(evdev_of_vk(0x08).a == BACKSPACE && evdev_of_vk(0x08).b == 0);
    CHECK(evdev_of_vk(0x10).a == LEFT_SHIFT && evdev_of_vk(0x10).b == RIGHT_SHIFT);
    CHECK(evdev_of_vk(0x5B).a == 125 && evdev_of_vk(0x5C).a == 126);
    CHECK(evdev_of_vk('A').a == A && evdev_of_vk(0x26).a == 103 && evdev_of_vk(0x70).a == 59 && evdev_of_vk(0x7B).a == 88);
    CHECK(evdev_of_vk(0x01).a == 0 && evdev_of_vk(0xFF).a == 0);
    // Every key a plugin can name (js/cinder.js keyVk) has a place, and that place is its own.
    for (int vk : {8, 9, 13, 27, 32, 33, 34, 35, 36, 37, 38, 39, 40, 45, 46}) CHECK(evdev_of_vk(vk).a && vk_of_place(evdev_of_vk(vk).a) == vk);
    for (int vk = '0'; vk <= '9'; vk++) CHECK(vk_of_place(evdev_of_vk(vk).a) == vk);
    for (int vk = 'A'; vk <= 'Z'; vk++) CHECK(vk_of_place(evdev_of_vk(vk).a) == vk);
    for (int vk = 0x70; vk <= 0x87; vk++) CHECK(vk_of_place(evdev_of_vk(vk).a) == vk);
    CHECK(vk_of_place(LEFT_SHIFT) == 0 && vk_of_place(0) == 0 && vk_of_place(500) == 0);   // a modifier is no keybind

    // The user's layout: letters where it has them, digits by their key, no letter on a sign's key.
    CHECK(vk_named('Y', 'z') == 'Z' && vk_named('Q', 'a') == 'A');              // German, French
    CHECK(vk_named('1', '&') == '1' && vk_named('2', 0xE9) == '2');             // French number row
    CHECK(vk_named('M', ',') == 0 && vk_named(0, 'm') == 'M');                  // French M is right of L
    CHECK(vk_named('Q', 0x6CA) == 'Q' && vk_named(0, 0xF6) == 0);               // Russian; German o with dots
    CHECK(vk_named(0, 0xFF1B) == 0x1B && vk_named(0x1B, 0xFFE5) == 0);          // Caps Lock and Escape swapped
    KeyTable t;
    t.fill(2, [](uint32_t code, uint32_t group) -> uint32_t { return code == 21 ? (group ? 'z' : 'y') : 0; });
    CHECK(t.of(21, 0) == 'Y' && t.of(21, 1) == 'Z' && t.of(21, 2) == 'Y' && t.of(A, 1) == 'A' && t.of(5000, 0) == 0);

    // The modifiers and the focus.
    HeldKeys m;
    CHECK(!m.focused() && m.mods() == 0);
    enter(m, {});
    CHECK(m.focused());
    auto modifiers = [&m](uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group) {
        WlArgument a[5] = {};
        a[1].u = depressed; a[2].u = latched; a[3].u = locked; a[4].u = group;
        m.event(MODIFIERS, a);
    };
    modifiers(4, 1, 2 | 16, 1);   // Ctrl held, Shift latched, Caps and Num Lock on
    CHECK(m.mods() == 3 && m.group() == 1);
    modifiers(8 | 64, 0, 0, 0);
    CHECK(m.mods() == 12 && m.group() == 0);
    m.event(LEAVE, none);
    CHECK(!m.focused() && m.mods() == 0);

    // Whose key events are.
    KeyGrab g;
    CHECK(g.key(A, 1, false) == KeyGrab::kPass && g.key(A, 0, false) == KeyGrab::kPass);
    CHECK(g.key(A, 1, true) == KeyGrab::kFire && g.took(A));
    CHECK(g.key(A, 2, true) == KeyGrab::kFireAgain && g.key(A, 1, true) == KeyGrab::kFireAgain);
    CHECK(g.key(A, 2, false) == KeyGrab::kDrop);                                     // no press for Phoenix to repeat
    CHECK(g.key(A, 0, false) == KeyGrab::kDrop && !g.took(A) && g.key(A, 0, false) == KeyGrab::kPass);
    CHECK(g.key(A, 1, true) == KeyGrab::kFire && g.key(A, 1, false) == KeyGrab::kPass && g.key(A, 0, false) == KeyGrab::kPass);
    CHECK(g.key(5000, 1, true) == KeyGrab::kPass);
    // Held first, then the modifier: the repeats are the plugin's, the release is Phoenix's, which saw it go down.
    CHECK(g.key(A, 1, false) == KeyGrab::kPass && g.key(A, 2, true) == KeyGrab::kFireAgain && g.key(A, 1, true) == KeyGrab::kFireAgain);
    CHECK(g.key(A, 0, true) == KeyGrab::kPass && g.key(A, 1, true) == KeyGrab::kFire && g.key(A, 0, false) == KeyGrab::kDrop);
    g.key(A, 1, true);
    g.clear();
    CHECK(!g.took(A));

    // What plugins want (core/key_wants.h).
    KeyWants w;
    CHECK(!w.any() && w.match(0x26, 1) == -1);
    w.want(0x26, 1, true);
    w.want(0x26, 1, true);
    CHECK(w.any() && w.match(0x26, 1) == 1 && w.match(0x26, 3) == -1 && w.match(0x26, 0) == -1 && w.match(0x28, 1) == -1);
    CHECK(w.match(0x26, 9) == 1);    // the meta key doesn't count while nobody wants it
    w.want('K', 8, true);
    CHECK(w.match(0x26, 9) == -1 && w.match('K', 8) == 8);
    w.want('K', 8, false);
    w.want('K', 8, false);           // once too often
    CHECK(w.match(0x26, 9) == 1);
    w.want(0x26, 1, false);
    CHECK(w.match(0x26, 1) == 1);    // the other plugin still wants it
    w.want(0x26, 1, false);
    CHECK(!w.any() && w.match(0x26, 1) == -1);
    w.want(-1, 0, true);
    w.want(256, 0, true);
    w.want(8, 16, true);
    CHECK(!w.any() && w.match(300, 0) == -1);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
