// Linux test: cinder_notify (platform/linux/notify.cpp over dbus.cpp) with a real dbus-daemon and a stand-in
// notification service (test/fake_dbus.h). Checks: what the service is given, plain text where it takes
// markup, a click runs on_click once and a closed notification's doesn't, more than a handful can wait at
// a time, a service that is started again, a service or bus that isn't there gives a toast and one line in the
// log, and both are found again.
// Also the reader of D-Bus messages with damaged ones.
// Run: runtime/test/linux_notify_test.sh (Linux only).
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <functional>
#include <mutex>
#include <optional>
#include <random>
#include <thread>
#include <vector>

#include "core/notify.h"
#include "fake_dbus.h"

static std::mutex g_mu;
static std::vector<std::string> g_logged, g_toasts;
void vp_log(const char* fmt, ...) {
    char b[1024];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof b, fmt, a);
    va_end(a);
    std::lock_guard<std::mutex> lk(g_mu);
    g_logged.push_back(b);
}
bool toast_available() { return true; }
void toast_show(const std::string& t, int) { std::lock_guard<std::mutex> lk(g_mu); g_toasts.push_back(t); }

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
    fflush(stdout);
}
static bool wait_for(const std::function<bool()>& done, int ms = 30000) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    while (!done()) {
        if (std::chrono::steady_clock::now() > end) return false;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return true;
}
static void a_moment() { std::this_thread::sleep_for(std::chrono::milliseconds(200)); }

static const char kIface[] = "org.freedesktop.Notifications", kPath[] = "/org/freedesktop/Notifications";

struct Shown { std::string app, icon, title, body; std::vector<std::string> actions; uint32_t replaces = 9, hints = 9; int32_t timeout = 0; bool ok = false; };
struct Desktop : Service {
    uint32_t next_id = 1;
    using Service::Service;
    explicit Desktop(const std::string& dir) : Service(dir, kIface) {}
    void capabilities(std::vector<std::string> caps) {
        if (!wait_call("GetCapabilities")) { check("the service is asked what it can do", false); return; }
        dbus::Writer w;
        size_t a = w.array(4);
        for (auto& c : caps) w.str(c);
        w.end(a);
        reply("as", w);
    }
    Shown notified(bool click_first = false) {
        Shown s;
        if (!wait_call("Notify")) return s;
        dbus::Reader r(last.body);
        s.app = r.str();
        s.replaces = r.u32();
        s.icon = r.str();
        s.title = r.str();
        s.body = r.str();
        for (size_t end = r.array(4); r.more(end);) s.actions.push_back(r.str());
        size_t end = r.array(8);
        s.hints = r.more(end);
        s.timeout = (int32_t)r.u32();
        s.ok = r.ok && last.signature == "susssasa{sv}i";
        if (click_first) invoked(next_id);
        dbus::Writer w;
        w.u32(next_id++);
        reply("u", w);
        return s;
    }
    void invoked(uint32_t id, const char* key = "default") {
        dbus::Writer w;
        w.u32(id);
        w.str(key);
        signal(kPath, kIface, "ActionInvoked", "us", w);
    }
    void closed(uint32_t id) {
        dbus::Writer w;
        w.u32(id);
        w.u32(2);
        signal(kPath, kIface, "NotificationClosed", "uu", w);
    }
};

