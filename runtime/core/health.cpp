// See health.h.
#include "core/health.h"
#include "core/platform.h"
#include "core/symbols.h"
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
    bool dirty = false, writer = false;
};
// A function-local static, not globals: macOS records from main_mac.cpp's constructor, before this
// file's own initialisers would have run (symbols.cpp has the same rule, see symbols_test.cpp).
State& st() { static State* s = new State; return *s; }

std::string report_locked(State& s) {
    nlohmann::json j = {{"build", cinder_build()}, {"entries", nlohmann::json::array()}};
    int off = 0;
    for (const auto& [key, e] : s.entries) {
        nlohmann::json x = {{"kind", key.first}, {"name", key.second}, {"ok", e.ok}};
        if (!e.ok) { x["why"] = e.why; off++; }
        j["entries"].push_back(std::move(x));
    }
    j["off"] = off;
    return j.dump(1);
}

// Writes the report a second after the last change, so the burst of records at start-up is one
// write. Runs for the life of the process; idle, it waits on the condition variable.
void writer() {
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

void cinder_health(const char* kind, const char* name, bool ok, const std::string& why) {
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    s.entries[{kind, name}] = Entry{ok, why};
    s.dirty = true;
    if (!s.writer) {
        // (No thread to be had: the next one tries again. A record comes from installers and from Phoenix's threads, where
        // nothing may be thrown.)
        try { std::thread(writer).detach(); s.writer = true; }
        catch (const std::system_error&) {}
    }
    s.cv.notify_one();
}

std::string cinder_health_json() {
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    return report_locked(s);
}
