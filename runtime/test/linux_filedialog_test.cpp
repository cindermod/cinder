// Linux test: os_pick_file and os_pick_file_ex (platform/linux/filedialog.cpp) with a stand-in desktop portal on a
// session bus of their own (test/fake_dbus.h) and stand-in zenity and kdialog. Checks: what the portal is
// asked and its answers (a file, cancelled, a dialog that failed, a portal that goes away or has no file
// dialog), then the programs, and that only Cancel is silent: every other end says why.
// Run: runtime/test/linux_filedialog_test.sh (Linux only).
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <functional>
#include <sstream>
#include <sys/stat.h>
#include <thread>
#include <vector>

#include "platform/linux/os.h"
#include "fake_dbus.h"

void vp_log(const char*, ...) {}

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
    fflush(stdout);
}

static std::string g_dir;
static void program(const char* name, const char* body) {
    std::string f = g_dir + "/bin/" + name;
    std::ofstream(f) << "#!/bin/sh\n" << body << "\n";
    chmod(f.c_str(), 0755);
}
static std::string slurp(const char* f) {
    std::ifstream in(g_dir + "/" + f);
    std::stringstream ss;
    ss << in.rdbuf();
    unlink((g_dir + "/" + f).c_str());
    return ss.str();
}

struct Picked { std::string path, error; };
struct Asked { std::string parent, title, token, name, filters; bool ok = false; };

struct Portal : Service {
    explicit Portal(const std::string& dir) : Service(dir, "org.freedesktop.portal.Desktop") {}
    std::string request;   // the request object of the last call
    Asked asked(const char* method) {
        Asked a;
        if (!wait_call(method)) return a;
        dbus::Reader r(last.body);
        a.parent = r.str();
        a.title = r.str();
        for (size_t end = r.array(8); r.more(end);) {
            r.align(8);
            std::string key = r.str(), type = r.sig();
            if (key == "handle_token" && type == "s") a.token = r.str();
            else if (key == "current_name" && type == "s") a.name = r.str();
            else if (key == "filters" && type == "a(sa(us))") {
                for (size_t e = r.array(8); r.more(e);) {
                    r.align(8);
                    a.filters += r.str() + ":";
                    for (size_t g = r.array(8); r.more(g);) {
                        r.align(8);
                        a.filters += r.u32() ? "?" : " ";
                        a.filters += r.str();
                    }
                    a.filters += "; ";
                }
            } else r.skip(type);
        }
        a.ok = r.ok && last.signature == "ssa{sv}" && last.interface == "org.freedesktop.portal.FileChooser" &&
               last.path == "/org/freedesktop/portal/desktop" && !a.token.empty();
        std::string me = last.sender.substr(1);
        for (char& c : me) if (c == '.') c = '_';
        request = "/org/freedesktop/portal/desktop/request/" + me + "/" + a.token;
        return a;
    }
    void accept() { dbus::Writer w; w.str(request); reply("o", w); }
    void respond(uint32_t code, std::vector<std::string> uris) { answer(*this, request, code, uris); }
    static void answer(Service& from, const std::string& request, uint32_t code, const std::vector<std::string>& uris) {
        dbus::Writer w;
        w.u32(code);
        size_t a = w.array(8);
        w.align(8); w.str("choices"); w.sig("a(ss)"); w.end(w.array(8));
        w.align(8); w.str("uris"); w.sig("as");
        size_t u = w.array(4);
        for (auto& s : uris) w.str(s);
        w.end(u);
        w.end(a);
        from.signal(request, "org.freedesktop.portal.Request", "Response", "ua{sv}", w);
    }
};

// Runs the dialog on a thread of its own while `desktop` plays the desktop.
static Picked pick(const std::function<void()>& desktop, bool save = false, const std::string& name = "", const std::string& filter = "") {
    Picked p;
    std::thread t([&] { p.path = os_pick_file_ex(save, "Pick one", name, filter, p.error); });
    desktop();
    t.join();
    return p;
}
static void nobody() {}
static const char kZenity[] = "echo \"$*\" > \"$DIALOG_DIR/args\"; echo /from/zenity";

