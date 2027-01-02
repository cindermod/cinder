#include "core/settings.h"
#include "core/plugins.h"
#include "core/platform.h"
#include "core/json_get.h"
#include "core/log.h"
#include "core/thread_name.h"
#include "core/unsaved.h"
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <algorithm>
#include <atomic>
#include <forward_list>
#include <map>
#include <mutex>
#include <set>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <cerrno>
#ifdef _WIN32
#include <io.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

using json = nlohmann::json;

namespace {
namespace fs = std::filesystem;
std::mutex g_mu;   // guards the cache; readers run on Phoenix's threads, so nobody uses the disk while holding it (OffLock)
std::filesystem::path g_path;
json g_settings = json::object();
int64_t g_mtime = 0;
uint64_t g_last_check = 0;
unsigned g_generation = 0;
std::string g_warning;
fs::path g_recovery;
bool g_using_defaults = false;
bool g_blocked = false;    // saving is paused: g_warning says why
bool g_unkept = false;     // settings.json is gone, and the last good backup, if there is one, isn't copied yet (keep_last_good)
bool g_held = false;       // (because it can't be read)
bool g_write_now = false;  // that is over: the writer doesn't wait for its next try (up to 60 s)
bool g_linked = false;     // a link, or a file with a second name: read, never written
uint64_t g_unreadable = 0; // since when a write waits for somebody else's edit to be complete
constexpr uint64_t OUTSIDE_EDIT_MS = 5000;
std::string g_disk;        // compare bytes before a write, even on coarse timestamp filesystems

// Writes happen on Cinder's own writer thread, never on the thread that set the value: a write is
// temp file + fsync + rename (~50 ms on a busy disk), and settings are set from Phoenix's UI thread
// (a settings field saves on every key). Changes made while a write runs go out in one more write.
// The same thread looks once a second whether somebody else changed the file, while settings are being read.
// Until its changes are on disk the cache is newer than the file, so it is not re-read from it.
// Only cinder_settings_init reads on its caller's thread, and it writes nothing either (left_to_writer).
std::condition_variable* g_cv = new std::condition_variable;   // never freed: the writer outlives statics
bool g_dirty = false;          // the cache has changes the file does not
bool g_writing = false;        // a write, or a look at the file, is running (partly outside g_mu): only one at a time
bool g_look = false;           // the writer thread is asked to look at the file
bool g_starting = false;       // cinder_settings_init: there are no settings yet, so whoever asks for one waits
bool g_exiting = false;        // Discord is closing: nothing new is begun
bool g_write_failed = false;   // the last write failed (its changes stay dirty: tried again)
bool g_writer = false;         // the writer thread is running
// The values set since the last write that reached the disk, {plugin: {key: value}}: while writes
// fail, an edit of the file made outside Discord is read in and these are put back on top of it, so
// neither is lost. g_inflight: those the running write carries.
json g_pending = json::object(), g_inflight = json::object();
std::set<std::string> g_drops, g_inflight_drops;   // plugins whose settings were removed as a whole, likewise
unsigned g_failures = 0;       // writes failed in a row (the writer backs off; logged once)
std::chrono::steady_clock::time_point g_next_try;   // after a failed write

// Says that a write or a look runs, from the thread that holds g_mu, until the end of the scope.
struct Busy {
    Busy() { g_writing = true; }
    ~Busy() { g_writing = false; g_cv->notify_all(); }
};
// Lets go of g_mu for work on the disk, inside a Busy. g_path and g_recovery change only there, so they may be read meanwhile.
struct OffLock {
    std::unique_lock<std::mutex>* lk;
    explicit OffLock(std::unique_lock<std::mutex>& l) : lk(g_starting ? nullptr : &l) { if (lk) lk->unlock(); }
    ~OffLock() { if (lk) lk->lock(); }
};

// Atomic replace: readers see either the old or the new file, never a half-written one.
bool write_file(const std::filesystem::path& path, const std::string& s, int64_t& mtime) {
    auto tmp = path;
    tmp += ".tmp";
    for (const auto& candidate : {path, tmp}) {
        std::error_code ec;
        auto status = fs::symlink_status(candidate, ec);
        if (status.type() == fs::file_type::not_found) continue;
        if (ec || !fs::is_regular_file(status) || fs::hard_link_count(candidate, ec) != 1 || ec) return false;
    }
    return plat::write_file_atomic(path, s, &mtime);
}

std::string utf8(const std::filesystem::path& p) { auto u = p.u8string(); return std::string(u.begin(), u.end()); }

// (replace: a text that isn't valid, from wherever it came, must not end the thread that writes)
std::string text_of(const json& j, int indent) { return j.dump(indent, ' ', false, json::error_handler_t::replace) + "\n"; }
std::string serialized() { return text_of(g_settings, 2); }

// Puts `from` ({plugin: {key: value}}) on top of `into`; keys already in `into` stay (newer).
void merge_under(json& into, const json& from) {
    for (auto& [name, keys] : from.items())
        for (auto& [key, v] : keys.items())
            if (!into[name].contains(key)) into[name][key] = v;
}

// An entry this version doesn't know is passed over and stays in the file. A backup that is imported has to be right.
bool readable_settings(const json& settings) {
    return settings.is_object() && (!settings.contains("plugins") || settings["plugins"].is_object());
}

bool valid_settings(const json& settings) {
    auto plugins = settings.find("plugins");
    return plugins != settings.end() && plugins->is_object() &&
           std::all_of(plugins->begin(), plugins->end(), [](const json& p) { return p.is_object(); });
}

bool valid_backup(const json& backup) {
    return backup.contains("cinder") && backup["cinder"].is_number_integer() && backup["cinder"] == 1 &&
           backup.contains("settings") && valid_settings(backup["settings"]);
}

// What a backup has: without the entries that an import would refuse the whole file for.
json for_backup(json settings);

bool overlay_pending() {
    bool compatible = true;
    if (auto p = g_settings.find("plugins"); p != g_settings.end() && p->is_object())
        for (const auto& name : g_drops) p->erase(name);
    for (auto& [name, keys] : g_pending.items()) {
        auto& plugins = g_settings["plugins"];
        if (plugins.contains(name) && !plugins[name].is_object()) {
            compatible = false;  // an outside edit changed the shape of an unsaved plugin
            continue;
        }
        for (auto& [key, v] : keys.items()) plugins[name][key] = v;
    }
    return compatible;
}

bool read_complete(const fs::path& path, std::string& bytes, bool follow = false) {
    std::error_code ec;
    auto status = follow ? fs::status(path, ec) : fs::symlink_status(path, ec);
    return fs::is_regular_file(status) && plat::read_file(path, bytes) &&
           fs::file_size(path, ec) == bytes.size() && !ec;
}

// No shared, truncating temporary file for recovery data. Clean up only a file
// this call created, including when a short write leaves the disk full.
bool create_copy(const fs::path& path, const std::string& bytes, bool& exists) {
    exists = false;
#ifdef _WIN32
    FILE* f = _wfopen(path.c_str(), L"wbx");
#else
    int fd = open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    FILE* f = fd < 0 ? nullptr : fdopen(fd, "wb");
    if (fd >= 0 && !f) {
        close(fd);
        std::error_code ec;
        fs::remove(path, ec);
        return false;
    }
#endif
    if (!f) { exists = errno == EEXIST; return false; }
    bool ok = fwrite(bytes.data(), 1, bytes.size(), f) == bytes.size() && fflush(f) == 0;
#ifdef _WIN32
    ok = ok && _commit(_fileno(f)) == 0;
#else
    ok = ok && fsync(fileno(f)) == 0;
#endif
    if (fclose(f) != 0) ok = false;
    std::string saved;
    if (ok && read_complete(path, saved) && bytes == saved) return true;
    std::error_code ec;
    fs::remove(path, ec);
    return false;
}

constexpr char recovery_id[] = "_cinderRecoveryId";
json for_backup(json settings) {
    settings.erase(recovery_id);
    json& plugins = settings["plugins"];
    if (plugins.is_null()) plugins = json::object();
    for (auto it = plugins.begin(); it != plugins.end();) it = it->is_object() ? std::next(it) : plugins.erase(it);
    return settings;
}

fs::path last_good(fs::path path) { path += ".last-good.json"; return path; }

// The settings of the last start that could read them, as a backup that Import Settings takes. Replaces only a file of
// this kind. Not under g_mu, and not on the thread that starts Cinder: the first hooks wait for that one.
bool save_snapshot(const fs::path& path, const json& settings) {
    auto dest = last_good(path);
    std::error_code ec;
    auto status = fs::symlink_status(dest, ec);
    if (status.type() != fs::file_type::not_found) {
        std::string previous;
        if (!fs::is_regular_file(status) || fs::hard_link_count(dest, ec) != 1 || ec ||
            !read_complete(dest, previous)) return false;
        auto backup = json_file(previous);
        if (!valid_backup(backup) || !backup.contains("lastGood") || backup["lastGood"] != true) return false;
        if (backup["settings"] == settings) return true;
    }
    auto tmp = dest;
    tmp += ".tmp";
    bool exists;
    json backup = {{"cinder", 1}, {"lastGood", true}, {"settings", settings}};
    const std::string text = text_of(backup, 2);
    if (!create_copy(tmp, text, exists)) {
        // Discord was closed while an earlier start wrote it. Without this there would never be a new one.
        if (!exists || !fs::is_regular_file(fs::symlink_status(tmp, ec)) || fs::hard_link_count(tmp, ec) != 1 || ec ||
            !fs::remove(tmp, ec) || !create_copy(tmp, text, exists)) return false;
    }
    fs::rename(tmp, dest, ec);
    if (!ec) return true;
    fs::remove(tmp, ec);
    return false;
}

// The part of a copy's name after ".damaged-": the date in milliseconds, always 13 digits, a dash and 0 to 99. An
// uninstall deletes these copies only by exactly these names (DATA_NAMES in patcher/linux.py, dataNames in
// CinderInstaller.swift); test/settings_test.sh and installer/mac/tests/uninstall_names.sh compare both sides.
bool is_copy_id(const std::string& id) {
    const auto digits = [&](size_t from, size_t to) {
        return std::all_of(id.begin() + from, id.begin() + to, [](char c) { return c >= '0' && c <= '9'; });
    };
    return (id.size() == 15 || (id.size() == 16 && id[14] != '0')) && digits(0, 13) && id[13] == '-' && digits(14, id.size());
}

// The copy of a damaged file that these settings came after, while it is there: the notice stays until a backup is
// imported or the copy is deleted. The file has only the digits of its name, so no path in it is ever opened.
fs::path recovered_copy(const json& settings) {
    auto it = settings.find(recovery_id);
    if (it == settings.end() || !it->is_string()) return {};
    const auto& id = it->get_ref<const std::string&>();
    if (!is_copy_id(id)) return {};
    auto copy = g_path;
    copy += ".damaged-" + id;
    std::error_code ec;
    return fs::is_regular_file(fs::symlink_status(copy, ec)) ? copy : fs::path();
}

// The bytes of the last good backup, if Import Settings takes them and they are not just the defaults. *held: it is
// there, but can't be read now (another program has it, or no permission), so nobody knows. Not for a folder or a link:
// a backup never replaces those (save_snapshot).
bool read_last_good(const fs::path& file, std::string& bytes, bool* held = nullptr) {
    if (!read_complete(file, bytes)) {
        std::error_code ec;
        const auto type = fs::symlink_status(file, ec).type();
        if (held) *held = type == fs::file_type::regular || type == fs::file_type::none || type == fs::file_type::unknown;
        return false;
    }
    const auto backup = json_file(bytes);
    return valid_backup(backup) && backup.contains("lastGood") && backup["lastGood"] == true &&
           backup["settings"] != for_backup(cinder_default_settings());
}

std::string recovery_notice() {
    if (std::string kept; read_last_good(g_recovery, kept))     // (keep_last_good)
        return "settings.json was gone. To go back to the settings of your last good start, use Import Settings and choose " +
               utf8(g_recovery.filename()) + " (the whole path is " + utf8(g_recovery) + "). This note goes away when you delete that file.";
    std::string text = "Cinder couldn't read settings.json. The original is at " + utf8(g_recovery) +
                       ". This note goes away when you delete that file.";
    std::string saved;
    auto good = last_good(g_path);
    if (read_complete(good, saved)) {
        auto backup = json_file(saved);
        if (valid_backup(backup) && backup.contains("lastGood") && backup["lastGood"] == true)
            text += " To go back to the settings of your last good start, use Import Settings and choose " + utf8(good) + ".";
    }
    return text;
}

// Anything that isn't ASCII becomes '?'.
std::string ascii(const fs::path::string_type& text) {
    std::string out;
    for (const auto c : text) out += c > 0 && c < 128 ? (char)c : '?';
    return out;
}

bool preserve(const std::string& bytes) {
    std::string saved;
    if (!g_recovery.empty() && read_complete(g_recovery, saved) && saved == bytes) return true;
    // One from an earlier start, when nothing was saved after it. Not a copy somebody made and named: the next start
    // would not know it (recovered_copy), and it is theirs.
    std::error_code ec;
    // (names as the system has them: Windows allows half a surrogate pair in one, and turning that into UTF-8 throws)
    auto names = g_path.filename();
    names += ".damaged-";
    for (fs::directory_iterator it(g_path.has_parent_path() ? g_path.parent_path() : fs::path("."), ec), end; !ec && it != end; it.increment(ec))
        if (const auto name = it->path().filename(); name.native().starts_with(names.native()) &&
            is_copy_id(ascii(name.native().substr(names.native().size()))) && read_complete(it->path(), saved) && saved == bytes) {
            g_recovery = it->path();
            return true;
        }
    char stamp[24];
    snprintf(stamp, sizeof stamp, "%013lld", (long long)std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count());
    auto prefix = g_path;
    prefix += std::string(".damaged-") + stamp + "-";
    for (unsigned i = 0; i < 100; ++i) {
        auto copy = prefix;
        copy += std::to_string(i);
        bool exists;
        if (!create_copy(copy, bytes, exists)) {
            if (exists) continue;
            return false;
        }
        g_recovery = copy;
        return true;
    }
    return false;
}

// settings.json is gone, but not the backup of the last good start. The next start would replace that with the
// defaults this one uses, so it is kept like a damaged file first. False when there is nothing to keep. While it
// can't be read, or there is no room for the copy, nothing is saved, and it is tried again at every look at the file.
void recover(std::unique_lock<std::mutex>& lk, bool preserved);
bool keep_last_good(std::unique_lock<std::mutex>& lk) {
    const bool waited = g_unkept;
    bool held = false, kept = false;
    {
        OffLock off(lk);
        std::string bytes;
        if (read_last_good(last_good(g_path), bytes, &held)) kept = preserve(bytes);
        else if (!held) return g_unkept = g_held = g_using_defaults = false;
    }
    g_held = held;
    g_unkept = !kept;
    recover(lk, kept);
    if (waited && kept) g_write_now = true;
    return true;
}

void recover(std::unique_lock<std::mutex>& lk, bool preserved) {
    std::string notice;
    if (preserved) { OffLock off(lk); notice = recovery_notice(); }
    g_blocked = !preserved;
    if (!g_generation) {
        g_settings = cinder_default_settings();
        g_using_defaults = true;
    }
    if (preserved) {
        const auto file = utf8(g_recovery.filename());
        g_settings[recovery_id] = file.substr(file.rfind(".damaged-") + 9);
    }
    const char* using_now = g_using_defaults ? "Using defaults. " : "Keeping your current settings. ";
    std::string warning = std::string(using_now) + (preserved
        ? notice
        : g_unkept && g_held ? "Saving is paused: settings.json is gone, and the settings of your last good start can't be read right now. "
                               "Close programs that use " + utf8(last_good(g_path)) + ", or check its permissions."
        : g_unkept ? "Saving is paused: settings.json is gone, and there is no room for a copy of your last good settings, " +
                     utf8(last_good(g_path)) + ". Check free space and permissions of that folder."
        : "Saving is paused: settings.json can't be read, or there is no room for a copy of it. Check free space and permissions of " + utf8(g_path));
    if (warning == g_warning) return;
    g_warning = warning;
    ++g_generation;
    // (the notice has paths, and the log goes to others: a folder can have a name in it that core/log_clean.h can't know)
    vp_log("settings: %s%s", using_now, preserved ? "settings.json could not be read, a copy of it was kept."
                                                  : "Saving is paused: settings.json can't be read, or there is no room for a copy of it.");
}

void start_writer_locked();
// What a start would have to write, the first settings.json or the copy of a damaged one, is left to the writer thread, which
// looks at the file again at once: Cinder can start on Phoenix's main thread, before its main(). Until then the defaults
// count, and a change is taken: its write begins with the same look.
bool left_to_writer() {
    if (!g_starting) return false;
    if (!g_generation) {
        g_settings = cinder_default_settings();
        g_using_defaults = true;
        ++g_generation;
    }
    g_mtime = 0;
    g_look = true;
    start_writer_locked();
    return true;
}

// Looks at the file, inside a Busy. At a write boundary, include outside edits under pending values even if the
// timestamp did not change. Only a genuinely absent file counts as first run.
void reload_locked(std::unique_lock<std::mutex>& lk, bool before_write = false) {
    if (!before_write && g_dirty && !g_write_failed) return;
    const uint64_t now = g_last_check = plat::now_ms();
    fs::file_status status;
    int64_t mtime = 0;
    bool linked, there;
    {
        OffLock off(lk);
        std::error_code ec;
        status = fs::symlink_status(g_path, ec);
        linked = fs::is_symlink(status) || (fs::is_regular_file(status) && fs::hard_link_count(g_path, ec) > 1 && !ec);
        there = plat::file_mtime(g_path, mtime);
    }
    g_linked = linked;
    if (!there) {
        if (status.type() != fs::file_type::not_found) return recover(lk, false);
        if (g_starting) g_unkept = !g_generation;
        if (left_to_writer() || (g_unkept && keep_last_good(lk))) return;
        if (g_blocked) { g_warning.clear(); ++g_generation; }
        g_blocked = false;
        g_unreadable = 0;
        g_disk.clear();
        if (!before_write && !g_dirty) {
            auto text = serialized();
            bool ok;
            { OffLock off(lk); ok = write_file(g_path, text, mtime); }
            if (ok) { g_mtime = mtime; g_disk = std::move(text); }
        }
        return;
    }
    g_unkept = false;
    if (!g_linked && !before_write && !g_blocked && g_generation && mtime == g_mtime) return;
    std::string bytes;
    json j;
    bool complete;
    {
        OffLock off(lk);
        complete = read_complete(g_path, bytes, linked);
        if (complete) j = json_file(bytes);
    }
    if (!complete) return recover(lk, false);
    g_mtime = mtime;
    if (!g_linked && !g_blocked && !g_disk.empty() && bytes == g_disk) return;
    if (!readable_settings(j)) {
        // An editor empties a file before it writes the new text: a change that waits to be written waits for that. Not
        // for good: a file that stays broken is copied and replaced like any other, or nothing would be saved anymore.
        if (!g_unreadable) g_unreadable = now;
        if (g_dirty && !g_disk.empty() && now - g_unreadable < OUTSIDE_EDIT_MS) {
            if (!g_blocked) ++g_generation;
            g_blocked = true;
            g_warning = "Saving is paused until the outside edit to settings.json is readable.";
            return;
        }
        g_disk.clear();
        g_unreadable = 0;
        if (!g_linked && left_to_writer()) return;
        bool kept = false;
        if (!g_linked) { OffLock off(lk); kept = preserve(bytes); }
        return recover(lk, kept);
    }
    g_unreadable = 0;
    g_using_defaults = false;
    std::string notice;
    {
        OffLock off(lk);
        g_recovery = recovered_copy(j);
        if (!g_recovery.empty()) notice = recovery_notice();
    }
    g_settings = std::move(j);
    const bool compatible = overlay_pending();
    std::string warning;
    if (g_linked) warning = "Changes aren't saved: settings.json is a link, or has a second name (a hard link), and Cinder only reads those.";
    else if (!compatible) warning = "Saving is paused: settings.json was edited, and a plugin with unsaved changes has an entry there that isn't {...}.";
    g_blocked = !warning.empty();
    if (!g_blocked) warning = std::move(notice);
    if (bytes != g_disk || warning != g_warning) ++g_generation;
    g_disk = std::move(bytes);
    g_warning = std::move(warning);
}

// Writes the cache out; lk holds g_mu, g_dirty is set and no write is running. g_mu is let go
// while the disk is used, so readers are never held up by it.
void write_pending(std::unique_lock<std::mutex>& lk) {
    Busy busy;
    reload_locked(lk, true);
    bool allowed = !g_blocked;
    g_dirty = false;
    g_inflight = std::move(g_pending);
    g_pending = json::object();
    g_inflight_drops = std::exchange(g_drops, {});
    std::string text = serialized();
    int64_t mtime = 0;
    bool ok;
    {
        OffLock off(lk);
        ok = allowed && write_file(g_path, text, mtime);
    }
    g_write_failed = !ok;
    if (ok) {
        g_disk = std::move(text);
        g_mtime = mtime;   // our own write is already in the cache; don't re-read it
        if (g_failures) vp_log("settings: settings.json written again, after %u failed write(s)", g_failures);
        g_failures = 0;
    } else {
        g_dirty = true;   // still not on disk: the writer tries again
        merge_under(g_pending, g_inflight);
        g_drops.merge(g_inflight_drops);
        if (g_failures++ == 0)
            vp_log("settings: cannot write settings.json; changes are kept and written when it works again (tried again "
                   "after 1 s, then less often, up to every 60 s)");
        // Disk full, folder gone, file locked: tried again after 1 s, then 2, 4, ... up to 60 s, and not every second (an
        // fsync) for as long as it fails. Changes made meanwhile are in the cache and go out with the next try; a flush
        // (exit) tries at once.
        g_next_try = std::chrono::steady_clock::now() + std::chrono::seconds(std::min(60u, 1u << std::min(g_failures - 1, 6u)));
    }
    if (!g_exiting) unsaved::tried(unsaved::kSettings, g_failures);
    g_inflight = json::object();
    g_inflight_drops.clear();
}

// The standalone test executable returns from main while its workers are still
// running. Let it join them before static destruction. Never join from DLL exit.
#ifdef CINDER_SETTINGS_TEST
std::thread test_writer, test_snapshot;
bool test_stop = false, test_hold_snapshot = false, test_completed = false;
#else
constexpr bool test_stop = false;
#endif

void writer() {
    cinder_thread_name("cinder-settings");
    std::unique_lock<std::mutex> lk(g_mu);
    for (;;) {
        const auto failing = [] { return g_dirty && g_write_failed; };
        const bool waits = failing();
        const auto due = [&] { return test_stop || (!g_writing && !g_exiting && (g_look || g_write_now || failing() != waits || (g_dirty && !waits))); };
        if (waits) g_cv->wait_until(lk, g_next_try, due);
        else g_cv->wait(lk, due);
        if (test_stop) return;
        if (g_writing || g_exiting) {
            // (a flush, an import or the exit has it now; the time of the next try may be over)
            g_cv->wait(lk, [] { return test_stop || (!g_writing && !g_exiting); });
            continue;
        }
        if (std::exchange(g_look, false)) { Busy busy; reload_locked(lk); }
        if (g_dirty && (!g_write_failed || g_write_now || std::chrono::steady_clock::now() >= g_next_try)) write_pending(lk);
        g_write_now = false;    // (what was kept just now went out with this write)
    }
}

// Writes what is not on disk yet; lk holds g_mu. Bounded: at exit on Windows the writer thread is
// already gone (ExitProcess ends the other threads before a DLL's atexit runs), and one ended
// mid-write never clears g_writing.
bool flush_locked(std::unique_lock<std::mutex>& lk, bool exiting = false) {
    if (!g_cv->wait_for(lk, std::chrono::seconds(2), [] { return !g_writing; })) {
        if (!exiting) return false;   // a live writer or restore still owns the temporary file
        g_writing = false;
        g_dirty = true;   // that write may not have finished: write the cache again
    }
    if (g_dirty) write_pending(lk);
    else if (std::exchange(g_look, false)) { Busy busy; reload_locked(lk); }   // (what a start left to the writer)
    return !g_blocked && !g_write_failed;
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
    g_exiting = true;
    flush_locked(lk, true);
}

// The writer thread, from the first moment there is something for it to do.
void start_writer_locked() {
    if (g_writer) return;
    try {
#ifdef CINDER_SETTINGS_TEST
        test_writer = std::thread(writer);
#else
        std::thread(writer).detach();
#endif
        g_writer = true;
        atexit(flush_at_exit);   // a change made just before Discord quits
    } catch (const std::system_error&) {   // no more threads: tried again with the next change
    }
}

// For whoever reads a setting, on any thread of Discord: the writer thread looks at the file, once a second at most, and
// what it finds counts from then on.
void ask_look_locked() {
    const uint64_t now = plat::now_ms();
    if (g_exiting || now - g_last_check < 1000) return;
    g_last_check = now;
    g_look = true;
    start_writer_locked();
    g_cv->notify_all();
}

const json* plugin(const char* name) {
    ask_look_locked();
    auto p = g_settings.find("plugins");
    if (p == g_settings.end() || !p->is_object()) return nullptr;
    auto it = p->find(name);
    return (it != p->end() && it->is_object()) ? &*it : nullptr;
}
} // namespace

