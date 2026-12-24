// See dbus.h.
#include "platform/linux/dbus.h"
#include <cerrno>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace dbus {
namespace {

constexpr size_t kMaxMessage = 4u << 20;   // (the protocol allows 128 MB; nothing asked for here comes near this)

int64_t now() {
    timespec t{};
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
int64_t until(int ms) { return ms < 0 ? -1 : now() + ms; }

// Waits for events on fd until the deadline (-1: no end). poll's answer.
int wait_fd(int fd, short events, int64_t deadline) {
    for (;;) {
        int64_t left = deadline < 0 ? -1 : deadline - now();
        if (deadline >= 0 && left < 0) left = 0;
        pollfd p{fd, events, 0};
        int r = poll(&p, 1, (int)left);
        if (r >= 0 || errno != EINTR) return r;
    }
}

size_t alignment(char c) {
    switch (c) {
    case 'y': case 'g': case 'v': return 1;
    case 'n': case 'q': return 2;
    case 'x': case 't': case 'd': case '(': case '{': return 8;
    default: return 4;
    }
}

std::string unescape(const std::string& s) {   // an address escapes bytes as %xx
    std::string out;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '%' && i + 2 < s.size() && isxdigit((unsigned char)s[i + 1]) && isxdigit((unsigned char)s[i + 2])) {
            out += (char)strtol(s.substr(i + 1, 2).c_str(), nullptr, 16);
            i += 2;
        } else out += s[i];
    }
    return out;
}

// Connects to one "unix:key=value,..." address. -1: it can't.
int connect_to(const std::string& address, int64_t deadline) {
    if (address.rfind("unix:", 0) != 0) return -1;
    sockaddr_un a{};
    a.sun_family = AF_UNIX;
    socklen_t len = 0;
    for (size_t i = 5; i <= address.size();) {
        size_t e = std::min(address.find(',', i), address.size());
        std::string kv = address.substr(i, e - i);
        bool abstract = kv.rfind("abstract=", 0) == 0;
        if (abstract || kv.rfind("path=", 0) == 0) {
            std::string path = unescape(kv.substr(kv.find('=') + 1));
            if (path.empty() || path.size() + 1 >= sizeof a.sun_path) return -1;
            memcpy(a.sun_path + (abstract ? 1 : 0), path.data(), path.size());
            len = (socklen_t)(offsetof(sockaddr_un, sun_path) + path.size() + 1);
        }
        i = e + 1;
    }
    if (!len) return -1;
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (fd < 0) return -1;
    while (connect(fd, (sockaddr*)&a, len) != 0) {
        if (errno == EINTR) continue;
        // (EAGAIN: the bus has too many waiting connections right now)
        if (errno == EAGAIN && now() < deadline) { usleep(20 * 1000); continue; }
        ::close(fd);
        return -1;
    }
    return fd;
}

}  // namespace

// ---------------------------------------------------------------- arguments
void Writer::str(std::string_view s) {
    s = s.substr(0, s.find('\0'));
    u32((uint32_t)s.size());
    out.append(s);
    out += '\0';
}
size_t Writer::array(size_t element) {
    u32(0);
    size_t at = out.size() - 4;
    align(element);
    starts.push_back(out.size());
    return at;
}
void Writer::end(size_t at) {
    uint32_t n = (uint32_t)(out.size() - starts.back());   // (the padding before the first element doesn't count)
    starts.pop_back();
    memcpy(&out[at], &n, 4);
}

