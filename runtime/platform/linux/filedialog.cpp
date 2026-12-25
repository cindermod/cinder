// The file dialogs of os.h (os_pick_file, os_pick_file_ex): the desktop portal's
// (org.freedesktop.portal.FileChooser on the session bus: GNOME, KDE and most others have it), else zenity's
// or kdialog's. https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.FileChooser.html
#include "platform/linux/os.h"
#include "platform/linux/portal.h"
#include "core/log.h"
#include <cstdlib>
#include <vector>

namespace {

struct Picked {
    enum { chosen, cancelled, failed } how = failed;
    std::string path, why, kind;   // kind: why, without a service's own words (for the log)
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
    PortalAnswer a = portal_ask("org.freedesktop.portal.FileChooser", save ? "SaveFile" : "OpenFile", title, [&](dbus::Writer& w) {
        if (save && !name.empty()) { portal_option(w, "current_name", "s"); w.str(name); }
        if (filter.empty()) return;
        portal_option(w, "filters", "a(sa(us))");
        size_t f = w.array(8);
        filter_entry(w, "Cinder settings", filter);
        filter_entry(w, "All files", "*");
        w.end(f);
    });
    if (a.how == PortalAnswer::closed) return {Picked::cancelled, "", "", ""};
    if (a.how == PortalAnswer::failed) return {Picked::failed, "", a.why, a.kind};
    dbus::Reader r(a.response.body);
    r.u32();
    for (size_t end = r.array(8); r.more(end);) {
        r.align(8);
        std::string key = r.str(), type = r.sig();
        if (key != "uris" || type != "as") { r.skip(type); continue; }
        std::string path;
        size_t uris = r.array(4);
        if (r.more(uris)) path = file_of_uri(r.str());
        if (!path.empty()) return {Picked::chosen, path, "", ""};
        break;
    }
    const char* why = "the chosen place isn't a file on this computer";
    return {Picked::failed, "", why, why};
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
