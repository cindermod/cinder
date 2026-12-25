// See portal.h. https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Request.html
#include "platform/linux/portal.h"
#include <chrono>
#include <unistd.h>

namespace {
constexpr const char* kPortal = "org.freedesktop.portal.Desktop";
constexpr const char* kPath = "/org/freedesktop/portal/desktop";
constexpr std::chrono::seconds kQuick{1};   // no user closes a dialog sooner
}  // namespace

void portal_option(dbus::Writer& w, const char* key, const char* type) {
    w.align(8);
    w.str(key);
    w.sig(type);
}

PortalAnswer portal_ask(const char* interface, const char* method, const std::string& text,
                        const std::function<void(dbus::Writer&)>& add_options) {
    PortalAnswer a;
    dbus::Bus bus;
    auto bus_failed = [&] { a.fail(bus.error()); a.kind = bus.error_kind(); return a; };
    if (!bus.open()) return bus_failed();
    // The answer is a signal of a request object, listened for before the call. The portal ends a request
    // whose caller has left the bus, so the connection stays until it comes.
    if (!bus.match("type='signal',interface='org.freedesktop.portal.Request',member='Response'") ||
        !bus.match(std::string("type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='") + kPortal + "'"))
        return bus_failed();
    dbus::Writer w;
    w.str("");   // no parent window
    w.str(text);
    size_t options = w.array(8);
    portal_option(w, "handle_token", "s");
    w.str("cinder" + std::to_string(getpid()));
    if (add_options) add_options(w);
    w.end(options);
    dbus::Message m;
    if (!bus.call(kPortal, kPath, interface, method, "ssa{sv}", w, m, 25 * 1000)) return bus_failed();
    const auto asked = std::chrono::steady_clock::now();
    const std::string portal = m.sender, request = dbus::Reader(m.body).str();
    if (m.signature != "o" || request.empty() || request[0] != '/') {   // no answer could ever be told to be its
        a.fail("the desktop portal gave no request to wait for");
        return a;
    }
    for (;;) {
        if (bus.next(m, -1) != 1) return bus_failed();
        if (m.sender == "org.freedesktop.DBus" && m.member == "NameOwnerChanged") {
            dbus::Reader r(m.body);
            r.str();
            if (r.str() != portal) continue;   // (it was just started for this call)
            a.fail("the desktop portal stopped");
            return a;
        }
        if (m.path != request || m.sender != portal || m.member != "Response") continue;
        const uint32_t code = dbus::Reader(m.body).u32();
        if (code == 0) {
            a.how = PortalAnswer::done;
            a.response = std::move(m);
        } else if (code == 1 || std::chrono::steady_clock::now() - asked >= kQuick) {
            // 1 is Cancel. 2, "ended in some other way", is what the GTK portal says for Escape and the window's
            // close button, and what every portal says at once when it has no dialog to show.
            a.how = PortalAnswer::closed;
        } else a.fail("the desktop portal showed no dialog");
        return a;
    }
}
