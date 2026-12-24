// Opening links, folders and files with the program the user chose for them (os.h, core/js.h's
// cinder_open_url_direct and core/platform.h's open_url): xdg-open, or without it (or when it knows no program)
// the desktop itself over D-Bus: its file manager for folders and files, its portal for links. Each one's
// answer is waited for, so a click that opened nothing is told and doesn't just do nothing.
#include <windows.h>
#include "platform/linux/dbus.h"
#include "platform/linux/os.h"
#include "core/js.h"
#include "core/log.h"
#include "core/notify.h"
#include "core/platform.h"
#include "core/wpath.h"
#include <cstring>
#include <sys/stat.h>

namespace {
std::string file_uri(const std::string& path) {
    std::string out = "file://";
    for (unsigned char c : path) {
        char b[4];
        if (isalnum(c) || strchr("/-._~", c)) out += (char)c;
        else { snprintf(b, sizeof b, "%%%02X", c); out += b; }
    }
    return out;
}

bool open_by_bus(const std::string& target) {
    dbus::Bus bus;
    if (!bus.open()) return false;
    dbus::Writer w;
    dbus::Message m;
    if (target[0] == '/') {   // a folder is opened, a file shown in its folder
        struct stat st{};
        bool folder = stat(target.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
        size_t a = w.array(4);
        w.str(file_uri(target));
        w.end(a);
        w.str("");   // no startup id
        return bus.call("org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1",
                        folder ? "ShowFolders" : "ShowItems", "ass", w, m, 10 * 1000);
    }
    w.str("");   // no parent window
    w.str(target);
    w.end(w.array(8));   // no options
    return bus.call("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.OpenURI",
                    "OpenURI", "ssa{sv}", w, m, 10 * 1000);
}
}  // namespace

bool os_open(const std::string& target, std::string& why) {
    const char* a[] = {"xdg-open", target.c_str(), nullptr};
    // Where xdg-open knows no desktop it is the program itself that runs and is waited for: one that still
    // runs has opened.
    int st = os_have(a[0]) ? os_run_a_while(a, 5000) : -1;
    if (st == 0 || st == kStillRunning) return true;
    if (!target.empty() && open_by_bus(target)) return true;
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
