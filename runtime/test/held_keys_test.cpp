// platform/linux/held_keys.h: the keys held after wl_keyboard's events, and the key a Win32 virtual
// key asks for. Built and run by test/held_keys_test.sh.
#include <cstdio>
#include <cstring>
#include <vector>
#include "platform/linux/held_keys.h"
#include "platform/linux/seat_focus.h"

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
    CHECK(evdev_of_vk(0x41).a == 0);   // no table for letters
    CHECK(evdev_of_vk('1').a == 2 && evdev_of_vk('9').a == 10 && evdev_of_vk('0').a == 11);
    CHECK(evdev_of_vk(0x70).a == 59 && evdev_of_vk(0x79).a == 68 && evdev_of_vk(0x7A).a == 87 && evdev_of_vk(0x7B).a == 88);
    CHECK(evdev_of_vk(0x7C).a == 183 && evdev_of_vk(0x87).a == 194 && evdev_of_vk(0x88).a == 0);
    CHECK(evdev_of_vk(0x26).a == 103 && evdev_of_vk(0x28).a == 108 && evdev_of_vk(0x25).a == 105 && evdev_of_vk(0x27).a == 106);
    CHECK(evdev_of_vk(0x0D).a == 28 && evdev_of_vk(0x0D).b == 96 && evdev_of_vk(0x1B).a == 1 && evdev_of_vk(0x20).a == 57);

    // Which surface a seat's keyboard or pointer is on (seat_focus.h).
    SeatFocus f;
    int kb1 = 0, kb2 = 0, s1 = 0, s2 = 0;
    CHECK(f.on() == -1);
    f.enter(&kb1, &s1);
    CHECK(f.on() == -1);   // not listened to
    CHECK(f.listen(&kb1) && f.listen(&kb1) && f.listen(&kb2) && f.on() == 0);
    f.enter(&kb1, &s1);
    f.enter(&kb2, &s2);
    f.leave(&kb1);
    CHECK(f.on() == 1);   // the second seat's is still on one
    f.gone(&s1);
    f.gone(nullptr);
    CHECK(f.on() == 1);
    f.gone(&s2);
    CHECK(f.on() == 0);
    f.enter(&kb2, nullptr);   // on a surface that is gone already
    CHECK(f.on() == 0);
    f.enter(&kb2, &s1);
    f.gone(&kb2);
    CHECK(f.on() == 0);
    f.gone(&kb1);
    CHECK(f.on() == -1);

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