bool Reader::take(size_t n) {
    if (!ok || n > p.size() - at) return ok = false;
    at += n;
    return true;
}
void Reader::align(size_t n) { if (at % n) take(n - at % n); }
uint8_t Reader::byte() { return take(1) ? (uint8_t)p[at - 1] : 0; }
uint32_t Reader::u32() {
    align(4);
    if (!take(4)) return 0;
    uint32_t v;
    memcpy(&v, p.data() + at - 4, 4);
    return v;
}
std::string Reader::str() {
    uint32_t n = u32();
    size_t from = at;
    return take(n) && take(1) ? p.substr(from, n) : "";
}
std::string Reader::sig() {
    uint8_t n = byte();
    size_t from = at;
    return take(n) && take(1) ? p.substr(from, n) : "";
}
size_t Reader::array(size_t element) {
    uint32_t n = u32();
    align(element);
    if (!ok || n > p.size() - at) { ok = false; return 0; }
    return at + n;
}
size_t Reader::skip_one(const std::string& s, size_t i, int depth) {   // the value of the type at s[i]: where the next one is
    if (depth > 32 || i >= s.size()) { ok = false; return s.size(); }
    char c = s[i];
    if (c == 'a') {
        // The element's type has to be passed over in the signature even in an empty array.
        size_t next = i + 1;
        for (int open = 0; next < s.size(); next++) {
            char d = s[next];
            if (d == '(' || d == '{') open++;
            else if (d == ')' || d == '}') open--;
            if (open == 0 && d != 'a') break;
        }
        size_t end = array(alignment(i + 1 < s.size() ? s[i + 1] : 'y'));
        if (ok) at = end;
        return next + 1;
    }
    align(alignment(c));
    if (c == '(' || c == '{') {
        size_t j = i + 1;
        while (ok && j < s.size() && s[j] != ')' && s[j] != '}') j = skip_one(s, j, depth + 1);
        return j + 1;
    }
    if (c == 'v') {
        std::string inner = sig();
        skip(inner, depth + 1);
    } else if (c == 's' || c == 'o') str();
    else if (c == 'g') sig();
    else take(c == 'y' ? 1 : c == 'n' || c == 'q' ? 2 : alignment(c) == 8 ? 8 : 4);
    return i + 1;
}
void Reader::skip(const std::string& s, int depth) {
    if (depth > 32) { ok = false; return; }
    for (size_t i = 0; ok && i < s.size();) i = skip_one(s, i, depth);
}

// ---------------------------------------------------------------- messages
namespace {
std::string build(uint32_t serial, const char* dest, const char* path, const char* interface, const char* member,
                  const char* signature, const std::string& body) {
    Writer w;
    w.byte('l');
    w.byte(Message::call);
    w.byte(0);
    w.byte(1);
    w.u32((uint32_t)body.size());
    w.u32(serial);
    size_t fields = w.array(8);
    auto field = [&](uint8_t code, const char* type, const char* value) {
        w.align(8);
        w.byte(code);
        w.sig(type);
        if (*type == 'g') w.sig(value); else w.str(value);
    };
    field(1, "o", path);
    field(2, "s", interface);
    field(3, "s", member);
    field(6, "s", dest);
    if (*signature) field(8, "g", signature);
    w.end(fields);
    w.align(8);
    return w.out + body;
}
}  // namespace

int parse(std::string& in, Message& m) {
    if (in.size() < 16) return 0;
    if (in[0] != 'l' || in[3] != 1) return -1;
    uint32_t body, fields;
    memcpy(&body, &in[4], 4);
    memcpy(&fields, &in[12], 4);
    if (body > kMaxMessage || fields > kMaxMessage) return -1;
    size_t head = (16 + (size_t)fields + 7) / 8 * 8, size = head + body;
    if (in.size() < size) return 0;
    std::string header = in.substr(0, head);
    m = Message();
    m.type = (Message::Type)(uint8_t)in[1];
    m.body = in.substr(head, body);
    in.erase(0, size);
    Reader r(header);
    r.u32();
    r.u32();
    m.serial = r.u32();
    for (size_t end = r.array(8); r.more(end);) {
        r.align(8);
        uint8_t code = r.byte();
        std::string type = r.sig();
        if (type == "u") {
            uint32_t v = r.u32();
            if (code == 5) m.reply_to = v;
        } else if (type == "s" || type == "o" || type == "g") {
            std::string v = type == "g" ? r.sig() : r.str();
            if (code == 1) m.path = v;
            if (code == 2) m.interface = v;
            if (code == 3) m.member = v;
            if (code == 4) m.error_name = v;
            if (code == 7) m.sender = v;
            if (code == 8) m.signature = v;
        } else r.skip(type);
    }
    return r.ok ? 1 : -1;
}

// ---------------------------------------------------------------- the connection
void Bus::close() {
    if (sock >= 0) ::close(sock);
    sock = -1;
    in.clear();
}

bool Bus::send(const std::string& bytes, int64_t deadline) {
    for (size_t done = 0; done < bytes.size();) {
        ssize_t n = ::send(sock, bytes.data() + done, bytes.size() - done, MSG_NOSIGNAL);
        if (n > 0) { done += (size_t)n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN && wait_fd(sock, POLLOUT, deadline) > 0) continue;
        close();   // (half a message was sent: nothing more can be said on it)
        return fail("the session bus doesn't take messages");
    }
    return true;
}

