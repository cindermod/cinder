#include "core/native_plugins.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <optional>
#include <thread>
#include <utility>
#include "core/dev_files.h"
#include "core/js_bundle.h"
#include "core/log.h"
#include "core/no_throw.h"
#include "core/platform.h"
#include "core/plugin_start_notes.h"
#include "core/user_native.h"
#include "core/zip_read.h"
#ifndef __APPLE__
#include "core/plugin_api.h"
#endif

namespace native_plugins {
namespace {
using user_native::Entry;
using user_native::Header;
using user_native::Sources;
using user_native::Tools;
namespace fs = std::filesystem;

struct Item {
    std::vector<std::string> names;
    std::string problem, hash;             // Sources::problem and ::hash of what is in the folder now
    std::vector<std::pair<std::string, size_t>> files;
    bool removed = false;   // folder disappeared during this build
    bool building = false, missed = false;   // missed: it wasn't loaded at the start and could have been
    std::string errors, failed;            // of the last build, and the hash it was of
    std::string asking;                    // the hash that the question on its page is about
    std::string loaded, not_loaded;        // the library that runs; or why it doesn't
};

// Never destroyed: a look at the files or a build can still run on its thread while Discord closes.
std::mutex& g_mu = *new std::mutex;        // the rest
std::map<std::string, Item>& g_items = *new std::map<std::string, Item>;
std::optional<user_native::State>& g_state = *new std::optional<user_native::State>;
std::optional<Tools>& g_tools = *new std::optional<Tools>;
bool g_checking = false, g_safe = false, g_marker_failed = false;
fs::path& g_plugins = *new fs::path;
std::function<void()>& g_changed = *new std::function<void()>;
std::mutex& g_build_mu = *new std::mutex;  // one compiler at a time
std::atomic<int> g_look{0};

void changed() { if (g_changed) g_changed(); }

const std::vector<Header>& packed() {
    static const std::vector<Header>& all = *new std::vector<Header>([] {
        std::vector<Header> v;
        for (const EmbeddedJs* e = cinder_js_files; e->path; e++) {
            if (strncmp(e->path, "native/", 7) != 0) continue;
            std::string text;
            if (e->size < 4) continue;
            const auto* b = (const unsigned char*)e->data;
            if (userplugins::inflate(std::string(e->data + 4, e->size - 4), (size_t)b[0] | (size_t)b[1] << 8 | (size_t)b[2] << 16, text)) v.push_back({e->path + 7, std::move(text)});
            else vp_log("plugins: a header for C++ can't be unpacked");
        }
        return v;
    }());
    return all;
}

fs::path folder_of(const std::string& key) { return g_plugins / dev_files::from_utf8(key); }
// The folder is there, but nobody may look into it now: that says nothing about its C++.
bool shut(const fs::path& folder) {
    std::error_code kind, ec;
    if (fs::symlink_status(folder, kind).type() != fs::file_type::directory) return false;
    fs::directory_iterator look(folder, ec);
    return (bool)ec;
}

PrepareEditor g_editor = nullptr;
bool g_editor_on = false;   // under g_mu
void prepare_editor() {
    if (g_editor && on()) cinder_no_throw("plugins: native editor files", g_editor);
}

void find_tools(bool again) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (user_native::kUnavailable || g_checking || (g_tools && !again) || !g_state) return;
        g_checking = true;
    }
    plat::start_thread(1 << 20, [] {
        Tools t;
        cinder_no_throw("plugins: the look for a compiler", [&] {
            std::lock_guard<std::mutex> one(g_build_mu);
            t = user_native::find_tools(g_state->dir(), packed());
        });
        vp_log("plugins: C++: compiler %s, SDK %s, test file %s", t.compiler ? "found" : "missing", t.sdk ? "found" : "missing", t.headers ? "works" : "doesn't work");
        bool editor;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_tools = t;
            editor = t.ready() && on() && !g_safe;
            g_checking = false;
        }
        changed();
        if (editor) prepare_editor();
    });
}

// On a thread of its own. The files are read again: only what the user said yes to is built.
std::atomic<bool> g_removal_warning{false};
bool forget_locked(const std::string& key) {
    if (!g_state->forget(key)) {
        g_safe = true;
        g_removal_warning = true;
        return false;
    }
    return true;
}

