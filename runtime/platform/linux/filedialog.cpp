// The file dialogs of os.h (os_pick_file, os_pick_file_ex): the desktop portal's
// (org.freedesktop.portal.FileChooser on the session bus: GNOME, KDE and most others have it), else zenity's
// or kdialog's. https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.FileChooser.html
#include "platform/linux/os.h"
#include "platform/linux/dbus.h"
#include "core/log.h"
#include <cstdlib>
#include <vector>
#include <unistd.h>

namespace {

constexpr const char* kPortal = "org.freedesktop.portal.Desktop";
constexpr const char* kPortalPath = "/org/freedesktop/portal/desktop";

struct Picked {
    enum { chosen, cancelled, failed } how = failed;
    std::string path, why, kind;   // kind: why, without a service's own words (for the log)
    void fail(const dbus::Bus& bus) { why = bus.error(); kind = bus.error_kind(); }
    void fail(const char* text) { why = kind = text; }
};

std::string file_of_uri(const std::string& uri) {   // "" when it isn't a file here
    if (uri.rfind("file:///", 0) != 0) return "";
    std::string out;
    for (size_t i = 7; i < uri.size(); i++) {
        if (uri[i] == '%' && i + 2 < uri.size() && isxdigit((unsigned char)uri[i + 1]) && isxdigit((unsigned char)uri[i + 2])) {
            out += (char)strtol(uri.substr(i + 1, 2).c_str(), nullptr, 16);
            i += 2;
        } else out += uri[i];
    }
    return out.find('\0') == std::string::npos ? out : "";
}

// An entry of an a{sv}: its key and its value's type; the value follows.
void entry(dbus::Writer& w, const char* key, const char* type) {
    w.align(8);
    w.str(key);
    w.sig(type);
}
void filter_entry(dbus::Writer& w, const std::string& name, const std::string& globs) {   // (sa(us))
    w.align(8);
    w.str(name);
    size_t a = w.array(8);
    for (size_t i = 0; i < globs.size();) {
        size_t e = std::min(globs.find(' ', i), globs.size());
        if (e > i) { w.align(8); w.u32(0); w.str(globs.substr(i, e - i)); }
        i = e + 1;
    }
    w.end(a);
}

Picked from_portal(bool save, const std::string& title, const std::string& name, const std::string& filter) {
    Picked p;
    dbus::Bus bus;
    if (!bus.open()) { p.fail(bus); return p; }
    // The answer is a signal of a request object. Its path is known beforehand, and asked for before the
    // call: a dialog can't answer before anybody listens.
    std::string token = "cinder" + std::to_string(getpid());
    std::string me = bus.name().substr(bus.name().empty() ? 0 : 1);
    for (char& c : me) if (c == '.') c = '_';
    std::string request = std::string(kPortalPath) + "/request/" + me + "/" + token;
    if (!bus.match("type='signal',interface='org.freedesktop.portal.Request',member='Response'") ||
        !bus.match(std::string("type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='") + kPortal + "'")) {
        p.fail(bus);
        return p;
    }
    dbus::Writer w;
    w.str("");   // no parent window
    w.str(title);
    size_t options = w.array(8);
    entry(w, "handle_token", "s");
    w.str(token);
    if (save && !name.empty()) { entry(w, "current_name", "s"); w.str(name); }
    if (!filter.empty()) {
        entry(w, "filters", "a(sa(us))");
        size_t a = w.array(8);
        filter_entry(w, "Cinder settings", filter);
        filter_entry(w, "All files", "*");
        w.end(a);
    }
    w.end(options);
    dbus::Message m;
    if (!bus.call(kPortal, kPortalPath, "org.freedesktop.portal.FileChooser", save ? "SaveFile" : "OpenFile", "ssa{sv}", w, m, 25 * 1000)) {
        p.fail(bus);
        return p;
    }
    std::string portal = m.sender;
    request = dbus::Reader(m.body).str();   // (portals before 0.9 choose their own)
    for (;;) {   // as long as the user needs
        if (bus.next(m, -1) != 1) { p.fail(bus); return p; }
        if (m.sender == "org.freedesktop.DBus" && m.member == "NameOwnerChanged") {
            dbus::Reader r(m.body);
            r.str();
            if (r.str() != portal) continue;   // (it was just started for this call)
            p.fail("the desktop portal stopped");
            return p;
        }
        if (m.path != request || m.sender != portal || m.member != "Response") continue;
        dbus::Reader r(m.body);
        uint32_t code = r.u32();
        if (code == 1) { p.how = Picked::cancelled; return p; }
        if (code != 0) { p.fail("the desktop portal showed no dialog"); return p; }
        for (size_t end = r.array(8); r.more(end);) {
            r.align(8);
            std::string key = r.str(), type = r.sig();
            if (key != "uris" || type != "as") { r.skip(type); continue; }
            size_t uris = r.array(4);
            if (r.more(uris)) p.path = file_of_uri(r.str());
            break;
        }
        if (p.path.empty()) p.fail("the chosen place isn't a file on this computer");
        else p.how = Picked::chosen;
        return p;
    }
}

Picked from_program(bool save, const std::string& title, const std::string& name, const std::string& filter) {
    Picked p;
    int st = -1;
    std::string out;
    if (os_have("zenity")) {
        std::vector<std::string> args = {"zenity", "--file-selection", "--title=" + title};
        if (save) { args.push_back("--save"); args.push_back("--confirm-overwrite"); }
        if (!name.empty()) args.push_back("--filename=" + name);
        if (!filter.empty()) { args.push_back("--file-filter=" + filter); args.push_back("--file-filter=*"); }
        std::vector<const char*> a;
        for (auto& x : args) a.push_back(x.c_str());
        a.push_back(nullptr);
        out = os_run(a.data(), &st);
        p.why = "zenity failed";
    } else if (os_have("kdialog")) {
        std::string start = name.empty() ? "." : name;
        const char* a[] = {"kdialog", "--title", title.c_str(), save ? "--getsavefilename" : "--getopenfilename",
                           start.c_str(), filter.empty() ? nullptr : filter.c_str(), nullptr};
        out = os_run(a, &st);
        p.why = "kdialog failed";
    } else {
        p.why = "there is no file dialog, install xdg-desktop-portal, zenity or kdialog";
        return p;
    }
    while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
    if (st == 0 && !out.empty()) { p.how = Picked::chosen; p.path = out; }
    else if (st == 0 || st == 1) p.how = Picked::cancelled;   // (both exit with 1 for Cancel, with something else when they fail)
    return p;
}

}  // namespace

std::string os_pick_file_ex(bool save, const std::string& title, const std::string& name, const std::string& filter,
                            std::string& error) {
    Picked p = from_portal(save, title, name, filter);
    if (p.how == Picked::failed) {
        vp_log("file dialog: %s", p.kind.c_str());
        p = from_program(save, title, name, filter);
    }
    if (p.how == Picked::failed) error = p.why;
    return p.how == Picked::chosen ? p.path : "";
}

std::string os_pick_file(const std::string& title, std::string& error) {
    return os_pick_file_ex(false, title, "", "", error);
}