#ifdef CINDER_SETTINGS_TEST
void cinder_hold_test_snapshot() { test_hold_snapshot = true; }
bool cinder_finish_settings_test() {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        test_stop = true;
        g_cv->notify_all();
    }
    if (test_writer.joinable()) test_writer.join();
    if (test_snapshot.joinable()) test_snapshot.join();
    return !test_hold_snapshot || test_completed;
}
#endif

void cinder_settings_init(const std::filesystem::path& path) {
    std::unique_lock<std::mutex> lk(g_mu);
    g_cv->wait(lk, [] { return !g_writing; });
    g_path = path;
    const bool first = !g_generation;
    std::error_code ec;
    const bool existing = first && fs::is_regular_file(fs::symlink_status(path, ec));
    g_starting = true;
    { Busy busy; reload_locked(lk); }
    g_starting = false;
    // Once per start, and only from a file that was read as it is: never from defaults, and not while the notice about a
    // damaged one is there, because its way back is this backup.
    if (existing && !g_blocked && g_warning.empty() && !g_disk.empty()) {
        std::thread snapshot([path, bytes = g_disk] {   // (parsed again there: quicker for this thread than a copy of all the values)
#ifdef CINDER_SETTINGS_TEST
            if (test_hold_snapshot) {
                std::unique_lock<std::mutex> wait(g_mu);
                g_cv->wait(wait, [] { return test_stop; });
            }
#endif
            if (!save_snapshot(path, for_backup(json_file(bytes)))) vp_log("settings: could not refresh the last good backup");
#ifdef CINDER_SETTINGS_TEST
            test_completed = true;
#endif
        });
#ifdef CINDER_SETTINGS_TEST
        test_snapshot = std::move(snapshot);
#else
        snapshot.detach();
#endif
    }
}

