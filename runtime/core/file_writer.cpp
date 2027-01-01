// See file_writer.h.
#include "core/file_writer.h"
#include "core/health.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/thread_name.h"
#include "core/unsaved.h"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <map>
#include <memory>
#include <mutex>
#include <system_error>
#include <thread>

namespace {
using Clock = std::chrono::steady_clock;
struct File {
    std::shared_ptr<const std::string> text;   // null: what was put is on the disk
    unsigned failures = 0;                     // in a row
    unsigned flush = 0;                        // the last flush that tried it
    Clock::time_point next;                    // after a failure
};
struct State {
    std::mutex mu;                 // never held while the disk is used
    std::condition_variable cv;
    std::map<std::filesystem::path, File> files;
    bool writing = false;          // one write at a time
    bool thread = false, exiting = false;
    unsigned flushes = 0;
};
const std::shared_ptr<const std::string>& gone() { static const auto* g = new std::shared_ptr<const std::string>(std::make_shared<const std::string>()); return *g; }   // the text of a file that is to be removed
State& st() { static State* s = new State; return *s; }   // never freed: the thread outlives statics

// Writes one file; lk holds mu, which is let go meanwhile, and nothing else is written.
void write_one(std::unique_lock<std::mutex>& lk, State& s, const std::filesystem::path& path) {
    const std::shared_ptr<const std::string> text = s.files[path].text;
    s.writing = true;
    lk.unlock();
    std::error_code ec;
    const bool ok = text == gone() ? (std::filesystem::remove(path, ec), !ec) : plat::write_file_atomic(path, *text);
    lk.lock();
    s.writing = false;
    File& f = s.files[path];
    const std::string name = path.filename().string();
    if (ok) {
        if (f.text == text) f.text = nullptr;   // else a newer one came in
        if (f.failures) {
            vp_log("files: %s written again, after %u failed write(s)", name.c_str(), f.failures);
            cinder_health("file", name.c_str(), true);
        }
        f.failures = 0;
    } else {
        if (f.failures++ == 0) {
            vp_log("files: cannot write %s; it is kept in memory and written when it works again", name.c_str());
            cinder_health("file", name.c_str(), false, "it can't be written: check free space and permissions of Cinder's folder");
        }
        f.next = Clock::now() + std::chrono::seconds(std::min(60u, 1u << std::min(f.failures - 1, 6u)));
    }
    if (name == "datastore.json" && !s.exiting) unsaved::tried(unsaved::kData, f.failures);   // (the others are lists that Cinder can do without)
    s.cv.notify_all();
}

void writer() {
    cinder_thread_name("cinder-files");
    State& s = st();
    std::unique_lock<std::mutex> lk(s.mu);
    for (;;) {
        const std::filesystem::path* due = nullptr;
        Clock::time_point next = Clock::time_point::max();
        const auto now = Clock::now();
        for (const auto& [path, f] : s.files) {
            if (!f.text) continue;
            if (!f.failures || f.next <= now) { due = &path; break; }
            next = std::min(next, f.next);
        }
        if (due && !s.writing && !s.exiting) write_one(lk, s, *due);
        else if (due || next == Clock::time_point::max()) s.cv.wait(lk);   // (a flush writes, or nothing to do)
        else s.cv.wait_until(lk, next);
    }
}

bool flush_locked(std::unique_lock<std::mutex>& lk, State& s) {
    if (!s.cv.wait_for(lk, std::chrono::seconds(2), [&] { return !s.writing; })) {
        if (!s.exiting) return false;
        s.writing = false;   // on Windows the thread that wrote is gone by now (settings.cpp)
    }
    const unsigned mine = ++s.flushes;
    for (;;) {
        auto it = std::find_if(s.files.begin(), s.files.end(), [&](const auto& f) { return f.second.text && f.second.flush != mine; });
        if (it == s.files.end()) break;
        it->second.flush = mine;
        write_one(lk, s, it->first);
    }
    return std::none_of(s.files.begin(), s.files.end(), [](const auto& f) { return f.second.text != nullptr; });
}

// Never waits for good: a thread that ExitProcess ended with the lock never lets it go.
void flush_at_exit() {
    State& s = st();
    const auto until = Clock::now() + std::chrono::seconds(2);
    while (!s.mu.try_lock()) {
        if (Clock::now() >= until) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    std::unique_lock<std::mutex> lk(s.mu, std::adopt_lock);
    s.exiting = true;
    flush_locked(lk, s);
}
}  // namespace

static void put(const std::filesystem::path& path, std::shared_ptr<const std::string> text) {
    State& s = st();
    std::unique_lock<std::mutex> lk(s.mu);
    s.files[path].text = std::move(text);
    if (!s.thread) {
        try {
            std::thread(writer).detach();
            s.thread = true;
            atexit(flush_at_exit);
        } catch (const std::system_error&) {   // no more threads: written here
            flush_locked(lk, s);
            return;
        }
    }
    s.cv.notify_all();
}

void cinder_file_put(const std::filesystem::path& path, std::string text) { put(path, std::make_shared<const std::string>(std::move(text))); }
void cinder_file_remove(const std::filesystem::path& path) { put(path, gone()); }

bool cinder_file_pending(const std::filesystem::path& path, std::string& text) {
    State& s = st();
    std::lock_guard<std::mutex> lk(s.mu);
    auto it = s.files.find(path);
    if (it == s.files.end() || !it->second.text || it->second.text == gone()) return false;
    text = *it->second.text;
    return true;
}

bool cinder_files_flush() {
    State& s = st();
    std::unique_lock<std::mutex> lk(s.mu);
    return flush_locked(lk, s);
}
