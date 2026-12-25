// How high a plugin's window may be, which background it gets and its scrollbars (ui/tree_window.h). Run from runtime/:
// sh test/tree_window_test.sh  or  test\tree_window_test.cmd
#include <cstdio>
#include "ui/tree_window.h"

static int fails = 0;
static void check(const char* name, bool ok) {
    fails += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}

int main() {
    check("a low window: 96 px are left around it", window_max_height(600) == 504);
    check("a high window", window_max_height(1440) == 1344);
    check("never less than 240 px", window_max_height(300) == 240);
    check("Discord's height isn't known: no limit", window_max_height(0) == 0);

    const uint32_t own = 0x313338ff;
    check("a black theme", window_background(0x000000ff, own) == 0x000000ff);
    check("the dark theme", window_background(0x393a41ff, own) == 0x393a41ff);
    check("a light theme: its own", window_background(0xffffffff, own) == own);
    check("a light grey: its own", window_background(0xe3e5e8ff, own) == own);
    check("a see-through colour: its own", window_background(0x00000080, own) == own);

    for (const char* k : {"w", "fullWidth", "h", "minh", "maxh", "fit", "fixed", "m", "pos", "inset", "bg", "themeBg", "radius"})
        check(k, scroll_outer_style(k));
    for (const char* k : {"p", "gap", "scroll", "sid", "justify", "align", "center", "color", "size", "pointer", "layer", ""})
        check(k, !scroll_outer_style(k));

    check("everything fits: no thumb", scroll_thumb(0, 400, 0).length == 0 && scroll_thumb(0, 400, 0.5f).length == 0);
    check("a box too low for a thumb", scroll_thumb(0, 39, 500).length == 0 && scroll_thumb(0, 40, 500).length == 0);
    check("not laid out yet", scroll_thumb(0, 0, 0).length == 0);
    const ScrollThumb top = scroll_thumb(0, 408, 408), end = scroll_thumb(408, 408, 408);
    check("half of it is seen: half as long as the track", top.length == 200 && end.length == 200);
    check("at the top and at the end", top.top == 4 && end.top == 204);
    check("half way", scroll_thumb(204, 408, 408).top == 104);
    check("a very long box: still 32 px", scroll_thumb(0, 408, 100000).length == 32);
    check("further than the end: at the end", scroll_thumb(900, 408, 408).top == 204);
    // The ids of scrolling boxes fit in place (less than 0x18 bytes), or gpui doesn't scroll the box at all.
    check("a short one stays as it is", scroll_id("cinder-modal-", "credit:3") == "cinder-modal-credit:3");
    const std::string logs = scroll_id("cinder-modal-", "cinder-logs"), notifs = scroll_id("cinder-modal-", "notification-log");
    check("Cinder Logs: 24 bytes as it was, fits now", logs.size() < 0x18 && logs.rfind("cinder-modal-", 0) == 0);
    check("the Notification Log too", notifs.size() < 0x18 && notifs.rfind("cinder-modal-", 0) == 0);
    check("and they aren't the same", logs != notifs);
    check("the same key, the same id", scroll_id("cinder-modal-", "cinder-logs") == logs);
    check("a very long prefix is cut", scroll_id("a-prefix-that-is-much-too-long-", "k").size() < 0x18);

    // Cinder Logs at its end (end_step): each line is one build, with the offset and the most the last layout left.
    {
        ScrollToEnd t;
        check("not asked: nothing", end_step(t, 0, 500) < 0);
        end_arm(t);
        check("opened, not laid out yet: waits", end_step(t, 0, 0) < 0 && t.on);
        check("... still not", end_step(t, 0, 0) < 0 && t.on);
        check("laid out: to the end", end_step(t, 0, 500) == 500);
        check("more lines laid out late: further", end_step(t, 500, 800) == 800);
        check("there, and laid out the same: done", end_step(t, 800, 800) < 0 && !t.on);
        check("a wheel afterwards stays, however many builds", end_step(t, 650, 800) < 0 && end_step(t, 650, 800) < 0);
    }
    {
        ScrollToEnd t;
        end_arm(t);
        end_step(t, 0, 0);
        check("a wheel between the layout and the next build: it wins", end_step(t, 120, 500) < 0 && !t.on);
    }
    {
        ScrollToEnd t;
        end_arm(t);
        check("put there", end_step(t, 0, 500) == 500);
        check("a wheel before it was seen there: it wins", end_step(t, 380, 500) < 0 && !t.on);
        check("... also a build later", end_step(t, 380, 500) < 0);
        end_arm(t);
        check("Refresh: to the end again, from where it was", end_step(t, 380, 520) == 520);
        check("and done there", end_step(t, 520, 520) < 0 && !t.on);
    }
    {
        ScrollToEnd t;
        end_arm(t);
        check("a shorter list after opening", end_step(t, 0, 900) == 900);
        check("gpui made the offset shorter: still at its end, put there again", end_step(t, 300, 300) == 300);
        check("then done", end_step(t, 300, 300) < 0 && !t.on);
    }
    {
        ScrollToEnd t;
        end_arm(t);
        bool waits = true;
        for (int i = 0; i < 50; i++) waits = waits && end_step(t, 0, 0) < 0;
        check("everything fits: never moved, however many builds", waits);
    }
    printf("%d failed\n", fails);
    return fails != 0;
}