void build(const std::string& key) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        Item& i = g_items[key];
        if (i.building || !g_state || g_safe || !on()) return;
        i.removed = false;
        i.building = true;
        i.errors = i.failed = "";
    }
    changed();
    plat::start_thread(2 << 20, [key] {
        user_native::Built b;
        std::string hash, input;
        bool late = false, found_tools = false;
        cinder_no_throw("plugins: a build", [&] {
            std::lock_guard<std::mutex> one(g_build_mu);
            Tools tools;
            bool known = false;
            { std::lock_guard<std::mutex> lk(g_mu); if (g_tools) tools = *g_tools, known = true; }
            if (!known || !tools.ready()) {
                tools = user_native::find_tools(g_state->dir(), packed());
                std::lock_guard<std::mutex> lk(g_mu);
                g_tools = tools;
                found_tools = tools.ready();
            }
            const Sources s = user_native::sources_in(folder_of(key));
            hash = s.hash, input = user_native::input(s, packed());
            { std::lock_guard<std::mutex> lk(g_mu); late = g_safe || g_items[key].removed || s.hash.empty() || g_state->of(key).allowed != s.hash; }
            if (late) return;
            if (!tools.ready()) b.errors = "There is no compiler that works. Look at \"Native code (C++)\" in Cinder's settings.";
            else b = user_native::build(g_state->dir(), packed(), tools, key, s);
        });
        std::error_code ec;
        const bool present = fs::symlink_status(folder_of(key), ec).type() == fs::file_type::directory;
        vp_log("plugins: the C++ of a user plugin %s", late ? "changed before it was built" : b.ok ? "is built" : "can't be built, its page says why");
        {
            std::lock_guard<std::mutex> lk(g_mu);
            Item& i = g_items[key];
            i.building = false;
            if (i.removed || !present) {
                i.asking.clear();
                if (!forget_locked(key)) {
                    i.errors = "Cinder couldn't save the removal. Check folder permissions and free space.";
                    i.failed = hash;
                }
            } else if (b.ok && !g_safe) {
                Entry e = g_state->of(key);
                e.built = input, e.file = b.file, e.sha = b.sha, e.cut = false;
                if (e.allowed == hash && !g_state->set(key, e)) i.errors = "What was built couldn't be saved. Check if your disk is full.", i.failed = hash;
            } else if (!late) i.errors = b.errors.empty() ? "It couldn't be built." : b.errors, i.failed = hash;
        }
        changed();
        if (found_tools) prepare_editor();
    });
}

}  // namespace

fs::path editor_tool() {
    if (!on()) return {};
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_safe || !g_tools || !g_tools->ready()) return {};
    return g_tools->path;
}

void init(const fs::path& plugins, bool safe, std::function<void()> on_change, PrepareEditor prepare) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_state || plugins.empty()) return;
    g_plugins = plugins, g_safe = safe, g_changed = std::move(on_change);
    g_editor = safe ? nullptr : prepare;
    g_state.emplace(plugins.parent_path() / "plugin-builds", [](const fs::path& p, const std::string& s) { return plat::write_file_atomic(p, s); });
}

bool removal_warning() { return g_removal_warning.exchange(false); }

bool forget(const std::string& key) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_state) return true;
    if (!forget_locked(key)) return false;
    if (auto it = g_items.find(key); it != g_items.end()) {
        it->second.asking.clear();
        it->second.removed = true;
    }
    return true;
}

void start(const std::vector<Plugin>& all) {
#ifndef __APPLE__
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_state) return;
    const std::vector<std::string> cut = g_state->crashed();   // (first of all: also when nothing is loaded now)
    if (g_state->recovery_pending()) {
        g_safe = true;
        vp_log("plugins: crash recovery could not be saved, leaving native code off");
        return;
    }
    if (!cut.empty()) vp_log("plugins: Discord crashed soon after the C++ of %d user plugin(s) was loaded: left out", (int)cut.size());
    g_state->tidy();
    if (g_safe || !on() || user_native::kUnavailable) return;
    std::vector<std::pair<const Plugin*, Entry>> run;
    for (const Plugin& p : all)
        if (Entry e = g_state->of(p.key); p.on && !e.file.empty() && !e.cut)
            if (const Sources s = user_native::sources_in(folder_of(p.key)); s.any() && !s.link) run.push_back({&p, std::move(e)});
    if (run.empty()) return;
    // Before the first of them: there after a crash, taken away when Discord closes as usual or when a minute is over.
    std::vector<std::string> keys;
    for (const auto& [p, e] : run) keys.push_back(p->key);
    plugin_start_notes().native(true);
    if (!g_state->running(keys)) {
        plugin_start_notes().native(false);
        g_marker_failed = g_safe = true;
        vp_log("plugins: the note about a crash can't be written, so no C++ of user plugins is loaded");
        return;
    }
    atexit([] { std::error_code none; if (g_state) fs::remove(g_state->dir() / "running.json", none); });
    int fine = 0;
    for (const auto& [p, e] : run) {
        Item& i = g_items[p->key];
        const user_native::Loaded l = user_native::load(g_state->dir() / e.file, e.sha, p->names, cinder_native_api());
        if (l.problem.empty()) i.loaded = e.file, fine++;
        else i.not_loaded = l.problem;
    }
    vp_log("plugins: C++ of user plugins: %d loaded, %d not", fine, (int)run.size() - fine);
    plat::start_thread(256 << 10, [] {
        std::this_thread::sleep_for(std::chrono::seconds(60));
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_state->running({})) plugin_start_notes().native(false);
    });
