#pragma once
// For linux_notify_test.cpp and linux_filedialog_test.cpp: a session bus of their own (the real dbus-daemon, with
// a config that starts no services, so nothing of this computer's desktop is reached) and a stand-in
// service on it. The daemon hangs up on a message that isn't right, so what the client sends is checked too.
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <poll.h>
#include <signal.h>
#include <string>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#include "platform/linux/dbus.h"

struct Daemon {
    pid_t pid = -1;
    std::string dir;
    explicit Daemon(const std::string& d) : dir(d) {
        std::ofstream(dir + "/bus.conf")
            << "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN\" "
               "\"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">\n<busconfig><type>session</type><listen>unix:path="
            << dir << "/bus</listen><auth>EXTERNAL</auth><policy context=\"default\"><allow send_destination=\"*\" eavesdrop=\"true\"/>"
               "<allow eavesdrop=\"true\"/><allow own=\"*\"/></policy></busconfig>\n";
        setenv("DBUS_SESSION_BUS_ADDRESS", ("unix:path=" + dir + "/nothing;unix:path=" + dir + "/bus,guid=00").c_str(), 1);
        start();
    }
    void start() {
        unlink((dir + "/bus").c_str());
        pid = fork();
        if (pid == 0) {
            execlp("dbus-daemon", "dbus-daemon", ("--config-file=" + dir + "/bus.conf").c_str(), "--nofork", "--nopidfile", nullptr);
            _exit(127);
        }
        // (The file is there a moment before anybody can connect.)
        for (int i = 0; i < 500 && !answers(); i++) usleep(10000);
    }
    bool answers() const {
        sockaddr_un a{};
        a.sun_family = AF_UNIX;
        strcpy(a.sun_path, (dir + "/bus").c_str());
        const int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
        const bool ok = connect(fd, (sockaddr*)&a, sizeof a) == 0;
        close(fd);
        return ok;
    }
    void stop() {
        if (pid > 0) { kill(pid, SIGTERM); waitpid(pid, nullptr, 0); }
        pid = -1;
    }
    ~Daemon() { stop(); }
};

struct Service {
    int fd = -1;
    uint32_t serial = 0;
    std::string in;
    dbus::Message last;   // the call answered next

    Service(const std::string& dir, const char* name) {
        fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
        sockaddr_un a{};
        a.sun_family = AF_UNIX;
        strcpy(a.sun_path, (dir + "/bus").c_str());
        for (int i = 0; i < 100 && connect(fd, (sockaddr*)&a, sizeof a) != 0; i++) usleep(20000);
        std::string hex;
        for (char c : std::to_string(geteuid())) { char b[3]; snprintf(b, sizeof b, "%02x", c); hex += b; }
        std::string hello = std::string(1, '\0') + "AUTH EXTERNAL " + hex + "\r\n";
        write(fd, hello.data(), hello.size());
        char line[256];
        read(fd, line, sizeof line);
        write(fd, "BEGIN\r\n", 7);
        dbus::Writer none, own;
        send(1, "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", "org.freedesktop.DBus", "", none);
        own.str(name);
        own.u32(4);   // don't queue for it
        send(1, "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", "org.freedesktop.DBus", "su", own);
        for (int replies = 0; replies < 2;) { dbus::Message m; if (!get(m, 5000)) break; replies += m.type == dbus::Message::reply; }
    }
    ~Service() { if (fd >= 0) close(fd); }

    void send(uint8_t type, const std::string& path, const std::string& iface, const std::string& member, const std::string& dest,
              const std::string& sig, const dbus::Writer& args, uint32_t reply_to = 0) {
        dbus::Writer w;
        w.byte('l'); w.byte(type); w.byte(0); w.byte(1);
        w.u32((uint32_t)args.out.size());
        w.u32(++serial);
        size_t f = w.array(8);
        auto field = [&](uint8_t code, const char* t, const std::string& v) {
            if (v.empty()) return;
            w.align(8); w.byte(code); w.sig(t);
            if (*t == 'g') w.sig(v); else w.str(v);
        };
        field(1, "o", path);
        field(2, "s", iface);
        field(3, "s", type == 3 ? "" : member);
        field(4, "s", type == 3 ? member : "");
        field(6, "s", dest);
        field(8, "g", sig);
        if (reply_to) { w.align(8); w.byte(5); w.sig("u"); w.u32(reply_to); }
        w.end(f);
        w.align(8);
        std::string all = w.out + args.out;
        // In two parts: a client has to take a message as it comes.
        size_t half = all.size() / 2;
        ::send(fd, all.data(), half, MSG_NOSIGNAL);
        usleep(500);
        ::send(fd, all.data() + half, all.size() - half, MSG_NOSIGNAL);
    }
    void reply(const char* sig, const dbus::Writer& args) { send(2, "", "", "", last.sender, sig, args, last.serial); }
    void refuse(const char* name) { send(3, "", "", name, last.sender, "", dbus::Writer(), last.serial); }
    void signal(const std::string& path, const char* iface, const char* member, const char* sig, const dbus::Writer& args) {
        send(4, path, iface, member, "", sig, args);
    }
    bool get(dbus::Message& m, int ms) {
        for (;;) {
            int got = dbus::parse(in, m);
            if (got) return got > 0;
            pollfd p{fd, POLLIN, 0};
            if (poll(&p, 1, ms) <= 0) return false;
            char b[65536];
            ssize_t n = read(fd, b, sizeof b);
            if (n <= 0) return false;
            in.append(b, (size_t)n);
        }
    }
    // Waits for a call of this method; others are answered with an error.
    bool wait_call(const char* member, int ms = 5000) {
        while (get(last, ms)) {
            if (last.type != dbus::Message::call) continue;
            if (last.member == member) return true;
            refuse("org.freedesktop.DBus.Error.UnknownMethod");
        }
        return false;
    }
};