static void without_a_bus() {
    setenv("DBUS_SESSION_BUS_ADDRESS", ("unix:path=" + g_dir + "/none").c_str(), 1);
    Picked p = pick(nobody);
    check("no bus and no program: says what to install",
          p.path.empty() && p.error == "there is no file dialog, install xdg-desktop-portal, zenity or kdialog");
    program("kdialog", "echo \"$*\" > \"$DIALOG_DIR/args\"; echo '/from/k dialog'");
    p = pick(nobody, true, "name.json", "*.json x.*");
    check("kdialog", p.path == "/from/k dialog" && p.error.empty() && slurp("args") == "--title Pick one --getsavefilename name.json *.json x.*\n");
    program("kdialog", "exit 1");
    p = pick(nobody);
    check("... cancelled: nothing is said", p.path.empty() && p.error.empty());
    program("kdialog", "exit 134");
    p = pick(nobody);
    check("... crashed: said", p.path.empty() && p.error == "kdialog failed");
    program("zenity", kZenity);
    p = pick(nobody, true, "name.json", "*.json x.*");
    check("zenity goes before it", p.path == "/from/zenity" &&
          slurp("args") == "--file-selection --title=Pick one --save --confirm-overwrite --filename=name.json --file-filter=*.json x.* --file-filter=*\n");
    program("zenity", "exit 1");
    p = pick(nobody);
    check("... cancelled: nothing is said", p.path.empty() && p.error.empty());
    program("zenity", "echo 'cannot open display' >&2; exit 255");
    p = pick(nobody);
    check("... no display: said", p.path.empty() && p.error == "zenity failed");
}

static void with_a_bus() {
    Daemon bus(g_dir);
    {
        Portal d(g_dir);
        Asked a;
        Picked p = pick([&] {
            a = d.asked("OpenFile");
            d.accept();
            std::this_thread::sleep_for(std::chrono::milliseconds(300));
            d.respond(0, {"file:///media/a%20disk/%C3%A9%25.json", "file:///second"});
        }, false, "", "*.json settings.json.damaged-*");
        check("the portal's Open dialog, with no program installed", a.ok && p.path == "/media/a disk/\xc3\xa9%.json" && p.error.empty());
        check("... title, filters, no parent window, no name", a.title == "Pick one" && a.parent.empty() && a.name.empty() &&
              a.filters == "Cinder settings: *.json settings.json.damaged-*; All files: *; ");
        p = pick([&] { a = d.asked("SaveFile"); d.accept(); d.respond(0, {"file:///x.json"}); }, true, "backup.json", "*.json");
        check("the Save dialog, with the suggested name", a.ok && a.name == "backup.json" && p.path == "/x.json");
        p = pick([&] { a = d.asked("OpenFile"); d.respond(0, {"file:///early"}); d.accept(); });
        check("an answer before the call's own reply isn't lost; no filters when none are asked", p.path == "/early" && a.filters.empty());
        p = pick([&] { d.asked("OpenFile"); d.accept(); d.respond(1, {}); });
        check("cancelled: nothing is said, and no second dialog", p.path.empty() && p.error.empty());
        p = pick([&] { d.asked("OpenFile"); d.accept(); d.respond(2, {}); });
        check("the portal has no dialog to show, and there is no program: said", p.path.empty() && !p.error.empty());
        p = pick([&] {
            d.asked("OpenFile");
            d.accept();
            Service other(g_dir, "org.example.Other");
            Portal::answer(other, d.request, 0, {"file:///wrong"});
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
            d.respond(0, {"file:///right"});
        });
        check("another program's answer isn't taken", p.path == "/right");
        program("zenity", kZenity);
        p = pick([&] { d.asked("OpenFile"); d.accept(); d.respond(0, {"sftp://server/x"}); });
        check("a place that is no file here: the next dialog", p.path == "/from/zenity");
        p = pick([&] {
            d.asked("SaveFile");
            d.accept();
            std::this_thread::sleep_for(std::chrono::milliseconds(1200));
            d.respond(2, {});
        }, true, "backup.json", "*.json");
        check("closed with Escape (the GTK portal says 2 then): nothing is said, and no second dialog", p.path.empty() && p.error.empty());
        p = pick([&] { d.wait_call("OpenFile"); d.refuse("org.freedesktop.DBus.Error.UnknownMethod"); });
        check("a portal without file dialogs: zenity", p.path == "/from/zenity" && p.error.empty());
        for (const char* sig : {"", "s", "o"}) {
            p = pick([&] { d.asked("OpenFile"); dbus::Writer w; if (*sig) w.str(*sig == 'o' ? "" : "started"); d.reply(sig, w); });
            check("a portal that names no request to wait for: zenity, at once", p.path == "/from/zenity" && p.error.empty());
        }
        p = pick([&] { d.asked("OpenFile"); d.accept(); close(d.fd); d.fd = -1; });
        check("the portal goes away while the dialog is open: zenity", p.path == "/from/zenity");
    }
    Picked p = pick(nobody);
    check("no portal: zenity", p.path == "/from/zenity");
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    g_dir = argv[1];
    if (argc > 2) without_a_bus(); else with_a_bus();
    printf("\n%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
