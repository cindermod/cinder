// Linux test: opening links and folders (platform/linux/open.cpp) with a fake xdg-open on PATH that writes down
// what it was given and exits as told. Checks: the four Open buttons' paths, built the Windows way with
// "\\", arrive as real paths; a program that goes on running has opened; everything else that isn't
// exit status 0 is told to the user, in words, and without the address in the log. Without xdg-open the
// file manager and the portal of a session bus of their own (test/fake_dbus.h) are asked. On Wayland a web
// link goes to a pretend Phoenix's open_url on its UI thread, everything else and every failure of that to
// xdg-open as before.
// Run: runtime/test/linux_open_test.sh (Linux only).
#include <windows.h>
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <functional>
#include <mutex>
#include <sstream>
#include <sys/stat.h>
#include <string>
#include <thread>
#include <unistd.h>
#include <utility>
#include <cstring>
#include <vector>

#include "core/js.h"
#include "core/platform.h"
#include "core/symbols.h"
#include "core/toast.h"
#include "platform/linux/os.h"
#include "fake_dbus.h"

static std::string g_log;
void vp_log(const char* fmt, ...) {
    char b[1024];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof b, fmt, a);
    va_end(a);
    g_log += std::string(b) + "\n";
}
static std::mutex g_mu;
static std::string g_told;
bool toast_available() { return true; }
bool modal_any_open() { return false; }
void toast_show(const std::string& t, int kind) { std::lock_guard<std::mutex> lk(g_mu); g_told = t + (kind == 2 ? "" : " (not a failure)"); }
void cinder_notify(const std::string&, const std::string&, std::function<void()>) __attribute__((weak));   // (toasts are there)
void cinder_notify(const std::string&, const std::string&, std::function<void()>) {}
void cinder_notify_too(const std::string&, const std::string&) __attribute__((weak));
void cinder_notify_too(const std::string&, const std::string&) {}
static std::string told() { std::lock_guard<std::mutex> lk(g_mu); return std::exchange(g_told, ""); }
namespace plat {
void start_thread(size_t, std::function<void()> fn) { std::thread(std::move(fn)).detach(); }
}


