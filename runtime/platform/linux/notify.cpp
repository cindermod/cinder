// core/notify.h on Linux: the desktop's own notification service, org.freedesktop.Notifications on the
// session bus, which every desktop has (https://specifications.freedesktop.org/notification-spec).
// One thread and one connection show all of them. A click comes back as a signal, so a notification that is
// waited on costs an entry in a map, and only those the caller gave an on_click have one.
// Without a service the text is shown as one of Phoenix's toasts, where those are available.
#include "core/notify.h"
#include "core/log.h"
#include "core/toast.h"
#include "core/thread_name.h"
#include "platform/linux/dbus.h"
#include <cstdlib>
#include <deque>
#include <map>
#include <mutex>
#include <poll.h>
#include <sys/eventfd.h>
#include <thread>
#include <unistd.h>

namespace {

constexpr const char* kService = "org.freedesktop.Notifications";
constexpr const char* kPath = "/org/freedesktop/Notifications";
constexpr size_t kMaxWaiting = 64;    // notifications whose click still counts; the oldest gives way
constexpr size_t kMaxQueued = 64;     // not shown yet
constexpr int kAnswerMs = 10 * 1000;  // the service may have to be started first

struct Note { std::string title, body; std::function<void()> on_click; bool toast = true; };   // toast: in its place, without a service
std::mutex g_mu;
std::deque<Note> g_queue;
int g_wake = -1;          // eventfd: something was queued
bool g_started = false;

// The body may hold markup where the service says so; what is shown here is plain text.
std::string escape(const std::string& s) {
    std::string out;
    for (char c : s) {
        if (c == '&') out += "&amp;";
        else if (c == '<') out += "&lt;";
        else if (c == '>') out += "&gt;";
        else out += c;
    }
    return out;
}

class Service {
public:
    int fd() const { return bus.fd(); }

    void show(Note& n) {
        // (A second try: the connection may have ended since the last notification.)
        uint32_t id = 0;
        bool ok = false;
        for (int i = 0; i < 2 && !ok; i++) {
            bool fresh = bus.fd() < 0;
            if (fresh && !connect()) break;
            ok = notify(n, id);
            if (fresh || bus.fd() >= 0) break;
        }
        if (!ok) {
            static bool said = false;   // (this thread only)
            if (!said) vp_log("notify: no notification service: %s", bus.error_kind().c_str());
            said = true;
            if (n.toast && toast_available()) toast_show(n.title.empty() || n.body.empty() ? n.title + n.body : n.title + ": " + n.body, 0);
            return;
        }
        if (!n.on_click) return;
        clicks[id] = std::move(n.on_click);
        order.push_back(id);
        while (order.size() > kMaxWaiting) { clicks.erase(order.front()); order.pop_front(); }
    }

    // What the service told since the last time.
    void read() {
        dbus::Message m;
        int got;
        while ((got = bus.next(m, 0)) == 1) {
            // (Another program's service that took over the name starts its ids anew.)
            if (m.path != kPath || m.interface != kService || m.sender != owner) continue;
            dbus::Reader r(m.body);
            uint32_t id = r.u32();
            auto it = clicks.find(id);
            if (!r.ok || it == clicks.end()) continue;
            if (m.member == "ActionInvoked" && r.str() == "default") {
                auto fn = std::move(it->second);
                forget(id);
                fn();
            } else if (m.member == "NotificationClosed") forget(id);
        }
        if (got < 0) { clicks.clear(); order.clear(); }   // (their ids mean nothing on another connection)
    }

private:
    dbus::Bus bus;
    bool markup = false, actions = false;
    std::string owner;   // the service's own name on the bus (":1.42")
    std::map<uint32_t, std::function<void()>> clicks;   // by the service's id
    std::deque<uint32_t> order;

    void forget(uint32_t id) {
        clicks.erase(id);
        std::erase(order, id);
    }

    bool connect() {
        clicks.clear();
        order.clear();
        if (!bus.open()) return false;
        bus.match(std::string("type='signal',interface='") + kService + "',path='" + kPath + "'");
        dbus::Message m;
        if (!bus.call(kService, kPath, kService, "GetCapabilities", "", dbus::Writer(), m, kAnswerMs)) {
            std::string why = bus.error();
            bool gone = why.find("ServiceUnknown") != std::string::npos || why.find("NameHasNoOwner") != std::string::npos;
            if (gone) { bus.close(); return false; }   // (asked again for the next one: it may be started later)
        }
        markup = actions = false;
        dbus::Reader r(m.body);
        for (size_t end = m.body.empty() ? 0 : r.array(4); end && r.more(end);) {
            std::string cap = r.str();
            if (cap == "body-markup") markup = true;
            if (cap == "actions") actions = true;
        }
        return true;
    }

    bool notify(const Note& n, uint32_t& id) {
        static const std::string icon = [] {
            for (const char* name : {"CINDER_DESKTOP_ICON", "CINDER_DESKTOP_ID"})   // (the icon of Cinder's menu entry; as in links_install, os.cpp)
                if (const char* e = getenv(name); e && *e) return std::string(e);
            return std::string("com.discord.libdiscord");
        }();
        dbus::Writer w;
        w.str("Cinder");
        w.u32(0);   // replaces none
        w.str(icon);
        w.str(n.title);
        w.str(markup ? escape(n.body) : n.body);
        size_t a = w.array(4);
        if (n.on_click && actions) { w.str("default"); w.str("Open"); }   // what a click on the notification itself does
        w.end(a);
        w.end(w.array(8));   // no hints
        w.i32(-1);           // the desktop decides how long it stays
        dbus::Message m;
        if (!bus.call(kService, kPath, kService, "Notify", "susssasa{sv}i", w, m, kAnswerMs)) return false;
        if (m.sender != owner) {   // the service was started again: it doesn't know the ids of before
            clicks.clear();
            order.clear();
            owner = m.sender;
        }
        dbus::Reader r(m.body);
        id = r.u32();
        return true;
    }
};

void notify_thread() {
    cinder_thread_name("cinder-notify");
    Service service;
    for (;;) {
        pollfd p[2] = {{g_wake, POLLIN, 0}, {service.fd(), POLLIN, 0}};   // (poll passes over an fd of -1)
        if (poll(p, 2, -1) < 0) continue;
        if (p[0].revents) { uint64_t n; if (::read(g_wake, &n, sizeof n) < 0) {} }
        for (;;) {
            Note n;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (g_queue.empty()) break;
                n = std::move(g_queue.front());
                g_queue.pop_front();
            }
            service.show(n);
        }
        if (service.fd() >= 0) service.read();   // (also what came while a call waited)
    }
}

void queue(Note note) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_started) {
        g_wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
        if (g_wake < 0) { vp_log("notify: no eventfd"); return; }
        try { std::thread(notify_thread).detach(); } catch (...) { close(g_wake); vp_log("notify: no thread"); return; }
        g_started = true;
    }
    if (g_queue.size() >= kMaxQueued) { vp_log("notify: too many at once, one was dropped"); return; }
    g_queue.push_back(std::move(note));
    uint64_t one = 1;
    if (write(g_wake, &one, sizeof one) < 0) {}
}

}  // namespace

void cinder_notify(const std::string& title, const std::string& body, std::function<void()> on_click) { queue({title, body, std::move(on_click)}); }
void cinder_notify_too(const std::string& title, const std::string& body) { queue({title, body, nullptr, false}); }
