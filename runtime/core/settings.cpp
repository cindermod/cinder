#include "core/settings.h"
#include "core/plugins.h"
#include "core/platform.h"
#include "core/log.h"
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <set>
#include <string_view>
#include <thread>

using json = nlohmann::json;

namespace {
std::mutex g_mu;   // guards the cache; readers run on Phoenix's threads, so no disk writes under it
std::filesystem::path g_path;
json g_settings = json::object();
int64_t g_mtime = 0;
uint64_t g_last_check = 0;
unsigned g_generation = 0;

// Writes happen on Cinder's own writer thread, never on the thread that set the value: a write is
// temp file + fsync + rename (~50 ms on a busy disk), and settings are set from Phoenix's UI thread
// (a settings field saves on every key). Changes made while a write runs go out in one more write.
// Until its changes are on disk the cache is newer than the file, so it is not re-read from it.
std::condition_variable* g_cv = new std::condition_variable;   // never freed: the writer outlives statics
bool g_dirty = false;          // the cache has changes the file does not
bool g_writing = false;        // a write is running (outside g_mu)
bool g_write_failed = false;   // the last write failed (its changes stay dirty: tried again)
bool g_writer = false;         // the writer thread is running
// The values set since the last write that reached the disk, {plugin: {key: value}}: while writes
// fail, an edit of the file made outside Discord is read in and these are put back on top of it, so
// neither is lost. g_inflight: those the running write carries.
json g_pending = json::object(), g_inflight = json::object();
unsigned g_failures = 0;       // writes failed in a row (the writer backs off; logged once)

// Atomic replace: readers see either the old or the new file, never a half-written one.
bool write_file(const std::filesystem::path& path, const std::string& s, int64_t& mtime) {
    return plat::write_file_atomic(path, s, &mtime);
}

std::string utf8(const std::filesystem::path& p) { auto u = p.u8string(); return std::string(u.begin(), u.end()); }

std::string serialized() { return g_settings.dump(2) + "\n"; }

// Puts `from` ({plugin: {key: value}}) on top of `into`; keys already in `into` stay (newer).
void merge_under(json& into, const json& from) {
    for (auto& [name, keys] : from.items())
        for (auto& [key, v] : keys.items())
            if (!into[name].contains(key)) into[name][key] = v;
}

void reload_locked(bool force = false) {
    // Our own changes are newer than the file until written; while writes fail, the file is read
    // again when it changes (an edit made outside Discord) and they go back on top.
    if (g_writing || (g_dirty && !g_write_failed)) return;
    uint64_t now = plat::now_ms();
    if (!force && now - g_last_check < 1000) return;   // at most once a second
    g_last_check = now;
    int64_t mtime = 0;
    if (!plat::file_mtime(g_path, mtime)) {
        if (g_dirty) return;   // the writer is trying to write it
        if (g_generation == 0) { g_settings = cinder_default_settings(); g_generation++; }   // first run: defaults
        write_file(g_path, serialized(), g_mtime);   // (re)create the file from what we have (rare)
        return;
    }
    if (mtime == g_mtime) return;
    g_mtime = mtime;
    std::string s;
    if (!plat::read_file(g_path, s)) return;
    json j = json::parse(s, nullptr, false);
    if (j.is_discarded() || !j.is_object()) return;   // keep the old settings on a bad edit
    g_settings = j;
    for (auto& [name, keys] : g_pending.items()) {
        json& p = g_settings["plugins"];
        if (!p.is_object()) p = json::object();
        if (!p[name].is_object()) p[name] = json::object();
        for (auto& [key, v] : keys.items()) p[name][key] = v;
    }
    g_generation++;
}

// Writes the cache out; lk holds g_mu, g_dirty is set and no write is running. g_mu is let go
// during the write, so readers are never held up by the disk.
void write_pending(std::unique_lock<std::mutex>& lk) {
    if (g_write_failed) reload_locked(true);   // an outside edit since: written with ours on top
    g_dirty = false;
    g_writing = true;
    g_inflight = std::move(g_pending);
    g_pending = json::object();
    std::filesystem::path path = g_path;
    std::string text = serialized();
    lk.unlock();
    int64_t mtime = 0;
    bool ok = write_file(path, text, mtime);
    lk.lock();
    g_writing = false;
    g_write_failed = !ok;
    if (ok) {
        g_mtime = mtime;   // our own write is already in the cache; don't re-read it
        if (g_failures) vp_log("settings: %s written again, after %u failed write(s)", utf8(path).c_str(), g_failures);
        g_failures = 0;
    } else {
        g_dirty = true;   // still not on disk: the writer tries again
        merge_under(g_pending, g_inflight);
        if (g_failures++ == 0)
            vp_log("settings: cannot write %s; changes are kept and written when it works again (tried again "
                   "after 1 s, then less often, up to every 60 s)", utf8(path).c_str());
    }
    g_inflight = json::object();
    g_cv->notify_all();
}

void writer() {
    std::unique_lock<std::mutex> lk(g_mu);
    for (;;) {
        g_cv->wait(lk, [] { return g_dirty && !g_writing; });
        write_pending(lk);
        // A failed write (disk full, folder gone, file locked) is tried again after 1 s, then 2, 4, ...
        // up to 60 s: no write (an fsync) every second for as long as it fails. Changes made meanwhile
        // are in the cache and go out with the next try; a flush (exit) tries at once.
        if (g_write_failed) {
            unsigned shift = g_failures > 7 ? 6 : g_failures - 1;
            auto delay = std::chrono::seconds(std::min(60u, 1u << shift));
            auto until = std::chrono::steady_clock::now() + delay;
            g_cv->wait_until(lk, until, [] { return !g_dirty; });   // a flush wrote it meanwhile
        }
    }
}

// Writes what is not on disk yet; lk holds g_mu. Bounded: at exit on Windows the writer thread is
// already gone (ExitProcess ends the other threads before a DLL's atexit runs), and one ended
// mid-write never clears g_writing.
bool flush_locked(std::unique_lock<std::mutex>& lk) {
    if (!g_cv->wait_for(lk, std::chrono::seconds(2), [] { return !g_writing; })) {
        g_writing = false;
        g_dirty = true;   // that write may not have finished: write the cache again
    }
    if (g_dirty) write_pending(lk);
    return !g_write_failed;
}

// atexit: never blocks on g_mu. A thread ended while holding it (ExitProcess on Windows) never
// lets it go, and a Discord that cannot exit is worse than losing the last change: try for 2 s,
// then give up (the writer has almost always written by then).
void flush_at_exit() {
    auto until = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_mu.try_lock()) {
        if (std::chrono::steady_clock::now() >= until) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    std::unique_lock<std::mutex> lk(g_mu, std::adopt_lock);
    flush_locked(lk);
}

const json* plugin(const char* name) {
    reload_locked();
    auto p = g_settings.find("plugins");
    if (p == g_settings.end() || !p->is_object()) return nullptr;
    auto it = p->find(name);
    return (it != p->end() && it->is_object()) ? &*it : nullptr;
}
} // namespace