// The plugins' options, by name, and whether each is on by default. Under g_mu: Phoenix's threads read settings while
// the plugins are still being registered.
struct Known {
    bool enabled = false;
    std::map<std::string, PluginOption, std::less<>> options;
};
static std::map<std::string, Known, std::less<>> g_known;

void cinder_settings_know(const PluginDef& def) {
    Known k;
    k.enabled = def.enabledByDefault;
    for (const PluginOption& o : def.options) k.options.insert_or_assign(o.key, o);
    std::lock_guard<std::mutex> lk(g_mu);
    g_known.insert_or_assign(def.name, std::move(k));
    if (g_generation) g_generation++;   // (0: the file hasn't been read yet) what was read before may read differently now
}

static json saved_locked(const char* name, const char* key) {
    if (g_path.empty()) return nullptr;
    const json* p = plugin(name);
    if (!p) return nullptr;
    auto it = p->find(key);
    return it != p->end() ? *it : json();
}

json cinder_setting_raw(const char* name, const char* key) {
    std::lock_guard<std::mutex> lk(g_mu);
    return saved_locked(name, key);
}

json cinder_setting(const char* name, const char* key) {
    std::lock_guard<std::mutex> lk(g_mu);
    json v = saved_locked(name, key);
    if (v.is_null()) return v;
    auto k = g_known.find(std::string_view(name));
    if (k == g_known.end()) return v;
    auto o = k->second.options.find(std::string_view(key));
    if (o == k->second.options.end() || option_fits(o->second, v)) return v;
    return o->second.unreadable ? *o->second.unreadable : o->second.def;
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

// A few names at startup. Writers own the list under g_mu. Drawing threads only
// follow immutable entries published through the head, without taking the lock.
struct Blocked {
    std::string name;
    const Blocked* next;
};
static std::forward_list<Blocked> g_blocked_names;
static std::atomic<const Blocked*> g_off_plugins{nullptr};
static std::atomic<bool (*)(const std::string&)> g_kept_on{nullptr};   // cinder_plugin_block_rest

void cinder_plugin_block(const std::string& name) {
    std::lock_guard<std::mutex> lk(g_mu);
    const Blocked* head = g_off_plugins.load(std::memory_order_relaxed);
    for (auto p = head; p; p = p->next)
        if (p->name == name) return;
    g_blocked_names.push_front({name, head});
    g_off_plugins.store(&g_blocked_names.front(), std::memory_order_release);
}

void cinder_plugin_block_rest(bool (*keep)(const std::string&)) { g_kept_on = keep; }
bool cinder_plugin_blocked(const char* name) {
    if (auto keep = g_kept_on.load(std::memory_order_relaxed); keep && !keep(name)) return true;
    for (auto p = g_off_plugins.load(std::memory_order_acquire); p; p = p->next)
        if (p->name == name) return true;
    return false;
}

bool cinder_plugin_enabled(const char* name, bool def) {
    if (cinder_plugin_blocked(name)) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    const json v = saved_locked(name, "enabled");
    if (v.is_boolean()) return v.get<bool>();
    auto k = g_known.find(std::string_view(name));
    return k != g_known.end() ? k->second.enabled : def;
}

static std::map<std::string, unsigned, std::less<>> g_offs;
unsigned cinder_plugin_offs(const char* name) {
    std::lock_guard<std::mutex> lk(g_mu);
    auto n = g_offs.find(std::string_view(name));
    return n != g_offs.end() ? n->second : 0;
}

// The cache is newer than the file from here on; lk: g_mu is held.
static void changed_locked() {
    g_generation++;
    g_dirty = true;
    start_writer_locked();
    g_cv->notify_all();
}

void cinder_plugin_settings_drop(const char* name) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty() || g_linked) return;   // as in cinder_setting_set
    auto p = g_settings.find("plugins");
    if (p == g_settings.end() || !p->is_object() || !p->contains(name)) return;
    p->erase(name);
    g_pending.erase(name);
    g_inflight.erase(name);
    g_drops.insert(name);
    changed_locked();
}