int Bus::read_some(int64_t deadline) {
    if (sock < 0) return -1;
    for (;;) {
        char buf[16384];
        ssize_t n = recv(sock, buf, sizeof buf, 0);
        if (n > 0) { in.append(buf, (size_t)n); return 1; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN) {
            int r = wait_fd(sock, POLLIN, deadline);
            if (r > 0) continue;
            if (r == 0) return 0;
        }
        close();
        err = "the session bus closed the connection";
        return -1;
    }
}

bool Bus::open(int ms) {
    close();
    signals.clear();
    int64_t deadline = until(ms);
    const char* env = getenv("DBUS_SESSION_BUS_ADDRESS");
    std::string list = env ? env : "";
    if (list.empty()) {
        const char* run = getenv("XDG_RUNTIME_DIR");
        if (!run || !*run) return fail("no session bus (DBUS_SESSION_BUS_ADDRESS isn't set)");
        list = std::string("unix:path=") + run + "/bus";
    }
    for (size_t i = 0; sock < 0 && i < list.size();) {
        size_t e = std::min(list.find(';', i), list.size());
        sock = connect_to(list.substr(i, e - i), deadline);
        i = e + 1;
    }
    if (sock < 0) return fail("no connection to the session bus");
    // Who we are: the kernel tells the bus our user id, EXTERNAL says to use that.
    std::string uid = std::to_string(geteuid()), hex;
    for (char c : uid) { char b[3]; snprintf(b, sizeof b, "%02x", c); hex += b; }
    if (!send(std::string(1, '\0') + "AUTH EXTERNAL " + hex + "\r\n", deadline)) return false;
    size_t eol;
    while ((eol = in.find("\r\n")) == std::string::npos) {
        if (in.size() > 4096 || read_some(deadline) != 1) { close(); return fail("the session bus doesn't answer"); }
    }
    bool accepted = in.rfind("OK ", 0) == 0;
    in.erase(0, eol + 2);
    if (!accepted) { close(); return fail("the session bus refused this user"); }
    if (!send("BEGIN\r\n", deadline)) return false;
    Message m;
    if (!call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", "", Writer(), m, ms)) {
        close();
        return false;
    }
    Reader r(m.body);
    unique = r.str();
    return true;
}

bool Bus::call(const char* dest, const char* path, const char* interface, const char* member, const char* signature,
               const Writer& args, Message& answer, int ms) {
    if (sock < 0) return fail("not connected to the session bus");
    int64_t deadline = until(ms);
    uint32_t id = ++serial;
    if (!send(build(id, dest, path, interface, member, signature, args.out), deadline)) return false;
    for (;;) {
        Message m;
        int got = parse(in, m);
        if (got < 0) { close(); return fail("the session bus sent something else than D-Bus"); }
        if (got == 0) {
            int r = read_some(deadline);
            if (r == 0) return fail(std::string(member) + " got no answer in time");
            if (r < 0) return false;
            continue;
        }
        if (m.type == Message::signal) {
            if (signals.size() < 256) signals.push_back(std::move(m));
        } else if (m.reply_to == id && m.type == Message::reply) {
            answer = std::move(m);
            return true;
        } else if (m.reply_to == id && m.type == Message::error) {
            Reader r(m.body);
            std::string text = !m.signature.empty() && m.signature[0] == 's' ? r.str() : "";
            fail(m.error_name);
            if (!text.empty()) err += ": " + text;
            return false;
        }   // else a call to us or a late answer: nothing here takes either
    }
}

bool Bus::match(const std::string& rule) {
    Writer w;
    w.str(rule);
    Message m;
    return call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", w, m, 5000);
}

int Bus::next(Message& m, int ms) {
    int64_t deadline = until(ms);
    for (;;) {
        if (!signals.empty()) { m = std::move(signals.front()); signals.pop_front(); return 1; }
        if (sock < 0) return -1;
        int got = parse(in, m);
        if (got == 1 && m.type == Message::signal) return 1;
        if (got == 1) continue;
        if (got < 0) { close(); err = "the session bus sent something else than D-Bus"; return -1; }
        int r = read_some(deadline);
        if (r <= 0) return r;
    }
}

}  // namespace dbus
