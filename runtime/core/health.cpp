// See health.h.
#include "core/health.h"
#include "core/features.h"
#include "core/platform.h"
#include "core/safe_mode.h"
#include "core/symbols.h"
#include "core/thread_name.h"
#include "json.hpp"
#include <chrono>
#include <condition_variable>
#include <map>
#include <mutex>
#include <system_error>
#include <thread>

namespace {
struct Entry { bool ok; std::string why; };
struct State {
    std::mutex mu;
    std::condition_variable cv;
    std::map<std::pair<std::string, std::string>, Entry> entries;   // (kind, name) -> latest
    nlohmann::json plugins;   // cinder_health_plugins; null: none yet
    bool dirty = false, writer = false;
};
// A function-local static, not globals: macOS records from main_mac.cpp's constructor, before this
// file's own initialisers would have run (symbols.cpp has the same rule, see symbols_test.cpp).
State& st() { static State* s = new State; return *s; }

std::string report_locked(State& s) {
    nlohmann::json j = {{"build", cinder_build()}, {"entries", nlohmann::json::array()}};
    if (*cinder_release()) j["release"] = cinder_release();
    int off = 0;
    for (const auto& [key, e] : s.entries) {
        nlohmann::json x = {{"kind", key.first}, {"name", key.second}, {"ok", e.ok}};
        if (!e.ok) { x["why"] = e.why; off++; }
        j["entries"].push_back(std::move(x));
    }
    j["off"] = off;
    const auto features = cinder_features::states();
    if (!features.empty()) {
        j["features"] = nlohmann::json::object();
        for (const auto& [id, f] : features) {
            j["features"][id] = {{"state", f.state}};
            if (!f.why.empty()) j["features"][id]["why"] = f.why;
        }
    }
    if (!s.plugins.is_null()) j["plugins"] = s.plugins;
    if (cinder_safe_start()) j["safe"] = true;
    return j.dump(1, ' ', false, nlohmann::json::error_handler_t::replace);
}

// Writes the report a second after the last change, so the burst of records at start-up is one
// write. Runs for the life of the process; idle, it waits on the condition variable.
void writer() {
    cinder_thread_name("cinder-health");
    State& s = st();
    for (;;) {
        std::string text;
        {
            std::unique_lock<std::mutex> lk(s.mu);
            s.cv.wait(lk, [&] { return s.dirty; });
            do { s.dirty = false; } while (s.cv.wait_for(lk, std::chrono::seconds(1), [&] { return s.dirty; }));
            text = report_locked(s);
        }
        plat::fs::path dir = plat::data_dir();
        if (!dir.empty()) plat::write_file_atomic(dir / "health.json", text);
    }
}
}  // namespace

// s.mu is held.
static void write_soon(State& s) {
    s.dirty = true;
    if (!s.writer) {
        // (No thread to be had: the next one tries again. A record comes from installers and from Phoenix's threads, where
        // nothing may be thrown.)
        try { std::thread(writer).detach(); s.writer = true; }
        catch (const std::system_error&) {}
    }
    s.cv.notify_one();
}

void cinder_health(const char* kind, const char* name, bool ok, const std::string& why) {
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    s.entries[{kind, name}] = Entry{ok, why};
    write_soon(s);
}

void cinder_health_plugins(const std::string& json) {
    nlohmann::json lacking = nlohmann::json::parse(json, nullptr, false);
    if (!lacking.is_array()) return;
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    s.plugins = std::move(lacking);
    write_soon(s);
}

std::string cinder_health_json() {
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    return report_locked(s);
}
