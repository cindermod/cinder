// Opening links, folders and files with the program the user chose for them (os.h, core/js.h's
// cinder_open_url_direct and core/platform.h's open_url): xdg-open, or without it (or when it knows no program)
// the desktop itself over D-Bus: its file manager for folders and files, its portal for links. Each one's
// answer is waited for, so a click that opened nothing is told and doesn't just do nothing.
//
// On Wayland a browser that is open already only comes to the front with an activation token, and those the
// compositor gives to the window that was clicked: Discord's. So a web link goes the way Phoenix's own do
// there (symbol open_url: it gets a token and asks the portal, then the desktop's programs).
//
// A discord:// link (a plugin opens a channel or message, core/js.cpp n_navigate) is for this Discord. Beside a regular
// Discord those links belong to that one, and xdg-open brought it to the front instead. So Cinder's launcher gets them
// ($CINDER_LAUNCHER): it starts a second Phoenix, which hands the link to the running one and ends.
#include <windows.h>
#include "platform/linux/dbus.h"
#include "platform/linux/os.h"
#include "platform/linux/portal.h"
#include "platform/linux/ui_call.h"
#include "core/js.h"
#include "core/log.h"
#include "core/notify.h"
#include "core/platform.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "core/wpath.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <sys/stat.h>
#include <unistd.h>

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
    if (target[0] != '/') {   // (the portal may ask with which program; closing that is the user's own answer)
        return portal_ask("org.freedesktop.portal.OpenURI", "OpenURI", target).how != PortalAnswer::failed;
    }
    dbus::Bus bus;
    if (!bus.open()) return false;
    dbus::Writer w;
    dbus::Message m;
    struct stat st{};   // a folder is opened, a file shown in its folder
    bool folder = stat(target.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
    size_t a = w.array(4);
    w.str(file_uri(target));
    w.end(a);
    w.str("");   // no startup id
    return bus.call("org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1",
                    folder ? "ShowFolders" : "ShowItems", "ass", w, m, 10 * 1000);
}

// App::open_url(&App, &str). It answers nothing: 1 called, -1 a fault.
using OpenUrl = void (*)(void* app, const char* text, size_t length);
int call_guarded(OpenUrl open, void* app, const char* text, size_t length) {
    SEH_TRY { open(app, text, length); return 1; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}

// Whether Phoenix opens the link. It says nowhere that it couldn't, so it is asked only where xdg-open is
// there for it to fall back on.
bool open_by_phoenix(const std::string& target) {
    static std::atomic<bool> faulted{false};
    if (faulted || !os_wayland() || (target.rfind("https://", 0) != 0 && target.rfind("http://", 0) != 0) || !os_have("xdg-open")) return false;
    static const OpenUrl open = (OpenUrl)cinder_symbol_opt("open_url");
    if (!open) return false;
    int answer = run_on_ui([url = utf8_repair(target)](void* app) { return call_guarded(open, app, url.data(), url.size()); });
    if (answer == -1) {
        faulted = true;
        vp_log("links: Phoenix's open_url faulted, not used again in this run");
    }
    return answer == 1;
}

const char* own_launcher(const std::string& target) {   // (null: another link, or Cinder wasn't started by its launcher)
    const char* l = target.rfind("discord://", 0) == 0 ? getenv("CINDER_LAUNCHER") : nullptr;
    return l && *l && access(l, X_OK) == 0 ? l : nullptr;
}
}  // namespace

bool os_open(const std::string& target, std::string& why) {
    if (const char* launcher = own_launcher(target)) {
        const char* a[] = {launcher, target.c_str(), nullptr};
        const int st = os_run_a_while(a, 5000);
        if (st == 0 || st == kStillRunning) return true;
        why = "Cinder's launcher failed (" + std::to_string(st) + ")";   // (not xdg-open then: it may open the other Discord)
        return false;
    }
    if (open_by_phoenix(target)) return true;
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
