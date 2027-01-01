// Whether the desktop says to show less movement, from its portal's settings (org.freedesktop.portal.Settings).
#include "platform/linux/dbus.h"
#include "platform/linux/os.h"
#include <optional>
#include <string>

// What a setting says: a boolean or a number, as the variant in the answer has it. None: it isn't set, or is something else.
static std::optional<uint32_t> setting(dbus::Bus& bus, const char* space, const char* key) {
    dbus::Writer w;
    w.str(space);
    w.str(key);
    dbus::Message m;
    // (Read wraps its answer in one variant more than ReadOne, which older portals don't have)
    if (!bus.call("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Settings", "Read", "ss", w, m, 1000) ||
        m.signature != "v")
        return {};
    dbus::Reader r(m.body);
    std::string type = r.sig();
    for (int depth = 0; type == "v" && depth < 3; depth++) type = r.sig();
    if (type != "b" && type != "u") return {};
    r.align(4);
    const uint32_t value = r.u32();
    return r.ok ? std::optional(value) : std::nullopt;
}

bool os_reduced_motion() {
    dbus::Bus bus;
    if (!bus.open(1000)) return false;
    if (const auto less = setting(bus, "org.freedesktop.appearance", "reduced-motion")) return *less == 1;
    const auto moves = setting(bus, "org.gnome.desktop.interface", "enable-animations");
    return moves && !*moves;
}
