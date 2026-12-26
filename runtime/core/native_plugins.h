#pragma once
// The C++ of the user's own plugins while Discord runs (core/user_native.h builds and loads it): which plugins have some,
// what their page says about it, and the checks for the "Native code (C++)" switch. Everything slow is on a thread of its own.
#include <filesystem>
#include <functional>
#include <string>
#include <vector>
#include "core/settings.h"

namespace native_plugins {

struct Plugin { std::string key; std::vector<std::string> names; bool on = false; };   // key: its folder's name; names: what its JavaScript defined; on: one of them is switched on
struct View {
    std::string text;      // for its page, "" without C++
    std::string button;    // "": none
    bool bad = false;      // something the user should do something about
    bool operator==(const View&) const = default;
};

// The second switch. Only counts with Development mode.
inline bool wanted() { return cinder_setting_bool("Cinder", "nativeCode", false); }
inline bool on() { return cinder_dev_mode() && wanted(); }

// plugins: the user plugins folder. changed: a page has something new to show (any thread). safe: nothing is loaded in this start.
void init(const std::filesystem::path& plugins, bool safe, std::function<void()> changed);
// At Discord's start, before cinder_install_native_patches: loads what was built and allowed. all: the user plugins whose code ran.
void start(const std::vector<Plugin>& all);
// These are the user plugins now: their files are looked at again.
void look(std::vector<Plugin> all);
View view(const std::string& key);

// What the question shows: the names and sizes of the files, and their hash, which the answer has to be about.
struct Question { std::string hash; std::vector<std::pair<std::string, size_t>> files; };
Question question(const std::string& key);   // hash "": nothing to ask, or the build has begun (allowed before, or an error to try again)
bool allow(const std::string& key, const std::string& hash);   // yes: it is built. False: the files are others by now

struct Check { std::string name, text; bool found; };
struct Checks { std::vector<Check> list; bool running = false, ready = false; };
std::vector<std::pair<std::string, std::string>> headers();   // by the path in an #include; none where plugins can't have C++
Checks checks();    // what the second switch needs; the first call begins to look
void check_again();

}  // namespace native_plugins