// ---- the pretend Phoenix: App::open_url, and a UI thread that draws a frame every 20 ms while the window is seen
static char g_app[8];
static std::atomic<int> g_mode{0};   // 0: the build hasn't the function, 1: it opens the link, 2: it faults
static std::string g_opened;
static bool g_app_ok = true;
static void phoenix_open(void* app, const char* text, size_t length) {
    if (g_mode == 2) *(volatile int*)16 = 1;
    std::lock_guard<std::mutex> lk(g_mu);
    g_app_ok = g_app_ok && app == g_app;
    g_opened.assign(text, length);
}
static std::string opened() { std::lock_guard<std::mutex> lk(g_mu); return std::exchange(g_opened, ""); }
uint8_t* cinder_symbol_opt(const char* name) { return g_mode && !strcmp(name, "open_url") ? (uint8_t*)&phoenix_open : nullptr; }
static std::vector<std::function<void(const void*, void*, void*)>> g_ui;
static std::atomic<bool> g_drawn{true};
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_ui.push_back(std::move(fn));
    return true;
}
static void ui_thread() {
    for (;;) {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        if (!g_drawn) continue;
        std::vector<std::function<void(const void*, void*, void*)>> q;
        { std::lock_guard<std::mutex> lk(g_mu); q.swap(g_ui); }
        for (auto& f : q) f(nullptr, g_app, nullptr);
    }
}

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
    fflush(stdout);
}
static std::string g_dir;
static std::string given() {   // the arguments of the last run
    std::ifstream in(g_dir + "/args");
    std::stringstream ss;
    ss << in.rdbuf();
    unlink((g_dir + "/args").c_str());
    return ss.str();
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    g_dir = argv[1];
    setenv("DBUS_SESSION_BUS_ADDRESS", ("unix:path=" + g_dir + "/none").c_str(), 1);
    std::string why;
    if (argc > 2 && !strcmp(argv[2], "wayland")) {
        cinder_fault_handler_install();   // (the runtime's constructor does)
        std::thread(ui_thread).detach();
        const std::string url = "https://example.com/a?b=c", args = "1 " + url + "\n";
        g_mode = 1;
        setenv("WAYLAND_DISPLAY", "", 1);
        check("X11 (an empty WAYLAND_DISPLAY): xdg-open", os_open(url, why) && given() == args && opened().empty());
        setenv("WAYLAND_DISPLAY", "wayland-0", 1);
        check("Wayland: Phoenix opens a web link, and xdg-open doesn't too", os_open(url, why) && opened() == url && given().empty());
        check("... with its own App", g_app_ok);
        check("... an http one too", os_open("http://example.com", why) && opened() == "http://example.com");
        check("a folder still goes to xdg-open", os_open("/tmp", why) && given() == "1 /tmp\n" && opened().empty());
        check("... and another kind of link", os_open("example:1", why) && given() == "1 example:1\n" && opened().empty());
        std::string path = getenv("PATH");
        setenv("PATH", "/nowhere", 1);
        check("without xdg-open Phoenix, which can't say so, isn't asked: told", !os_open(url, why) && opened().empty() && why == "xdg-open (package xdg-utils) is missing");
        setenv("PATH", path.c_str(), 1);
        g_drawn = false;
        check("a window that isn't drawn: xdg-open", os_open(url, why) && given() == args);
        g_drawn = true;
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        check("... and not opened a second time later", opened().empty());
        g_mode = 2;
        check("a fault in Phoenix's function: xdg-open", os_open(url, why) && given() == args);
        g_mode = 1;
        check("... which isn't used again", os_open(url, why) && given() == args && opened().empty());
        printf("\n%d/%d passed\n", n - bad, n);
        return bad ? 1 : 0;
    }
    if (argc > 2 && !strcmp(argv[2], "old")) {   // a build without the function
        setenv("WAYLAND_DISPLAY", "wayland-0", 1);
        check("no open_url on this build: xdg-open", os_open("https://example.com", why) && given() == "1 https://example.com\n");
        printf("\n%d/%d passed\n", n - bad, n);
        return bad ? 1 : 0;
    }
    unsetenv("WAYLAND_DISPLAY");
    {   // a link to a channel: this Discord's, never a regular one's beside it
        const std::string url = "discord://-/channels/1/2", launcher = g_dir + "/a launcher";
        unsetenv("CINDER_LAUNCHER");
        check("a discord:// link without Cinder's launcher: xdg-open", os_open(url, why) && given() == "1 " + url + "\n");
        setenv("CINDER_LAUNCHER", (g_dir + "/gone").c_str(), 1);
        check("... and with one that isn't there any more", os_open(url, why) && given() == "1 " + url + "\n");
        setenv("CINDER_LAUNCHER", launcher.c_str(), 1);
        check("with it: the launcher gets the link, xdg-open doesn't", os_open(url, why) && given() == "launcher 1 " + url + "\n");
        check("... and only discord:// links", os_open("https://example.com", why) && given() == "1 https://example.com\n");
        setenv("FAKE_EXIT", "4", 1);
        check("a launcher that fails is told, and no other Discord opens", !os_open(url, why) && given() == "launcher 1 " + url + "\n" && why == "Cinder's launcher failed (4)");
        unsetenv("FAKE_EXIT");
        unsetenv("CINDER_LAUNCHER");
    }
    // As ui/native_page.cpp and ui/themes.cpp build them.
    const std::wstring base = L"/media/a disk/.local/share/cinder";
    struct { std::wstring path; const char* want; } buttons[] = {
        {base, "/media/a disk/.local/share/cinder"},
        {base + L"\\userplugins", "/media/a disk/.local/share/cinder/userplugins"},
        {base + L"\\themes", "/media/a disk/.local/share/cinder/themes"},
        {base + L"/vpcore.log", "/media/a disk/.local/share/cinder/vpcore.log"},
    };
    for (auto& b : buttons) {
        bool ok = os_open_path(b.path, why);
        check(b.want, ok && given() == std::string("1 ") + b.want + "\n");
    }

    cinder_open_url_direct("https://example.com/a?b=c");
    check("a link, opened: nothing is told", given() == "1 https://example.com/a?b=c\n" && told().empty());
    check("... from a thread of its own", plat::open_url("https://example.com/2"));
    std::string g;
    for (int i = 0; i < 100 && (g = given()).empty(); i++) std::this_thread::sleep_for(std::chrono::milliseconds(20));
    check("... it opens", g == "1 https://example.com/2\n");

    setenv("FAKE_EXIT", "3", 1);
    cinder_open_url_direct("https://example.com/private");
    check("no program for it: told", told() == "Couldn't open the link: no program for it was found");
    setenv("FAKE_EXIT", "4", 1);
    check("another failure: told", !os_open("x", why) && why == "xdg-open failed (4)");
    check("the address isn't in the log", g_log.find("could not be opened") != std::string::npos && g_log.find("example") == std::string::npos);
    unsetenv("FAKE_EXIT");

    setenv("FAKE_SLEEP", "8", 1);
    auto t = std::chrono::steady_clock::now();
    bool ok = os_open("x", why);
    auto took = std::chrono::steady_clock::now() - t;
    check("an xdg-open that is the program itself goes on running: opened", ok && took > std::chrono::seconds(4) && took < std::chrono::seconds(8));
    unsetenv("FAKE_SLEEP");

    std::string path = getenv("PATH");
    setenv("PATH", "/nowhere", 1);
    check("no xdg-open: told which package", !os_open("x", why) && why == "xdg-open (package xdg-utils) is missing");
    if (argc > 2) {   // (there is a dbus-daemon)
        setenv("PATH", path.c_str(), 1);
        Daemon bus(g_dir);
        setenv("PATH", "/nowhere", 1);
        auto asked = [&](const char* name, const char* method, const std::wstring& what, const char* sig, bool accept = true, int code = 0, int after_ms = 0) {
            Service s(g_dir, name);
            std::string got;
            bool ok = false;
            std::thread t([&] { ok = os_open_path(what, why); });
            if (s.wait_call(method) && s.last.signature == sig) {
                dbus::Reader r(s.last.body);
                if (sig[0] == 'a') r.array(4); else r.str();
                got = r.str();
                dbus::Writer w;
                if (sig[0] != 'a') w.str("/request");
                if (accept && sig[0] != 'a') {
                    dbus::Writer watch;
                    watch.str("type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" + s.last.sender + "'");
                    s.send(1, "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "org.freedesktop.DBus", "s", watch);
                    dbus::Message m;
                    s.get(m, 5000);   // (its answer)
                }
                if (accept) s.reply(sig[0] == 'a' ? "" : "o", w); else s.refuse("org.example.No");
                if (accept && sig[0] != 'a') {   // the portal ends a request whose caller has gone
                    pollfd gone{s.fd, POLLIN, 0};
                    if (poll(&gone, 1, after_ms) > 0) got += " (left)";
                    dbus::Writer r;
                    r.u32(code);
                    r.end(r.array(8));
                    s.signal("/request", "org.freedesktop.portal.Request", "Response", "ua{sv}", r);
                }
            }
            t.join();
            return std::string(ok ? "opened " : "not opened ") + got;
        };
        std::string folder = g_dir + "/a b\xc3\xa9";
        mkdir(folder.c_str(), 0700);
        check("no xdg-open: the file manager opens a folder",
              asked("org.freedesktop.FileManager1", "ShowFolders", cinder_wide(folder), "ass") == "opened file://" + g_dir + "/a%20b%C3%A9");
        check("... and shows a file", asked("org.freedesktop.FileManager1", "ShowItems", L"/a/none.log", "ass") == "opened file:///a/none.log");
        const char portal[] = "org.freedesktop.portal.Desktop";
        const wchar_t link[] = L"https://example.com/?a=b";
        check("... the portal opens a link, and is waited for while the user picks a program",
              asked(portal, "OpenURI", link, "ssa{sv}", true, 0, 300) == "opened https://example.com/?a=b");
        check("... the user closes that window: nothing is told", asked(portal, "OpenURI", link, "ssa{sv}", true, 1) == "opened https://example.com/?a=b");
        check("... the portal found nothing to open it with: told", asked(portal, "OpenURI", link, "ssa{sv}", true, 2) == "not opened https://example.com/?a=b");
        check("... which may not work either", asked(portal, "OpenURI", L"x:y", "ssa{sv}", false) == "not opened x:y" &&
                                                   why == "xdg-open (package xdg-utils) is missing");
    }

    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
