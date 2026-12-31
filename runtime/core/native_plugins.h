#pragma once
// The C++ of the user's own plugins while Discord runs (core/user_native.h builds and loads it): which plugins have some,
// what their page says about it, and the checks for the "Native code (C++)" switch. Everything slow is on a thread of its own.
#include <filesystem>
#include <functional>
#include <string>
#include <vector>
#include "core/settings.h"

namespace native_plugins {

struct Plugin {
    std::string key;
    std::vector<std::string> names;
    bool on = false;
    template<class Enabled> bool all_enabled(Enabled enabled) const {
        for (const auto& name : names) if (!enabled(name)) return false;
        return !names.empty();
    }
};
struct View {
    std::string text;      // for its page, "" without C++
    std::string button;    // "": none
    bool bad = false;      // something the user should do something about
    bool asking = false;   // text is the question: a yes and a no instead of the button
    bool operator==(const View&) const = default;
};

// The second switch. Only counts with Development mode.
inline bool wanted() { return cinder_setting_bool("Cinder", "nativeCode", false); }
inline bool on() { return cinder_dev_mode() && wanted(); }

// plugins: the user plugins folder. changed: a page has something new to show (any thread). safe: nothing is loaded in this start.
using PrepareEditor = void (*)();   // on a worker, without a plugin lock held
void init(const std::filesystem::path& plugins, bool safe, std::function<void()> changed, PrepareEditor prepare = nullptr);
std::filesystem::path editor_tool();   // the checked tool, only with both switches on
// At Discord's start, before cinder_install_native_patches: loads what was built and allowed. all: the user plugins whose code ran.
void start(const std::vector<Plugin>& all);
// These are the user plugins now: their files are looked at again.
void look(std::vector<Plugin> all);
View view(const std::string& key);
// Withdraw the folder's approval before moving any files.
bool forget(const std::string& key);
bool removal_warning();

// A click on the button: view() is the question then, for exactly the files that are there now. Allowed already: it is built.
void ask(const std::string& key);
// The answer. False: nobody asked, or the files are others by now, so nothing is built.
bool answer(const std::string& key, bool yes);

struct Check { std::string name, text; bool found; };
struct Checks { std::vector<Check> list; bool running = false, ready = false; };
std::vector<std::pair<std::string, std::string>> headers();   // by the path in an #include; none where plugins can't have C++
Checks checks();    // what the second switch needs; the first call begins to look
void check_again();

}  // namespace native_plugins
