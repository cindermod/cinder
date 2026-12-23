// The links Phoenix opens on Linux by starting the desktop's opener (platform/linux/relaunch.cpp's
// posix_spawnp): the plugins are asked first (onOpenLink), as core/links.cpp does on Windows. GPUI asks the
// desktop portal over D-Bus before it starts anything, and a link opened there is not seen here: this
// works where there is no portal, or it refuses. Apart from the runtime, so test/relaunch_test.sh runs it.
#pragma once
#include <strings.h>
#include <atomic>
#include <cstring>
#include <string>
#include "core/link_schemes.h"

// The plugins' answer for a link (core/js.cpp cinder_js_open_link): "" for the link itself, "CANCEL", or
// another link. Null until the runtime is up.
inline std::atomic<std::string (*)(const std::string& url)> g_link_asker{nullptr};
inline thread_local bool t_link_own = false;   // Cinder's own opens skip the plugins

// The index of the link when argv is one of the openers GPUI tries with a web link as its only
// argument, or -1.
inline int opener_link(char* const argv[]) {
    if (!argv || !argv[0] || !argv[1]) return -1;
    const char* slash = strrchr(argv[0], '/');
    const char* name = slash ? slash + 1 : argv[0];
    int at = 1;
    if (strcmp(name, "gio") == 0) {
        if (strcmp(argv[1], "open") != 0) return -1;
        at = 2;
    } else if (strcmp(name, "xdg-open") != 0 && strcmp(name, "gnome-open") != 0 && strcmp(name, "kde-open") != 0 && strcmp(name, "wslview") != 0) {
        return -1;
    }
    if (!argv[at] || argv[at + 1]) return -1;
    return strncasecmp(argv[at], "https://", 8) == 0 || strncasecmp(argv[at], "http://", 7) == 0 ? at : -1;
}

enum class LinkAnswer { same, cancel, other, refused };
// What the plugins say of the link in argv; `other`: the link to open instead is in `link`.
inline LinkAnswer ask_opener_link(char* const argv[], int at, std::string& link) {
    auto ask = g_link_asker.load();
    if (!ask || t_link_own) return LinkAnswer::same;
    t_link_own = true;   // (a plugin that opens a link while it is asked)
    link = ask(argv[at]);
    t_link_own = false;
    if (link.empty()) return LinkAnswer::same;
    if (link == "CANCEL") return LinkAnswer::cancel;
    return cinder_allowed_link(link) ? LinkAnswer::other : LinkAnswer::refused;
}