void cinder_settings_init(const std::filesystem::path& path) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_path = path;
    reload_locked(true);
}

json cinder_setting(const char* name, const char* key) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return nullptr;
    const json* p = plugin(name);
    if (!p) return nullptr;
    auto it = p->find(key);
    return it != p->end() ? *it : json();
}

json cinder_plugin_settings(const char* name) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return nullptr;
    const json* p = plugin(name);
    return p ? *p : json();
}

bool cinder_setting_bool(const char* name, const char* key, bool def) {
    json v = cinder_setting(name, key);
    return v.is_boolean() ? v.get<bool>() : def;
}

// Asked while Discord draws, so without a lock: a block makes a new set, and the old one is never
// freed (a few at start-up).
using Blocked = std::set<std::string, std::less<>>;
static std::atomic<const Blocked*> g_off_plugins{nullptr};

void cinder_plugin_block(const std::string& name) {
    std::lock_guard<std::mutex> lk(g_mu);
    const Blocked* now = g_off_plugins.load();
    auto* next = now ? new Blocked(*now) : new Blocked;
    next->insert(name);
    g_off_plugins.store(next);
}

bool cinder_plugin_blocked(const char* name) {
    const Blocked* b = g_off_plugins.load();
    return b && b->find(std::string_view(name)) != b->end();
}

bool cinder_plugin_enabled(const char* name, bool def) {
    if (cinder_plugin_blocked(name)) return false;
    return cinder_setting_bool(name, "enabled", def);
}

bool cinder_setting_set(const char* name, const char* key, const json& value) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return false;
    reload_locked(true);   // start from the file as it is now, so outside edits are kept
    json& plugins = g_settings["plugins"];
    if (!plugins.is_object()) plugins = json::object();
    json& p = plugins[name];
    if (!p.is_object()) p = json::object();
    p[key] = value;   // readers see the change from here on
    g_pending[name][key] = value;
    g_generation++;
    g_dirty = true;
    if (!g_writer) {
        g_writer = true;
        std::thread(writer).detach();
        atexit(flush_at_exit);   // a change made just before Discord quits
    }
    g_cv->notify_all();
    return !g_write_failed;
}

bool cinder_settings_flush() {
    std::unique_lock<std::mutex> lk(g_mu);
    return flush_locked(lk);
}

unsigned cinder_settings_generation() {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_path.empty()) reload_locked();
    return g_generation;
}
