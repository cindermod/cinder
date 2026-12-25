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
    printf("%d failed\n", fails);
    return fails != 0;
}
