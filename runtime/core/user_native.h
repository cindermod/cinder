#pragma once
// User plugins with C++ (native.cpp beside the plugin's index file, as in runtime/plugins). Cinder builds it into a library of its
// own on the user's computer, with the compiler that is installed there, and Discord loads it at the next start.
//
// Such code can do anything the user can. So nothing is built or loaded that the user didn't say yes to: the yes is for exactly
// the texts of the plugin's C++ files (Sources::hash), only what was read then is built, and only the library that Cinder built
// is loaded, by its checksum. A library that lies in the plugin's folder is never loaded. All of it is behind two switches,
// "Development mode" and "Native code (C++)", which are off.
//
// Cinder/plugin-builds: state.json (what was allowed and built), running.json (what was loaded in the last minute: there at
// the start, Discord crashed), the libraries, and a folder for every build while it runs.
// No Phoenix and no JS in here: test/user_native_test.cpp runs it.
#include <filesystem>
#include <functional>
#include <map>
#include <string>
#include <utility>
#include <vector>
#include "json.hpp"
#include "native/api.h"

namespace user_native {
namespace fs = std::filesystem;

struct Sources {
    std::vector<std::pair<std::string, std::string>> files;   // "native.cpp", "parts/list.h" -> its text, in order of the names
    std::string problem;                                      // why they can't be built, in a sentence, or ""
    std::string hash;                                         // of the names and the texts, "" without C++
    bool link = false;                                        // the folder is a link: a problem, and nothing built before is loaded
    bool any() const { return !hash.empty() || !problem.empty(); }
};
// The C++ of a plugin's folder. (a zip has none: it would have to be unpacked first)
Sources sources_in(const fs::path& folder);

struct Tools {
    bool compiler = false, sdk = false, headers = false;   // found. sdk: Windows only, true elsewhere. headers: a small file was built and loaded with Cinder's
    std::string name;                                      // "Visual Studio Build Tools 2026", "g++"
    fs::path path;                                         // vcvars64.bat, or the compiler
    std::string why;                                       // the first lines of what went wrong with the small file
    bool ready() const { return compiler && sdk && headers; }
};
inline constexpr const char* kUnavailable =
#if defined(__APPLE__)
    "Plugins with C++ don't work on macOS yet.";
#elif defined(_M_ARM64) || defined(__aarch64__)
    "Plugins with C++ don't work on ARM yet.";
#else
    nullptr;
#endif

struct Built {
    bool ok = false;
    std::string file, sha;   // in plugin-builds
    std::string errors;      // some lines, with the plugin's own files in them
};

struct Header { std::string path, text; };   // Cinder's headers and native/glue.cpp, by the path in an #include
using Write = std::function<bool(const fs::path&, const std::string&)>;

// Looks for a compiler and builds and loads a small file with it: seconds. dir: Cinder/plugin-builds.
Tools find_tools(const fs::path& dir, const std::vector<Header>& headers);
#ifndef _WIN32
// Whether PATH has the program. at: where.
bool on_path(const char* program, std::filesystem::path* at = nullptr);
// What the package with a compiler is called on this system: "g++", "gcc-c++", or "" when Cinder doesn't know its package manager.
std::string compiler_package();
// Why a library that Cinder built can't be loaded, for the user. said: dlerror().
std::string not_loaded(const fs::path& file, const std::string& said);
#endif
// name: the plugin's folder, for #include "plugins/<name>/x.h". Half a minute.
Built build(const fs::path& dir, const std::vector<Header>& headers, const Tools& tools, const std::string& name, const Sources& s);
// What the compiler said, for the user: the errors only, without the paths of the build's folder.
std::string short_errors(const std::string& output, const std::string& name);

// What is remembered, by the plugin's folder.
struct Entry {
    std::string allowed;     // Sources::hash the user said yes to
    std::string built;       // input() of the library
    std::string file, sha;   // the library, "" when there is none
    bool cut = false;        // Discord crashed in the first minute with it: not loaded until it is built again
};
class State {
public:
    State(fs::path dir, Write write);
    Entry of(const std::string& key) const;
    std::vector<std::string> keys() const;
    bool set(const std::string& key, const Entry& e);
    bool forget(const std::string& key);
    bool retry_removals();
    bool removals_pending() const { return !removed_.empty(); }
    // running.json of the start before, read and taken away: the plugins of it that are cut now.
    std::vector<std::string> crashed();
    bool recovery_pending() const { return recovery_pending_; }
    bool running(const std::vector<std::string>& keys);   // {}: takes it away
    // Libraries that nobody uses any more, and folders of builds that were cut off.
    void tidy();
    const fs::path& dir() const { return dir_; }
private:
    fs::path dir_;
    Write write_;
    bool commit(nlohmann::json next);
    bool journal_ = false, readable_ = false, recovery_pending_ = true;
    std::vector<std::string> removed_;
    nlohmann::json all_;
};
// What a library depends on: the sources, the headers and Cinder's table.
std::string input(const Sources& s, const std::vector<Header>& headers);

struct Loaded {
    std::string problem;   // "" when it runs from now on
    int patches = 0, helpers = 0;
};
// Loads it and registers its hooks and helpers (core/plugins.h). names: the plugins that the folder's JavaScript defined; code
// for any other is refused as a whole. Never unloaded: hooks point into it.
Loaded load(const fs::path& file, const std::string& sha, const std::vector<std::string>& names, const CinderNativeApi* api);

}  // namespace user_native