static void damaged_messages() {
    dbus::Writer args;   // u a{sv} with values of many kinds
    args.u32(7);
    size_t a = args.array(8);
    args.align(8); args.str("one"); args.sig("a(sa(us))");
    size_t f = args.array(8);
    args.align(8); args.str("x");
    size_t g = args.array(8);
    args.align(8); args.u32(1); args.str("*");
    args.end(g);
    args.end(f);
    args.align(8); args.str("two"); args.sig("aas"); args.end(args.array(4));
    args.align(8); args.str("three"); args.sig("v"); args.sig("(yb)"); args.align(8); args.byte(1); args.boolean(true);
    args.align(8); args.str("uris"); args.sig("as");
    size_t u = args.array(4);
    args.str("file:///a");
    args.end(u);
    args.end(a);
    auto uris = [](const std::string& body) {
        dbus::Reader r(body);
        r.u32();
        for (size_t end = r.array(8); r.more(end);) {
            r.align(8);
            std::string key = r.str(), type = r.sig();
            if (key != "uris") { r.skip(type); continue; }
            size_t e = r.array(4);
            return r.more(e) ? r.str() : std::string();
        }
        return std::string();
    };
    check("values of kinds that aren't asked for are passed over", uris(args.out) == "file:///a");
    std::mt19937 rnd(1);
    for (int i = 0; i < 20000; i++) {   // (the sanitizers would tell)
        std::string s = args.out;
        for (int k = 0; k < 3; k++) s[rnd() % s.size()] = (char)rnd();
        s.resize(rnd() % (s.size() + 1));
        uris(s);
        s = std::string("l\2\0\1", 4) + s;
        dbus::Message m;
        dbus::parse(s, m);
        dbus::Reader(s).skip(std::string(200, '(') + "aaaa{sv");
    }
    std::string http = "HTTP/1.1 400 Bad Request\r\n\r\n", huge("l\2\0\1\0\0\0\x7f\1\0\0\0\0\0\0\0", 16);
    dbus::Message m;
    check("damaged messages are survived; something else and a giant are refused", dbus::parse(http, m) == -1 && dbus::parse(huge, m) == -1);
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    std::string dir = argv[1];
    damaged_messages();
    setenv("CINDER_DESKTOP_ID", "org.example.App", 1);
    setenv("CINDER_DESKTOP_ICON", "org.example.Icon", 1);   // (the menu entry's: there may be none with the id's name)
    Daemon bus(dir);

    // ---- nobody shows notifications here
    cinder_notify_too("Title", "The toast that says this is there");
    cinder_notify("Title", "Body", nullptr);
    cinder_notify("Title 2", "", nullptr);
    check("no service: shown as toasts", wait_for([] { std::lock_guard<std::mutex> lk(g_mu); return g_toasts.size() == 2; }) &&
                                             g_toasts[0] == "Title: Body" && g_toasts[1] == "Title 2");
    check("... but not one that a toast has said", std::find(g_toasts.begin(), g_toasts.end(), "Title: The toast that says this is there") == g_toasts.end());
    check("... and said once in the log", g_logged.size() == 1 && g_logged[0].find("ServiceUnknown") != std::string::npos);

    // ---- a service that takes markup and clicks
    std::atomic<int> clicks{0};
    uint32_t shown_before = 0;
    auto click = [&] { clicks++; };
    {
        Desktop d(dir);
        cinder_notify("A <b> title", "1 < 2 & <a href='x'>3</a>", nullptr);
        d.capabilities({"body", "actions", "body-markup"});
        Shown s = d.notified();
        check("a service that started later is found; app, title and the app's icon", s.ok && s.app == "Cinder" && s.title == "A <b> title" && s.icon == "org.example.Icon");
        check("markup in the body is shown as text", s.body == "1 &lt; 2 &amp; &lt;a href='x'&gt;3&lt;/a&gt;");
        check("no on_click: nothing to click, replaces none, the desktop's own time", s.actions.empty() && s.replaces == 0 && s.hints == 0 && s.timeout == -1);

        cinder_notify("T", "B", click);
        s = d.notified();
        check("with an on_click: the default action", s.actions == std::vector<std::string>{"default", "Open"});
        d.invoked(2, "other");
        d.invoked(77);
        a_moment();
        check("another action, or another program's notification: no click", clicks == 0);
        d.invoked(2);
        check("clicked: on_click runs", wait_for([&] { return clicks == 1; }));
        d.invoked(2);
        a_moment();
        check("... once", clicks == 1);
        cinder_notify("T", "B", click);
        d.notified();
        d.closed(3);
        d.invoked(3);
        a_moment();
        check("closed: its click is forgotten", clicks == 1);
        cinder_notify("T", "B", click);
        d.notified(true);
        check("a click that comes before the service's own answer counts", wait_for([&] { return clicks == 2; }));

        uint32_t first = d.next_id;
        std::vector<std::atomic<int>> each(80);
        std::vector<bool> shown;
        for (int i = 0; i < 80; i++) {   // (one after the other: more than 64 not yet shown are dropped)
            cinder_notify("N", std::to_string(i), [&each, i] { each[i]++; });
            s = d.notified();
            shown.push_back(s.body == std::to_string(i) && s.actions.size() == 2);
        }
        check("80 at a time: each is shown and can be clicked", std::find(shown.begin(), shown.end(), false) == shown.end());
        d.invoked(first + 79);
        d.invoked(first + 16);
        d.invoked(first);
        check("the newest 64 are waited on", wait_for([&] { return each[79] == 1 && each[16] == 1; }) && each[0] == 0);
        shown_before = d.next_id;
        cinder_notify("Before", "", click);
        d.notified();
    }

    // ---- the service is started again (its ids begin anew) while the bus stays
    {
        Desktop d(dir);
        const int before = clicks;
        d.invoked(shown_before);
        a_moment();
        check("another start of the service gives an old id to another program's: no click", clicks == before);
        cinder_notify("After", "", click);
        Shown s = d.notified();
        d.invoked(1);
        check("... and shows and answers the next one", s.title == "After" && wait_for([&] { return clicks == before + 1; }));
        d.invoked(shown_before);
        a_moment();
        check("... after which the old ones are forgotten", clicks == before + 1);
    }

    // ---- the bus goes away and comes back; a plainer service
    bus.stop();
    { std::lock_guard<std::mutex> lk(g_mu); g_toasts.clear(); }
    cinder_notify("Gone", "", click);
    check("no bus: a toast", wait_for([] { std::lock_guard<std::mutex> lk(g_mu); return g_toasts == std::vector<std::string>{"Gone"}; }));
    bus.start();
    {
        Desktop d(dir);
        cinder_notify("Back", "1 < 2", click);
        d.capabilities({"body"});
        Shown s = d.notified();
        check("the bus is back: shown; no markup there, so the text goes as it is, and no action", s.ok && s.title == "Back" && s.body == "1 < 2" && s.actions.empty());
        cinder_notify("Refused", "", nullptr);
        d.wait_call("Notify");
        d.refuse("org.example.No");
        check("the service refuses one: a toast", wait_for([] { std::lock_guard<std::mutex> lk(g_mu); return g_toasts.back() == "Refused"; }));
    }
    check("the log has its one line", g_logged.size() == 1);

    printf("\n%d/%d passed\n", n - bad, n);
    fflush(stdout);
    bus.stop();
    _exit(bad ? 1 : 0);   // (the notification thread lives as long as the process)
}
