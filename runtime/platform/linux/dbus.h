#pragma once
// A small D-Bus client: the user's session bus, for the notification service (platform/linux/notify.cpp) and
// the desktop portal's file dialogs (platform/linux/filedialog.cpp). Phoenix's process has no D-Bus
// library, a distribution may lack libdbus, and only method calls and signals are needed.
// The wire format: https://dbus.freedesktop.org/doc/dbus-specification.html. Little-endian only, as all of
// Phoenix's Linux builds are. No file descriptors are passed.
//
// A Bus belongs to one thread. Nothing here blocks longer than the times given.
#include <cstdint>
#include <deque>
#include <string>
#include <string_view>
#include <vector>

namespace dbus {

// The arguments of a message, in the order of its signature.
class Writer {
public:
    std::string out;
    void align(size_t n) { while (out.size() % n) out += '\0'; }
    void byte(uint8_t v) { out += (char)v; }
    void u32(uint32_t v) { align(4); out.append((const char*)&v, 4); }
    void i32(int32_t v) { u32((uint32_t)v); }
    void boolean(bool v) { u32(v ? 1 : 0); }
    void str(std::string_view s);   // s and o; a 0 byte ends it, since a D-Bus string has none
    void sig(std::string_view s) { byte((uint8_t)s.size()); out.append(s); out += '\0'; }   // g, and before a variant's value
    // array(alignment of an element), the elements, end(what array gave).
    size_t array(size_t element);
    void end(size_t at);
private:
    std::vector<size_t> starts;   // where each open array's elements begin
};

// Reads arguments. What isn't there reads as 0 or "" and ok turns false, for good.
class Reader {
public:
    Reader(const std::string& body) : p(body) {}
    bool ok = true;
    uint8_t byte();
    uint32_t u32();
    std::string str();   // s and o
    std::string sig();
    void align(size_t n);
    // An array: its end, for more(). Elements are read until more() says no.
    size_t array(size_t element);
    bool more(size_t end) const { return ok && at < end; }
    void skip(const std::string& signature, int depth = 0);   // passes over values of these types
private:
    const std::string& p;
    size_t at = 0;
    bool take(size_t n);
    size_t skip_one(const std::string& s, size_t i, int depth);
};

struct Message {
    enum Type : uint8_t { none, call, reply, error, signal } type = none;
    uint32_t serial = 0, reply_to = 0;
    std::string path, interface, member, error_name, sender, signature, body;
    bool is(std::string_view iface, std::string_view name) const { return type == signal && interface == iface && member == name; }
};

// One message from the front of `in` (removed from it). 1: there was one, 0: more bytes are needed, -1: not D-Bus.
int parse(std::string& in, Message& m);

class Bus {
public:
    Bus() = default;
    Bus(const Bus&) = delete;
    ~Bus() { close(); }
    // Connects to $DBUS_SESSION_BUS_ADDRESS, or $XDG_RUNTIME_DIR/bus without one. False: error() says why.
    bool open(int ms = 5000);
    void close();
    int fd() const { return sock; }   // -1: closed (it also closes when the bus goes away)
    const std::string& error() const { return err; }
    // The same for the log: a service's own words may hold a file's name or a text, so only the error's name.
    const std::string& error_kind() const { return kind; }
    const std::string& name() const { return unique; }   // ":1.42"
    // Calls a method and waits for the answer. False: error() is the error's name and text.
    // Signals that come meanwhile are kept for next().
    bool call(const char* dest, const char* path, const char* interface, const char* member, const char* signature,
              const Writer& args, Message& answer, int ms);
    // Asks the bus for signals, e.g. "type='signal',interface='...'".
    bool match(const std::string& rule);
    // The next signal, waited for at most ms (-1: as long as the bus is there). 1, 0 for none, -1: closed.
    int next(Message& m, int ms);
private:
    int sock = -1;
    uint32_t serial = 0;
    std::string in, err, kind, unique;
    std::deque<Message> signals;
    bool send(const std::string& bytes, int64_t deadline);
    int read_some(int64_t deadline);   // 1 bytes came, 0 time is up, -1 closed
    bool fail(const std::string& why) { err = kind = why; return false; }
};

}  // namespace dbus