bool cinder_setting_set(const char* name, const char* key, const json& value) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_path.empty()) return false;
    // (an outside edit that isn't read yet is kept: the write begins with the file as it is then)
    if (g_linked) return false;   // else it would be written when a plain file takes the link's place
    auto& plugins = g_settings["plugins"];
    if (plugins.contains(name) && !plugins[name].is_object()) return false;
    plugins[name][key] = value;   // readers see the change from here on
    g_pending[name][key] = value;
    if (value == false && std::string_view(key) == "enabled") g_offs[name]++;
    changed_locked();
    return !g_blocked && !g_write_failed;
}

bool cinder_settings_flush() {
    std::unique_lock<std::mutex> lk(g_mu);
    return flush_locked(lk);
}

std::string cinder_settings_warning() {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_path.empty()) ask_look_locked();
    return g_warning;
}

bool cinder_settings_paused() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_blocked;
}

bool cinder_settings_export(json& out) {
    std::unique_lock<std::mutex> lk(g_mu);
    if (g_path.empty() || !g_cv->wait_for(lk, std::chrono::seconds(2), [] { return !g_writing; })) return false;
    if (g_dirty) write_pending(lk);
    if (g_dirty || g_write_failed) return false;
    json settings;
    {
        Busy busy;
        const bool linked = g_linked;
        OffLock off(lk);
        std::string bytes;
        if (!read_complete(g_path, bytes, linked)) return false;
        settings = json_file(bytes);
    }
    if (!readable_settings(settings)) return false;
    out = {{"cinder", 1}, {"settings", for_backup(std::move(settings))}};
    return valid_backup(out);
}

