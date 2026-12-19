#include "core/settings.h"
#include "core/plugins.h"
#include "core/platform.h"
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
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

// Atomic replace: readers see either the old or the new file, never a half-written one.
bool write_file(const std::filesystem::path& path, const std::string& s, int64_t& mtime) {
    return plat::write_file_atomic(path, s, &mtime);
}

std::string serialized() { return g_settings.dump(2) + "\n"; }

void reload_locked(bool force = false) {
    if (g_dirty || g_writing) return;   // our own changes are newer than the file until written
    uint64_t now = plat::now_ms();
    if (!force && now - g_last_check < 1000) return;   // at most once a second
    g_last_check = now;
    int64_t mtime = 0;
    if (!plat::file_mtime(g_path, mtime)) {
        if (g_generation == 0) { g_settings = cinder_default_settings(); g_generation++; }   // first run: defaults
        write_file(g_path, serialized(), g_mtime);   // (re)create the file from what we have (rare)
        return;
    }
    if (mtime == g_mtime) return;
    g_mtime = mtime;
    std::string s;
    if (!plat::read_file(g_path, s)) return;
    json j = json::parse(s, nullptr, false);
    if (!j.is_discarded() && j.is_object()) { g_settings = j; g_generation++; }   // keep the old settings on a bad edit
}

// Writes the cache out; lk holds g_mu, g_dirty is set and no write is running. g_mu is let go
// during the write, so readers are never held up by the disk.
void write_pending(std::unique_lock<std::mutex>& lk) {
    g_dirty = false;
    g_writing = true;
    std::filesystem::path path = g_path;
    std::string text = serialized();
    lk.unlock();
    int64_t mtime = 0;
    bool ok = write_file(path, text, mtime);
    lk.lock();
    g_writing = false;
    g_write_failed = !ok;
    if (ok) g_mtime = mtime;   // our own write is already in the cache; don't re-read it
    else g_dirty = true;       // still not on disk: the writer tries again
    g_cv->notify_all();
}

void writer() {
    std::unique_lock<std::mutex> lk(g_mu);
    for (;;) {
        g_cv->wait(lk, [] { return g_dirty && !g_writing; });
        write_pending(lk);
        // A failed write (disk full, folder gone for a while) is tried again about once a second;
        // a new change tries at once.
        if (g_write_failed) g_cv->wait_for(lk, std::chrono::seconds(1));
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

bool cinder_plugin_enabled(const char* name, bool def) {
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