#else
    (void)all;
#endif
}

void look(std::vector<Plugin> all) {
    if (!g_state) return;
    const int turn = ++g_look;
    plat::start_thread(1 << 20, [all = std::move(all), turn] {
        cinder_no_throw("plugins: a look at their C++", [&] {
            std::vector<std::string> again;
            bool news = false, any = false, editor = false;
            std::map<std::string, Sources> found;
            for (const Plugin& p : all) found[p.key] = user_native::sources_in(folder_of(p.key));
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (turn != g_look) return;   // (a newer look is on its way)
                if (g_state->removals_pending() && g_state->retry_removals()) news = true;
                const bool enabled = on();
                editor = enabled && !g_editor_on;
                g_editor_on = enabled;
                for (auto& [key, s] : found) {
                    if (!s.any() && !g_items.count(key)) continue;
                    Item& i = g_items[key];
                    news = news || i.hash != s.hash || i.problem != s.problem;
                    if (enabled && i.hash.empty() && !s.hash.empty()) editor = true;
                    any = any || s.any();
                    if (i.hash != s.hash) i.asking = "";   // (the question was about others)
                    i.hash = s.hash, i.problem = s.problem;
                    i.files.clear();
                    for (const auto& [name, text] : s.files) i.files.push_back({name, text.size()});
                    // The same files, but Cinder's headers are others now: no question, nothing of the plugin's is new.
                    const Entry e = g_state->of(key);
                    if (on() && !g_safe && !s.hash.empty() && e.allowed == s.hash && !e.cut && i.failed != s.hash && e.built != user_native::input(s, packed())) again.push_back(key);
                }
                for (auto it = g_items.begin(); it != g_items.end();) {
                    if (it->second.building) {
                        auto f = found.find(it->first);
                        if (f == found.end() || !f->second.any() || f->second.link) it->second.removed = true;
                        ++it;
                        continue;
                    }
                    if (found.count(it->first)) { ++it; continue; }
                    it = g_items.erase(it);
                    news = true;
                }
                for (const std::string& key : g_state->keys())   // its folder is gone or a link now, or its C++ is gone, and so is the yes
                    if (const auto f = found.find(key); (f == found.end() || !f->second.any() || f->second.link) && !shut(folder_of(key)) && !forget_locked(key)) news = true;
            }
            for (const std::string& key : again) build(key);
            if (any && on()) find_tools(false);
            if (news) changed();
            if (any && editor) prepare_editor();
        });
    });
}

std::vector<std::pair<std::string, std::string>> headers() {
    std::vector<std::pair<std::string, std::string>> out;
    if (!user_native::kUnavailable) for (const Header& h : packed()) if (h.path != "native/glue.cpp") out.push_back({h.path, h.text});
    return out;
}