bool cinder_settings_export_to(const fs::path& file) {
    json backup;
    if (!cinder_settings_export(backup)) return false;
    // Do not wrap live settings, the writer's temporary file or the preserved original
    // in a backup envelope. Check both names the atomic export will touch.
    fs::path settings;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        settings = g_path;
    }
    std::error_code ec;
    auto reserved = utf8(settings.filename());
    for (char& c : reserved) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    auto dir = fs::canonical(settings.has_parent_path() ? settings.parent_path() : fs::path("."), ec);
    if (ec) return false;
    auto tmp = file;
    tmp += ".tmp";
    for (const auto& candidate : {file, tmp}) {
        auto status = fs::symlink_status(candidate, ec);
        if (status.type() != fs::file_type::not_found &&
            (!fs::is_regular_file(status) || fs::hard_link_count(candidate, ec) != 1 || ec)) return false;
        auto parent = candidate.has_parent_path() ? candidate.parent_path() : fs::path(".");
        bool same_dir = fs::equivalent(parent, dir, ec);
        if (ec) return false;
        if (same_dir) {
            auto name = ascii(candidate.filename().native());
            for (char& c : name) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
            if (name == reserved || name == reserved + ".tmp" || name.starts_with(reserved + ".damaged-") ||
                name == reserved + ".last-good.json" || name == reserved + ".last-good.json.tmp")
                return false;
        }
        if (fs::exists(status) && fs::equivalent(candidate, settings, ec)) return false;
    }
    auto text = backup.dump(4);
    if (!valid_backup(json_file(text)) || !plat::write_file_atomic(file, text)) return false;
    std::string saved;
    return read_complete(file, saved) && saved == text;
}

