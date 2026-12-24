// Opening links, folders and files with the program the user chose for them (os.h, core/js.h's
// cinder_open_url_direct and core/platform.h's open_url): xdg-open, which every desktop has. What it says is
// waited for, so a click that opened nothing is told and doesn't just do nothing.
#include <windows.h>
#include "platform/linux/os.h"
#include "core/js.h"
#include "core/log.h"
#include "core/notify.h"
#include "core/platform.h"
#include "core/wpath.h"

bool os_open(const std::string& target, std::string& why) {
    const char* a[] = {"xdg-open", target.c_str(), nullptr};
    // Where xdg-open knows no desktop it is the program itself that runs and is waited for: one that still
    // runs has opened.
    int st = os_have(a[0]) ? os_run_a_while(a, 5000) : -1;
    if (st == 0 || st == kStillRunning) return true;
    why = !os_have(a[0]) ? "xdg-open (package xdg-utils) is missing"
          : st == 3      ? "no program for it was found"
                         : "xdg-open failed (" + std::to_string(st) + ")";
    return false;
}

bool os_open_path(const std::wstring& path, std::string& why) { return os_open(wpath(path), why); }

// Any thread but Phoenix's UI thread and the JS one: it can take a moment.
void cinder_open_url_direct(const std::string& url) {
    std::string why;
    if (os_open(url, why)) return;
    vp_log("links: a link could not be opened: %s", why.c_str());
    tell_user("Couldn't open the link: " + why);
}

namespace plat {
bool open_url(const std::string& url) {   // true: handed over; a failure is told by cinder_open_url_direct
    start_thread(256 << 10, [url] { cinder_open_url_direct(url); });
    return true;
}
}  // namespace plat