View view(const std::string& key) {
    std::lock_guard<std::mutex> lk(g_mu);
    const auto it = g_items.find(key);
    if (it == g_items.end() || !g_state) return {};
    const Item& i = it->second;
    if (i.hash.empty() && i.problem.empty()) return i.loaded.empty() ? View{} : View{"Its C++ files are gone. What was built from them runs until Discord is closed.", ""};
    if (user_native::kUnavailable) return {user_native::kUnavailable, ""};
    if (g_marker_failed)
        return {"C++ code is off because Cinder couldn't save its crash marker. Check free space and permissions, then restart Discord.", "", true};
    if (g_state->recovery_pending())
        return {"C++ code is off because Cinder couldn't read or save native plugin settings. Check free space and permissions, then restart Discord.", "", true};
    if (!i.loaded.empty() && (!cinder_dev_mode() || !wanted()))
        return {"Its C++ code is still loaded until you close Discord. It will stay off at the next start while the switch is off.", ""};
    if (!cinder_dev_mode()) return {"It has C++ code, which isn't loaded: that needs Development mode and \"Native code (C++)\" in Cinder's settings.", ""};
    if (!wanted()) return {"It has C++ code, which isn't loaded: turn on \"Native code (C++)\" in Cinder's settings.", ""};
    if (g_safe) return {i.loaded.empty() ? "Native code is off for this start." : "Loaded C++ stays active until Discord closes. Further builds are off for this start.", ""};
    if (i.building) return {"Its C++ code is being built. This can take a minute.", ""};
    const Entry e = g_state->of(key);
    const std::string runs = i.loaded.empty() ? "" : " Until then the version from before runs.";
    if (!i.problem.empty())
        return {"Its C++ code can't be built. " + i.problem + (i.loaded.empty() ? "" : e.file.empty() ? " What was built before runs until Discord is closed." : " The version from before runs."), "", true};
    if (!i.asking.empty()) {
        std::string s = "This plugin has C++ code. It can do anything on your PC, not only in Discord, and Cinder can't stop it.\n"
                        "Only build it if you wrote it or trust who did. Cinder asks again after every change. These are its files:";
        for (size_t n = 0; n < i.files.size() && n < 12; n++) s += "\n" + i.files[n].first + " (" + std::to_string(i.files[n].second) + " bytes)";
        if (i.files.size() > 12) s += "\nand " + std::to_string(i.files.size() - 12) + " more";
        return {s, "Build It", true, true};
    }
    if (i.failed == i.hash) return {"Its C++ code can't be built." + std::string(i.loaded.empty() ? "" : " The version from before runs.") + "\n" + i.errors, "Try Again", true};
    if (e.cut) return {"Discord closed within a minute after this plugin's C++ code was loaded. Discord sometimes closes by itself at the start, but to be safe the C++ code is off now.\n"
                       "To switch it on again, select Build, then restart Discord.", "Build", true};
    if (e.allowed != i.hash) return {(e.allowed.empty() ? "It has C++ code that isn't built yet." : "Its C++ code has changed.") + runs, "Build"};
    if (e.file.empty()) return {"Its C++ code isn't built yet.", "Build"};
    if (i.loaded == e.file) return {"Its C++ code runs.", ""};
    if (!i.not_loaded.empty()) return {"Its C++ code isn't loaded. " + i.not_loaded, "Build", true};
    return {"Its C++ code is built. It is loaded when you restart Discord with every plugin in this folder switched on." + std::string(i.loaded.empty() ? "" : " Until then the version from before runs.") + " A restart ends a call that you are in.", ""};
}

void ask(const std::string& key) {
    bool begin = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        const auto it = g_items.find(key);
        if (it == g_items.end() || !g_state || g_safe || !on() || it->second.building || it->second.hash.empty()) return;
        const Entry e = g_state->of(key);
        begin = e.allowed == it->second.hash && !e.cut;
        if (begin) it->second.not_loaded = "";
        else it->second.asking = it->second.hash;
    }
    if (begin) build(key);
    else changed();
}

bool answer(const std::string& key, bool yes) {
    bool ok = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        const auto it = g_items.find(key);
        if (it == g_items.end() || !g_state) return false;
        const std::string asked = std::exchange(it->second.asking, "");
        if (yes && !g_safe && on() && !asked.empty() && asked == it->second.hash) {
            Entry e = g_state->of(key);   // (its old library stays until the new one is there)
            e.allowed = asked;
            ok = g_state->set(key, e);
            if (ok) it->second.not_loaded = "";
            else {
                it->second.failed = asked;
                it->second.errors = "Cinder couldn't save your approval. Check free space and permissions, then try again.";
            }
        }
    }
    if (ok) build(key);
    else changed();
    return ok;
}

Checks checks() {
    find_tools(false);
    std::lock_guard<std::mutex> lk(g_mu);
    Checks c;
    c.running = g_checking || !g_tools;
    if (!g_tools) return c;
    const Tools& t = *g_tools;
    c.ready = t.ready();
#ifdef _WIN32
    c.list.push_back({"Compiler", t.compiler ? t.name : "Missing. Get the Build Tools for Visual Studio from visualstudio.microsoft.com/downloads and pick \"Desktop development with C++\". "
                                                        "That is several GB, under Microsoft's licence. Cinder doesn't install it.", t.compiler});
    if (t.compiler) c.list.push_back({"Windows SDK", t.sdk ? "Found" : "Missing. Add a Windows 11 SDK in the Visual Studio Installer.", t.sdk});
#else
    const std::string package = t.compiler ? "" : user_native::compiler_package();
    c.list.push_back({"Compiler", t.compiler ? t.name : package.empty() ? "Missing. Install g++ or clang++ with your system's package manager." :
                                                        "Missing. Install the package \"" + package + "\" with your system's package manager.", t.compiler});
#endif
    if (t.compiler && t.sdk) c.list.push_back({"Cinder's headers", t.headers ? "A test file was built and loaded." : "A test file doesn't work. " + t.why, t.headers});
    return c;
}
void check_again() { find_tools(true); changed(); }

}  // namespace native_plugins