// Development mode and "Native code (C++)" are only switched on Cinder's page: an import leaves them as they are now.
static void keep_switches(json& settings, const json& now) {
    for (const char* key : {"developmentMode", "nativeCode"}) {
        const json::json_pointer at = json::json_pointer("/plugins/Cinder") / key;
        if (now.contains(at)) settings[at] = now[at];
        else if (settings.contains(at)) settings[at.parent_pointer()].erase(key);
    }
}

bool cinder_settings_import(const json& backup) {
    if (!valid_backup(backup)) return false;
    json settings = backup["settings"];
    std::unique_lock<std::mutex> lk(g_mu);
    if (g_path.empty() || !g_cv->wait_for(lk, std::chrono::seconds(2), [] { return !g_writing; })) return false;
    Busy busy;
    reload_locked(lk, true);
    if (g_blocked) return false;
    keep_switches(settings, g_settings);
    auto text = text_of(settings, 4);
    // An explicit restore supersedes earlier edits only if the write succeeds.
    // Edits arriving during it still belong on top of the restored settings.
    auto earlier = std::move(g_pending);
    g_pending = json::object();
    auto earlier_drops = std::exchange(g_drops, {});
    int64_t mtime = 0;
    bool ok;
    {
        OffLock off(lk);
        ok = write_file(g_path, text, mtime);
    }
    if (ok) {
        g_settings = std::move(settings);
        overlay_pending();
        g_dirty = !g_pending.empty() || !g_drops.empty();
        g_disk = std::move(text);
        g_mtime = mtime;
        g_write_failed = false;
        g_failures = 0;
        unsaved::tried(unsaved::kSettings, 0);
        g_warning.clear();
        g_recovery.clear();
        g_using_defaults = false;
        ++g_generation;
    } else {
        merge_under(g_pending, earlier);
        g_drops.merge(earlier_drops);
    }
    return ok;
}

unsigned cinder_settings_generation() {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_path.empty()) ask_look_locked();
    return g_generation;
}
