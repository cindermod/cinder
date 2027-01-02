// core/settings.cpp's test, without Phoenix: the cache, the writer thread, outside edits.
// Built and run by test/settings_test.sh (Linux).
#include <algorithm>
#include <atomic>
#ifndef _WIN32
#include <csignal>
#include <sys/resource.h>
#include <unistd.h>
#endif
#ifdef __linux__
#include <dlfcn.h>
#endif
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <random>
#include <regex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <share.h>
#endif
#include "core/platform.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/unsaved.h"

nlohmann::json cinder_default_settings() {   // core/plugins.cpp: the registry's defaults
    return {{"plugins", {{"Test", {{"enabled", true}, {"name", "image"}}}}}};
}

// settings.cpp logs a write that starts failing and one that works again: kept here to count.
static std::mutex g_log_mu;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(g_log_mu);
    g_log.push_back(buf);
}
static int logged(const char* part) {
    std::lock_guard<std::mutex> lk(g_log_mu);
    int n = 0;
    for (const std::string& l : g_log) n += l.find(part) != std::string::npos;
    return n;
}
static unsigned failed_writes() {   // from the "written again, after N failed write(s)" line
    std::lock_guard<std::mutex> lk(g_log_mu);
    for (const std::string& l : g_log)
        if (size_t at = l.find("after "); l.find("written again") != std::string::npos && at != std::string::npos)
            return (unsigned)atoi(l.c_str() + at + 6);
    return 0;
}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string file_bytes(const std::filesystem::path& p) {
    std::ifstream f(p, std::ios::binary);
    // (Windows can refuse to open a file for a moment after it was replaced)
    std::error_code ec;
    for (int i = 0; !f.is_open() && i < 100 && std::filesystem::is_regular_file(p, ec); i++) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        f.clear();
        f.open(p, std::ios::binary);
    }
    return {std::istreambuf_iterator<char>(f), {}};
}
static nlohmann::json file_json(const std::filesystem::path& p) {
    return nlohmann::json::parse(file_bytes(p), nullptr, false);
}
// For what happens on a thread of its own.
template <class F> static bool soon(F done, int ms = 5000) {
    for (; ms > 0 && !done(); ms -= 10) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    return done();
}
// Another program may have a file open for a moment (a virus scanner), and then Windows doesn't delete it.
static void remove_file(const std::filesystem::path& p) {
    std::error_code ec;
    std::string why;
    int tries = 0;
    for (; std::filesystem::remove(p, ec), ec && tries < 100; tries++) {
        why = ec.message();
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    if (tries) printf("%s: %s after %d more tries: %s\n", p.filename().string().c_str(), ec ? "not deleted" : "deleted", tries, why.c_str());
    CHECK(!ec);
}
// Windows lets only some accounts make symbolic links.
static bool link_to(const std::filesystem::path& target, const std::filesystem::path& link) {
    std::error_code ec;
    std::filesystem::create_symlink(target, link, ec);
    if (ec) printf("SKIP symbolic links: %s\n", ec.message().c_str());
    return !ec;
}
// Every file that settings.cpp writes goes through fsync, so on Linux what a thread writes is counted there.
static thread_local int g_syncs = 0;
#ifdef __linux__
static std::atomic<int> g_sync_ms{0};      // a slow disk
extern "C" int fsync(int fd) {
    static const auto real = (int (*)(int))dlsym(RTLD_NEXT, "fsync");
    g_syncs++;
    std::this_thread::sleep_for(std::chrono::milliseconds(g_sync_ms));
    return real(fd);
}
#endif
// A start writes nothing itself: it can be Phoenix's main thread, before its main(). What it left to the writer thread is
// done when this returns.
static void start(const std::filesystem::path& path) {
    const int before = g_syncs;
    cinder_settings_init(path);
    CHECK(g_syncs == before);
    cinder_settings_flush();
}
static int copies(const std::filesystem::path& dir) {
    int n = 0;
    for (const auto& entry : std::filesystem::directory_iterator(dir))
        n += entry.path().filename().native().starts_with(std::filesystem::path("settings.json.damaged-").native());
    return n;
}
static double ms_since(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
}

// Each case gets a fresh process. The second recovery shares the first one's directory
// so the earlier copy must survive another broken settings file.
static void recovery(const std::filesystem::path& path, const std::string& which) {
    namespace fs = std::filesystem;
    const std::string truncated = "{\r\n  \"plugins\": {\"Test\": {\"name\": \"unfinished";
    // ("deep": correct JSON, but reading it would use up a thread's stack)
    const std::string damaged = which == "again" ? R"({"plugins":null})" : which != "deep" ? truncated :
        R"({"plugins":{"Test":{"name":)" + std::string(200000, '[') + std::string(200000, ']') + "}}}";
    std::ofstream(path, std::ios::binary) << damaged;
    const auto dir = path.parent_path();
    if (which == "blocked") {
        fs::permissions(dir, fs::perms::owner_read | fs::perms::owner_exec);
        if (std::ofstream(dir / "probe")) {
            printf("SKIP read-only recovery: this user can still create files\n");
            return;
        }
    }
    start(path);
    CHECK(cinder_setting("Test", "name") == "image");
    const auto warning = cinder_settings_warning();
    CHECK(!warning.empty());
    CHECK(warning.find("Using defaults") != std::string::npos);
    CHECK(logged("settings.json") == 1);   // said once, and without the paths that the notice has
    CHECK(warning.find(dir.filename().string()) != std::string::npos);
    CHECK(logged(dir.filename().string().c_str()) == 0);
    nlohmann::json unusable;
    CHECK(!cinder_settings_export(unusable));
    // Welcome can be the first write, before the user ever opens settings.
    const bool accepted = cinder_setting_set_bool("Cinder", "welcomeSeen", true);
    const bool flushed = cinder_settings_flush();
    if (which == "blocked") {
        CHECK(!accepted || !flushed);
        CHECK(file_bytes(path) == damaged);
        return;
    }
    CHECK(flushed);
    auto saved = file_json(path);
    CHECK(saved["plugins"]["Test"]["name"] == "image");
    CHECK(saved["plugins"]["Cinder"]["welcomeSeen"] == true);
    CHECK(cinder_settings_warning() == warning);
    bool found = false, previous = false;
    for (const auto& entry : fs::directory_iterator(dir)) {
        if (entry.path() == path || !entry.is_regular_file()) continue;
        auto bytes = file_bytes(entry.path());
        CHECK(!cinder_settings_export_to(entry.path()));
        CHECK(file_bytes(entry.path()) == bytes);
        if (bytes == damaged && warning.find(entry.path().string()) != std::string::npos) {
            found = true;   // the uninstallers know it by exactly this name
            static const std::regex name("settings\\.json\\.damaged-[0-9]{13}-([0-9]|[1-9][0-9])");
            CHECK(std::regex_match(entry.path().filename().string(), name));
        }
        if (bytes == truncated) previous = true;
    }
    CHECK(found);
    if (which == "again") CHECK(previous);
    if (which == "deep") {      // half a character, from a plugin or an old file: written, not thrown at
        CHECK(cinder_setting_set_string("Test", "name", "a\xF0\x9F b") && cinder_settings_flush());
        CHECK(file_json(path)["plugins"]["Test"]["name"] == "a\xEF\xBF\xBD b");
    }
}

static void backups(const std::filesystem::path& path) {
    using nlohmann::json;
    namespace fs = std::filesystem;
    start(path);
    CHECK(cinder_settings_warning().empty());
    CHECK(cinder_setting_set_string("Test", "name", "saved"));
    CHECK(cinder_setting_set("Other", "items", json::array({1, "two", false})));
    CHECK(cinder_settings_flush());
    json backup;
    CHECK(cinder_settings_export(backup));
    CHECK(backup["cinder"] == 1);
    CHECK(backup["settings"] == file_json(path));
    const auto dest = path.parent_path() / "backup.json";
    CHECK(cinder_settings_export_to(dest));
    CHECK(file_json(dest) == backup);
    CHECK(!cinder_settings_export_to(path));
    CHECK(!cinder_settings_export_to(path.parent_path() / "settings.json.tmp"));
    const auto alias = path.parent_path() / "alias.json";
    fs::create_hard_link(path, alias);
    CHECK(!cinder_settings_export_to(alias));
    remove_file(alias);
    if (link_to(path.filename(), alias)) {
        CHECK(!cinder_settings_export_to(alias));
        remove_file(alias);
    }
    CHECK(file_json(path) == backup["settings"]);
    CHECK(cinder_setting_set_string("Test", "name", "later"));
    CHECK(cinder_setting_set_bool("Extra", "enabled", true));
    CHECK(cinder_settings_flush());
    CHECK(cinder_settings_import(file_json(dest)));
    CHECK(cinder_settings_flush());
    CHECK(cinder_setting("Test", "name") == "saved");
    CHECK(cinder_setting("Extra", "enabled").is_null());
    CHECK(file_json(path) == backup["settings"]);
    const auto before = file_bytes(path);
    for (const auto& bad : {json::array(), json::object(), json{{"cinder", true}, {"settings", backup["settings"]}},
                            json{{"cinder", 2}, {"settings", backup["settings"]}},
                            json{{"cinder", 1}, {"settings", {{"plugins", {{"Test", 1}}}}}}, json{{"cinder", 1}, {"settings", nullptr}},
                            json{{"cinder", 1}, {"settings", {{"plugins", nullptr}}}}}) {
        CHECK(!cinder_settings_import(bad));
        CHECK(cinder_settings_flush());
        CHECK(file_bytes(path) == before);
        json after;
        CHECK(cinder_settings_export(after));
        CHECK(after == backup);
    }

    // An external edit can leave a broken file just before a valid restore.
    const std::string partial = R"({"plugins":{"Other":)";
    std::ofstream(path, std::ios::binary) << partial;
    CHECK(!cinder_settings_export_to(dest));
    CHECK(file_json(dest) == backup);
    CHECK(cinder_settings_import(backup));
    CHECK(cinder_settings_flush());
    CHECK(file_json(path) == backup["settings"]);
    bool preserved = false;
    for (const auto& entry : fs::directory_iterator(path.parent_path()))
        if (entry.path() != path && entry.is_regular_file() && file_bytes(entry.path()) == partial) preserved = true;
    CHECK(preserved);
    CHECK(cinder_settings_warning().empty());

    // Development mode and "Native code (C++)" stay as they are, and all the rest comes from the backup.
    json kept = json::object();
    for (const char* key : {"developmentMode", "nativeCode"}) {
        json theirs = backup;
        theirs["settings"]["plugins"]["Cinder"] = {{key, true}, {"toasts", false}};
        theirs["settings"]["enabledThemes"] = {"Dusk"};
        json want = theirs["settings"];
        want["plugins"]["Cinder"].erase(key);
        want["plugins"]["Cinder"].update(kept);
        CHECK(cinder_settings_import(theirs));
        CHECK(cinder_setting("Cinder", key).is_null());
        CHECK(file_json(path) == want);
        CHECK(cinder_setting_set_bool("Cinder", key, true));     // (maybe not in the file yet)
        theirs["settings"]["plugins"]["Cinder"][key] = false;
        CHECK(cinder_settings_import(theirs));
        want["plugins"]["Cinder"][key] = kept[key] = true;
        CHECK(cinder_setting_bool("Cinder", key, false));
        CHECK(file_json(path) == want);
        CHECK(cinder_settings_import(backup));                   // a file without Cinder's own settings
        want = backup["settings"];
        want["plugins"]["Cinder"] = kept;
        CHECK(file_json(path) == want);
    }
    std::ofstream(path, std::ios::binary | std::ios::trunc) << backup["settings"].dump(4);   // for "restart"
    CHECK(cinder_settings_import(backup));
    CHECK(file_json(path) == backup["settings"]);
}

static void compatible(const std::filesystem::path& path, const std::string& which) {
    namespace fs = std::filesystem;
    using nlohmann::json;
    const auto target = path.parent_path() / "synced.json";
    const std::string original = R"({"plugins":{"Test":{"name":"custom"}},"future":42})";
    if (which == "collision") {
        std::ofstream(path) << original;
        start(path);
        auto tmp = path.parent_path() / "settings.json.tmp";
        fs::create_directory(tmp);
        CHECK(cinder_setting_set_string("Test", "name", "editing"));
        CHECK(!cinder_settings_flush());
        const std::string outside = R"({"plugins":{"Test":true,"Other":{"n":9}}})";
        std::ofstream(path) << outside;
        remove_file(tmp);
        CHECK(!cinder_settings_flush());
        CHECK(!cinder_settings_warning().empty());
        CHECK(cinder_setting("Other", "n") == 9);
        CHECK(file_bytes(path) == outside);
        std::ofstream(path) << R"({"plugins":{"Test":{},"Other":{"n":10}}})";
        CHECK(cinder_settings_flush());
        CHECK(file_json(path)["plugins"]["Test"]["name"] == "editing");
        CHECK(file_json(path)["plugins"]["Other"]["n"] == 10);
        CHECK(cinder_settings_warning().empty());
        return;
    }
    if (which == "stays") {
        // Broken while a change waits for the disk. An editor's own half would be complete soon; this one never is.
        std::ofstream(path) << original;
        start(path);
        auto tmp = path.parent_path() / "settings.json.tmp";
        fs::create_directory(tmp);
        CHECK(cinder_setting_set_string("Test", "name", "editing"));
        CHECK(!cinder_settings_flush());
        const std::string cut = R"({"plugins":{"Test":)";
        std::ofstream(path) << cut;
        remove_file(tmp);
        CHECK(!cinder_settings_flush());
        CHECK(file_bytes(path) == cut && copies(path.parent_path()) == 0);
        cinder_setting_set_bool("Later", "on", true);           // kept, like every change while saving is paused
        CHECK(cinder_setting_bool("Later", "on", false));
        CHECK(soon([&] { return file_json(path).is_object(); }, 20000));    // by the writer alone
        CHECK(cinder_settings_flush());
        CHECK(file_json(path)["plugins"]["Test"]["name"] == "editing" && file_json(path)["plugins"]["Later"]["on"] == true);
        CHECK(file_json(path)["future"] == 42);
        CHECK(copies(path.parent_path()) == 1 && !cinder_settings_warning().empty());
        return;
    }
    if (which == "vanished") {
        // A half-written edit, and then the file is gone. The next half-written one gets as long as the first did.
        std::ofstream(path) << original;
        start(path);
        const std::string cut = R"({"plugins":{"Test":)";
        std::ofstream(path) << cut;
        CHECK(cinder_setting_set_string("Test", "name", "first"));
        CHECK(!cinder_settings_flush());
        CHECK(cinder_settings_paused());
        remove_file(path);
        CHECK(soon([&] { return file_json(path).is_object(); }, 20000));
        CHECK(cinder_settings_flush() && !cinder_settings_paused());
        CHECK(copies(path.parent_path()) == 0);
        std::this_thread::sleep_for(std::chrono::milliseconds(5500));       // (longer than an edit is waited for)
        std::ofstream(path) << cut;
        CHECK(cinder_setting_set_string("Test", "name", "second"));
        CHECK(!cinder_settings_flush());
        CHECK(file_bytes(path) == cut && copies(path.parent_path()) == 0);
        std::ofstream(path) << R"({"plugins":{"Test":{"n":1}}})";
        CHECK(soon([&] { return !cinder_settings_paused(); }, 20000));
        CHECK(cinder_settings_flush());
        CHECK(file_json(path)["plugins"]["Test"] == json({{"n", 1}, {"name", "second"}}));
        return;
    }
    if (which == "missing" || which == "mixed") {
        json input = json::parse(original);
        if (which == "missing") input.erase("plugins");
        else input["plugins"]["New"] = true;
        std::ofstream(path) << input;
        start(path);
        CHECK(cinder_settings_warning().empty());
        if (which == "mixed") {
            CHECK(cinder_setting("Test", "name") == "custom");
            CHECK(cinder_plugin_settings("New").is_null());
            CHECK(!cinder_setting_set_bool("New", "enabled", false));
        }
        CHECK(cinder_setting_set_bool("Cinder", "welcomeSeen", true));
        CHECK(cinder_settings_flush());
        input["plugins"]["Cinder"]["welcomeSeen"] = true;
        CHECK(file_json(path) == input);
        json exported, known = input;
        known["plugins"].erase("New");      // an import refuses a backup with an entry like that
        CHECK(cinder_settings_export(exported) && exported["settings"] == known);
        CHECK(cinder_settings_import(exported));
        CHECK(cinder_settings_warning().empty());
        return;
    }
    std::ofstream(target) << original;
    if (which == "hardlink") fs::create_hard_link(target, path);
    else if (!link_to(target.filename(), path)) return;
    start(path);
    CHECK(cinder_setting("Test", "name") == "custom");
    CHECK(cinder_settings_warning().find("only reads") != std::string::npos);
    CHECK(cinder_settings_paused());
    CHECK(!cinder_setting_set_bool("Cinder", "welcomeSeen", true));
    CHECK(!cinder_settings_flush());
    json exported;      // reading is all a backup needs
    CHECK(cinder_settings_export(exported) && exported["settings"] == json::parse(original));
    CHECK(!cinder_settings_import({{"cinder", 1}, {"settings", cinder_default_settings()}}));
    CHECK(fs::equivalent(path, target));
    CHECK(file_bytes(target) == original);
    if (which == "linked") {
        CHECK(fs::is_symlink(path));
        remove_file(path);
        CHECK(link_to("missing.json", path));
        CHECK(!cinder_setting_set_bool("Cinder", "welcomeSeen", true));
        CHECK(!cinder_settings_flush());
        CHECK(fs::is_symlink(path));
        CHECK(!fs::exists(path));
        std::ofstream(path.parent_path() / "missing.json") << R"({"plugins":{"Test":{"name":"next"}}})";
        start(path);
        CHECK(cinder_setting("Test", "name") == "next");
    }
    remove_file(path);
    std::ofstream(path) << original;
    start(path);
    CHECK(cinder_settings_warning().empty());
    CHECK(cinder_settings_flush());
    CHECK(cinder_setting("Cinder", "welcomeSeen").is_null());
    CHECK(file_bytes(path) == original);
    CHECK(file_bytes(target) == original);
}

#ifdef __linux__
// A first start, and one with a damaged file, on a slow disk: neither waits for it. "at exit": Discord ends at once, and
// settings_test.sh looks at what is left.
static void starts(const std::filesystem::path& path, const std::string& mode) {
    const std::string broken = R"({"plugins":{"Test":)";
    const bool damaged = mode.starts_with("damaged");
    if (damaged) std::ofstream(path) << broken;
    g_sync_ms = 1000;
    const auto t0 = std::chrono::steady_clock::now();
    cinder_settings_init(path);
    CHECK(cinder_setting("Test", "name") == "image" && cinder_settings_generation() > 0);
    if (mode.ends_with("at exit")) return;
    if (mode == "damaged changed") CHECK(cinder_setting_set_bool("Cinder", "welcomeSeen", true));   // before the copy is there
    CHECK(ms_since(t0) < 800 && g_syncs == 0);
    if (!damaged) {
        CHECK(soon([&] { return std::filesystem::exists(path); }));
        CHECK(file_json(path) == cinder_default_settings() && cinder_settings_warning().empty());
        // Those are the settings now: if somebody breaks the file later, they stay.
        g_sync_ms = 0;
        CHECK(cinder_settings_flush());
        std::ofstream(path) << broken;
        CHECK(soon([] { return cinder_settings_warning().starts_with("Keeping your current settings."); }));
    } else if (mode == "damaged") {
        CHECK(soon([] { return !cinder_settings_warning().empty(); }) && copies(path.parent_path()) == 1);
        CHECK(file_bytes(path) == broken);          // it stays as it is while nothing is changed
    } else {
        CHECK(soon([&] { return file_json(path).is_object(); }) && copies(path.parent_path()) == 1);
        const auto now = file_json(path);
        CHECK(now["plugins"]["Cinder"]["welcomeSeen"] == true && now["plugins"]["Test"]["name"] == "image" && now.contains("_cinderRecoveryId"));
    }
    CHECK(g_syncs == 0);
}
#endif

// These modes run in separate processes, sharing only this fixture directory.
static void snapshot(const std::filesystem::path& path, const std::string& mode) {
    namespace fs = std::filesystem;
    using nlohmann::json;
    auto good = path;
    good += ".last-good.json";
    const std::string broken = R"({"plugins":{"Test":)";
    const json saved = {{"plugins", {{"Test", {{"name", "personal"}}}}}, {"extra", 17}};
#ifndef _WIN32
    if (mode == "short") {
        // This subprocess can write only the first eight bytes of a new file.
        std::ofstream(path) << broken;
        struct rlimit limit{};
        if (getrlimit(RLIMIT_FSIZE, &limit) != 0) { CHECK(false); return; }
        limit.rlim_cur = 8;
        std::signal(SIGXFSZ, SIG_IGN);
        if (setrlimit(RLIMIT_FSIZE, &limit) != 0) { CHECK(false); return; }
        start(path);
        CHECK(!cinder_setting_set_bool("Cinder", "welcomeSeen", true));
        CHECK(!cinder_settings_flush());
        CHECK(cinder_settings_warning().find("free space") != std::string::npos);
        CHECK(file_bytes(path) == broken);
        for (const auto& entry : fs::directory_iterator(path.parent_path())) CHECK(entry.path() == path);
        return;
    }
#endif
    if (mode == "guard") {
        std::ofstream(path) << saved;
        auto other = path.parent_path() / "other.json";
        std::ofstream(other) << "unrelated";
        auto tmp = good;
        tmp += ".tmp";
        if (!link_to(other.filename(), tmp)) return;
        start(path);
        CHECK(soon([] { return logged("last good backup") == 1; }));
        CHECK(fs::is_symlink(tmp));
        CHECK(file_bytes(other) == "unrelated");
        CHECK(!fs::exists(good));
        auto writer = path;
        writer += ".tmp";
        fs::create_hard_link(other, writer);
        CHECK(!cinder_settings_import({{"cinder", 1}, {"settings", cinder_default_settings()}}));
        CHECK(file_bytes(other) == "unrelated");
        CHECK(file_json(path) == saved);
        return;
    }
    if (mode == "snapshot") {
        std::ofstream(path) << saved;
        auto left = good;       // Discord was closed while an earlier start wrote it
        left += ".tmp";
        std::ofstream(left) << "{";
        start(path);
        CHECK(cinder_settings_warning().empty());
        CHECK(soon([&] { return fs::exists(good) && !fs::exists(left); }));
        auto backup = file_json(good);
        CHECK(backup.is_object() && backup["cinder"] == 1 && backup["settings"] == saved);
        CHECK(!cinder_settings_export_to(good));
        auto tmp = good;
        tmp += ".tmp";
        CHECK(!cinder_settings_export_to(tmp));
        CHECK(!fs::exists(tmp));
        return;
    }
    if (mode == "unsafe") {
        auto other = path.parent_path() / "other.json";
        std::ofstream(other) << "unrelated";
        std::ofstream(path) << saved;
        if (!link_to(other.filename(), good)) return;
        start(path);
        CHECK(soon([] { return logged("last good backup") == 1; }));
        CHECK(fs::is_symlink(good));
        CHECK(file_bytes(other) == "unrelated");
        CHECK(cinder_setting("Test", "name") == "personal");
        return;
    }
    if (mode == "dismissed") {      // the notice goes with the copy, and the way back is kept up to date again
        std::error_code ec;
        std::vector<fs::path> found;
        for (const auto& entry : fs::directory_iterator(path.parent_path()))
            if (entry.path().filename().string().starts_with("settings.json.damaged-")) found.push_back(entry.path());
        CHECK(found.size() == 1);
        for (const auto& copy : found) fs::remove(copy, ec);
        CHECK(file_json(good)["settings"] == saved);
        const auto before = fs::last_write_time(good, ec);
        start(path);
        CHECK(cinder_settings_warning().empty());
        // (by its time: on Windows the file can't be replaced while this test has it open to read it)
        CHECK(soon([&] { const auto now = fs::last_write_time(good, ec); return !ec && now != before; }));
        CHECK(file_json(good)["settings"] != saved);
        CHECK(!file_json(good)["settings"].contains("_cinderRecoveryId"));
        CHECK(file_json(good)["settings"]["plugins"]["Cinder"]["welcomeSeen"] == true);
        return;
    }
#ifdef _WIN32
    const int named = 8;            // the copies after "named": theirs, and one of Cinder's
#else
    const int named = 7;
#endif
    if (mode == "named") {          // copies somebody made and named, with the same content: not taken for Cinder's own
        const char* theirs[] = {"mine", "24976187-0", "1700000000123-07", "1700000000123-100", "1700000000123-1.txt", "1700000000123"};
        for (const char* name : theirs) std::ofstream(path.parent_path() / (std::string("settings.json.damaged-") + name)) << broken;
#ifdef _WIN32       // half a surrogate pair: a name Windows allows, and that has no UTF-8
        for (const wchar_t* name : {L"\xD83D notes.txt", L"settings.json.damaged-\xD83D"}) {
            std::ofstream(path.parent_path() / name) << broken;
            CHECK(fs::exists(path.parent_path() / name));
        }
#endif
        std::ofstream(path) << broken;
        start(path);
        const auto warning = cinder_settings_warning();
        for (const char* name : theirs) CHECK(warning.find(std::string("damaged-") + name + ".") == std::string::npos);
        CHECK(copies(path.parent_path()) == named);
        CHECK(cinder_setting_set_bool("Cinder", "welcomeSeen", true));
        CHECK(cinder_settings_flush());
        return;
    }
    if (mode == "named again") {    // and the next start still knows the one it made
        start(path);
        CHECK(cinder_settings_warning().find("settings.json.damaged-") != std::string::npos);
        CHECK(cinder_setting_bool("Cinder", "welcomeSeen", false));
        CHECK(copies(path.parent_path()) == named);
        return;
    }
    if (mode == "gone" || mode == "gone again") {   // settings.json was deleted: the backup outlives this start and the next
        if (mode == "gone") CHECK(fs::remove(path));
        const auto backup = file_bytes(good);
        start(path);
        const auto warning = cinder_settings_warning();
        CHECK(warning.find("settings.json was gone") != std::string::npos);
        CHECK(warning.find("settings.json.damaged-") != std::string::npos && warning.find("Import") != std::string::npos);
        CHECK(cinder_setting("Test", "name") == "image");
        CHECK(copies(path.parent_path()) == 1);
        if (mode == "gone") {
            CHECK(cinder_setting_set_bool("Cinder", "welcomeSeen", true));
            CHECK(cinder_settings_flush());
        } else {
            CHECK(cinder_setting_bool("Cinder", "welcomeSeen", false));
            std::this_thread::sleep_for(std::chrono::milliseconds(300));     // (a backup is written on another thread)
        }
        CHECK(file_bytes(good) == backup);
        for (const auto& entry : fs::directory_iterator(path.parent_path()))
            if (entry.path().filename().string().starts_with("settings.json.damaged-")) {
                CHECK(file_bytes(entry.path()) == backup);
                if (mode == "gone again") {
                    CHECK(cinder_settings_import(file_json(entry.path())));
                    CHECK(cinder_setting("Test", "name") == "personal" && cinder_settings_warning().empty());
                }
            }
        return;
    }
    if (mode == "no room" || mode == "no room again") {
        // settings.json is gone, and a copy of the backup can't be made while a small file still can: nothing may be saved
        // as long as that is so, or the next start would replace the backup with the defaults.
        const json kept = {{"cinder", 1}, {"lastGood", true},
                           {"settings", {{"plugins", {{"Test", {{"name", "personal"}}}}}, {"extra", std::string(20000, 'x')}}}};
        fs::path file = fs::absolute(path);
#ifdef _WIN32
        // The names of the copies are too long here (260 characters), those of settings.json and the backup are not.
        const size_t dir = 226, have = file.parent_path().native().size();
        if (have + 2 > dir) { printf("SKIP the folder's name is too long\n"); return; }
        file = file.parent_path() / std::string(dir - have - 1, 'd') / "settings.json";
        std::error_code ec;
        fs::create_directory(file.parent_path(), ec);
#else
        struct rlimit limit{};      // (a file may have 8,000 bytes: the defaults fit)
        if (getrlimit(RLIMIT_FSIZE, &limit) != 0) { CHECK(false); return; }
        const auto all = limit.rlim_cur;
        std::signal(SIGXFSZ, SIG_IGN);
#endif
        auto last = file;
        last += ".last-good.json";
        if (mode == "no room") std::ofstream(last, std::ios::binary) << kept.dump(2) << "\n";
        const auto backup = file_bytes(last);
        CHECK(backup.size() > 20000);
#ifndef _WIN32
        limit.rlim_cur = 8000;
        if (setrlimit(RLIMIT_FSIZE, &limit) != 0) { CHECK(false); return; }
#endif
        { std::ofstream small(file.parent_path() / "small"); CHECK((bool)(small << "fits" << std::flush)); }
        start(file);
        for (int look = 0; look < 3; ++look) {
            CHECK(cinder_settings_warning().find("settings.json is gone") != std::string::npos);
            CHECK(cinder_setting("Test", "name") == "image");
            CHECK(!fs::exists(file) && copies(file.parent_path()) == 0 && file_bytes(last) == backup);
            cinder_settings_generation();       // (the file is looked at once a second, on the writer's thread)
            std::this_thread::sleep_for(std::chrono::milliseconds(1100));
        }
        CHECK(!cinder_setting_set_bool("Cinder", "welcomeSeen", true) && !cinder_settings_flush());
        CHECK(!fs::exists(file) && file_bytes(last) == backup);
#ifndef _WIN32
        if (mode == "no room") return;
        limit.rlim_cur = all;       // and once there is room, the copy is made and the change is saved
        if (setrlimit(RLIMIT_FSIZE, &limit) != 0) { CHECK(false); return; }
        CHECK(cinder_settings_flush());     // (at once, not at the next look a second later)
        const unsigned offs = cinder_plugin_offs("Test");
        CHECK(cinder_setting_set_bool("Test", "enabled", false) && cinder_settings_flush() && cinder_plugin_offs("Test") == offs + 1);
        CHECK(copies(file.parent_path()) == 1 && file_bytes(last) == backup && file_json(file).contains("_cinderRecoveryId"));
        CHECK(cinder_settings_warning().find("settings.json was gone") != std::string::npos);
#endif
        return;
    }
    if (mode == "held" || mode == "held flush" || mode == "held import") {
        // settings.json is gone, and another program (a virus scanner) has the backup: that is not "no backup".
        const json kept = {{"cinder", 1}, {"lastGood", true}, {"settings", saved}};
        std::ofstream(good, std::ios::binary) << kept.dump(2) << "\n";
        const auto backup = file_bytes(good);
#ifdef _WIN32
        FILE* held = _wfsopen(good.c_str(), L"rb", _SH_DENYRW);
        CHECK(held);
        const auto let_go = [&] { fclose(held); };
#else
        const auto let_go = [&] { fs::permissions(good, fs::perms::owner_read | fs::perms::owner_write); };
        fs::permissions(good, fs::perms::none);
        std::ifstream probe(good);
        if (probe.is_open()) { let_go(); printf("SKIP root reads every file\n"); return; }
#endif
        start(path);
        for (int look = 0; look < 3; ++look) {
            CHECK(cinder_settings_warning().find("can't be read right now") != std::string::npos);
            CHECK(cinder_setting("Test", "name") == "image");
            CHECK(!fs::exists(path) && copies(path.parent_path()) == 0);
            cinder_settings_generation();       // (the file is looked at once a second, on the writer's thread)
            std::this_thread::sleep_for(std::chrono::milliseconds(1100));
        }
        CHECK(!cinder_setting_set_bool("Cinder", "welcomeSeen", true) && !cinder_settings_flush());
        CHECK(!fs::exists(path));
        if (mode == "held") {       // the writer's next try is a minute away by now
            for (int i = 0; i < 8; ++i) CHECK(!cinder_settings_flush());
            std::this_thread::sleep_for(std::chrono::milliseconds(1500));
        }
        let_go();
        if (mode == "held flush") CHECK(cinder_settings_flush());       // both look at once
        if (mode == "held import") {
            CHECK(cinder_settings_import(kept));
            CHECK(cinder_setting("Test", "name") == "personal" && cinder_settings_warning().empty());
            CHECK(copies(path.parent_path()) == 1 && file_bytes(good) == backup && file_json(path)["extra"] == 17);
            return;
        }
        if (mode == "held") {
            std::this_thread::sleep_for(std::chrono::milliseconds(1100));
            cinder_settings_generation();       // looked at again: the copy is made, and the writer goes on without waiting
            CHECK(soon([&] { return fs::exists(path); }, 5000));
        }
        CHECK(cinder_settings_warning().find("settings.json was gone") != std::string::npos);
        CHECK(copies(path.parent_path()) == 1 && file_bytes(good) == backup);
        CHECK(cinder_settings_flush());
        CHECK(file_json(path).contains("_cinderRecoveryId") && file_json(path)["plugins"]["Cinder"]["welcomeSeen"] == true);
        return;
    }
    if (mode == "unsaved") {        // starts that save nothing: one copy is enough
        std::ofstream(path) << broken;
        start(path);
        CHECK(copies(path.parent_path()) == 1 && !cinder_settings_warning().empty());
        CHECK(file_bytes(path) == broken);
        return;
    }
    if (mode == "broken") std::ofstream(path) << broken;
    start(path);
    if (mode == "restored") {
        CHECK(cinder_settings_warning().empty());
        CHECK(cinder_setting("Test", "name") == "personal");
        CHECK(file_json(path) == saved);
        return;
    }
    const auto warning = cinder_settings_warning();
    CHECK(warning.find("settings.json.damaged-") != std::string::npos);
    CHECK(warning.find("settings.json.last-good.json") != std::string::npos);
    CHECK(warning.find("Import") != std::string::npos);
    auto backup = file_json(good);
    CHECK(backup.is_object() && backup["settings"] == saved);
    if (mode == "broken") {
        CHECK(cinder_setting_set_bool("Cinder", "welcomeSeen", true));
        CHECK(cinder_settings_flush());
        CHECK(file_json(good) == backup);
        json exported;
        CHECK(cinder_settings_export(exported));
        CHECK(!exported["settings"].contains("_cinderRecoveryId"));
        return;
    }
    CHECK(cinder_setting_bool("Cinder", "welcomeSeen", false));
    CHECK(cinder_setting_set_bool("Test", "enabled", false));
    CHECK(cinder_settings_flush());
    CHECK(cinder_settings_warning() == warning);
    CHECK(file_json(good) == backup);
    CHECK(!cinder_settings_import(json{{"cinder", 2}, {"settings", saved}}));
    CHECK(cinder_settings_warning() == warning);
    auto tmp = path;
    tmp += ".tmp";
    fs::create_directory(tmp);
    CHECK(!cinder_settings_import(backup));
    CHECK(cinder_settings_warning() == warning);
    remove_file(tmp);
    CHECK(cinder_settings_import(backup));
    CHECK(cinder_settings_warning().empty());
    CHECK(file_json(path) == saved);
    CHECK(file_json(good) == backup);
    bool preserved = false;
    for (const auto& entry : fs::directory_iterator(path.parent_path()))
        if (entry.path().filename().string().starts_with("settings.json.damaged-") &&
            file_bytes(entry.path()) == broken) preserved = true;
    CHECK(preserved);
}

// This test deletes its folder, so it is always one made here, with a name nobody else has: in the
// folder given (which has to be new or empty) or in the temporary folder.
static std::filesystem::path own_folder(const char* given) {
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path base = given ? fs::path(given) : fs::temp_directory_path(ec);
    if (!ec && given) {
        fs::create_directories(base, ec);
        if (!ec && !fs::is_empty(base, ec) && !ec) {
            fprintf(stderr, "%s is not empty: name a new or an empty folder\n", given);
            exit(2);
        }
    }
    std::random_device rd;
    char name[48];
    snprintf(name, sizeof name, "cinder-settings-test-%08x%08x", (unsigned)rd(), (unsigned)rd());
    if (ec || !fs::create_directory(base / name, ec)) {   // false: the name is taken, so not ours
        fprintf(stderr, "cannot make a folder in %s: %s\n", base.string().c_str(), ec ? ec.message().c_str() : "the name is taken");
        exit(2);
    }
    return base / name;
}

// One step of settings_test.sh. Steps share a folder, so it stays, and only one that such a step made is used: the file
// beside it says so (not in it: some steps look at everything in there).
static bool step_folder(const std::filesystem::path& dir) {
    namespace fs = std::filesystem;
    std::error_code ec;
    fs::path mark = dir;
    mark += ".settings-test";
    if (fs::create_directory(dir, ec)) return (bool)(std::ofstream(mark) << "made by settings_test");
    return !ec && fs::is_directory(fs::symlink_status(dir, ec)) && fs::is_regular_file(fs::symlink_status(mark, ec));
}

// A saved value that can't be the option's, read by native code: the cases js/cinder.js has too.
static void odd(const std::filesystem::path& path) {
    using nlohmann::json;
    std::ifstream in("test/odd_settings.json");
    const json cases = json::parse(in)["cases"];
    auto save = [&](const char* plugin, const char* key, const json& v) {
        cinder_setting_set(plugin, key, v);
        CHECK(cinder_setting_raw(plugin, key) == v);
    };
    start(path);

    // before the plugins are known: as it is saved, and the reader's own default for "enabled"
    save("Late", "o", "text");
    save("Late", "enabled", "yes");
    CHECK(cinder_setting("Late", "o") == "text");
    CHECK(cinder_plugin_enabled("Late", true) && !cinder_plugin_enabled("Late", false));

    int kinds = 0;
    for (const json& c : cases) {
        OptionType type;
        switch (c["type"].get<int>()) {
        case 0: type = OptionType::String; break;
        case 1: case 5: type = OptionType::Number; break;
        case 3: type = OptionType::Boolean; break;
        case 4: type = OptionType::Select; break;
        default: continue;   // (never registered: the plugin's own to check)
        }
        kinds++;
        PluginDef p{};
        p.name = "Kind";
        p.enabledByDefault = false;
        p.options = {{"o", type, "", "the default"}, {"safe", type, "", "the default"}, {"none", type, "", "the default"}};
        p.options[1].unreadable = json("the safe side");
        p.options[2].unreadable = json(nullptr);
        if (c.contains("options"))
            for (PluginOption& o : p.options)
                for (const json& v : c["options"]) o.choices.push_back({"", v});
        const unsigned gen = cinder_settings_generation();
        cinder_settings_know(p);   // (again under the same name: replaces the one before)
        CHECK(cinder_settings_generation() != gen);
        for (const json& v : c["fits"]) {
            for (const char* key : {"o", "safe", "none"}) { save("Kind", key, v); CHECK(cinder_setting("Kind", key) == v); }
        }
        for (const json& v : c["odd"]) {
            for (const char* key : {"o", "safe", "none", "other"}) save("Kind", key, v);
            CHECK(cinder_setting("Kind", "o") == "the default");
            CHECK(cinder_setting("Kind", "safe") == "the safe side");
            CHECK(cinder_setting("Kind", "none").is_null());
            CHECK(cinder_setting("Kind", "other") == v);   // not one of its options
            CHECK(cinder_plugin_settings("Kind")["o"] == v);
        }
        save("Kind", "o", nullptr);
        CHECK(cinder_setting("Kind", "o").is_null());   // as if never set
    }
    CHECK(kinds == 8);

    // a switch read with a default of the reader's: the option's counts
    PluginDef sw{};
    sw.name = "Switch";
    sw.options = {{"on", OptionType::Boolean, "", true}, {"hide", OptionType::Boolean, "", false}};
    sw.options[1].unreadable = json(true);
    sw.enabledByDefault = false;
    cinder_settings_know(sw);
    save("Switch", "on", "false");
    save("Switch", "hide", 0);
    CHECK(cinder_setting_bool("Switch", "on", false) && cinder_setting_bool("Switch", "hide", false));

    // "enabled": anything but true and false is the plugin's own default, whatever the reader names
    PluginDef on{};
    on.name = "On";
    on.enabledByDefault = true;
    cinder_settings_know(on);
    CHECK(!cinder_plugin_enabled("Switch", true) && cinder_plugin_enabled("On", false));   // never set
    for (const json& v : {json("true"), json("yes"), json("false"), json(1), json(0), json::array(), json::object(), json(nullptr)}) {
        save("Switch", "enabled", v);
        save("On", "enabled", v);
        CHECK(!cinder_plugin_enabled("Switch", true));
        CHECK(cinder_plugin_enabled("On", false));
    }
    for (bool v : {true, false}) {
        save("Switch", "enabled", v);
        save("On", "enabled", v);
        CHECK(cinder_plugin_enabled("Switch", !v) == v && cinder_plugin_enabled("On", !v) == v);
    }
    CHECK(cinder_settings_flush());
    CHECK(file_json(path)["plugins"]["Switch"]["on"] == "false");   // the file keeps what it had
}

void cinder_hold_test_snapshot();
bool cinder_finish_settings_test();   // ends Cinder's own threads. Nothing is written after it

static int run(int argc, char** argv) {
    namespace fs = std::filesystem;
    if (argc == 3) {
        const std::string steps[] = {"restart", "backups", "mixed", "missing", "linked", "hardlink", "collision", "stays", "vanished", "snapshot", "broken",
                                     "notice", "restored", "unsafe", "guard", "unsaved", "gone", "gone again", "no room", "no room again", "held", "held flush", "held import", "dismissed", "named", "named again", "truncated", "again", "deep", "odd",
#ifndef _WIN32
                                     "short", "blocked",   // (a full disk and a read-only folder can't be made up on Windows)
#endif
#ifdef __linux__
                                     "first", "first at exit", "damaged", "damaged changed", "damaged at exit",
#endif
        };
        if (std::find(std::begin(steps), std::end(steps), argv[2]) == std::end(steps)) {
            fprintf(stderr, "%s is not a step of this test\n", argv[2]);
            return 2;
        }
        if (!*argv[1] || !step_folder(argv[1])) {
            fprintf(stderr, "'%s' is not a folder this test made: name one that isn't there yet\n", argv[1]);
            return 2;
        }
        const fs::path dir = argv[1], path = dir / "settings.json";
        if (std::string(argv[2]) == "restart") {
            start(path);
            CHECK(cinder_setting("Test", "name") == "saved");
            CHECK(cinder_setting("Other", "items") == nlohmann::json::array({1, "two", false}));
            CHECK(cinder_setting("Extra", "enabled").is_null());
            CHECK(cinder_settings_warning().empty());
            CHECK(file_json(path) == file_json(dir / "backup.json")["settings"]);
        } else if (std::string(argv[2]) == "backups") backups(path);
        else if (std::string(argv[2]) == "odd") odd(path);
        else if (std::string mode = argv[2]; mode == "mixed" || mode == "missing" ||
                 mode == "linked" || mode == "hardlink" || mode == "collision" || mode == "stays" || mode == "vanished") compatible(path, mode);
        else if (std::string mode = argv[2]; mode == "snapshot" || mode == "broken" ||
                 mode == "notice" || mode == "restored" || mode == "unsafe" ||
                 mode == "guard" || mode == "short" || mode == "unsaved" || mode == "dismissed" ||
                 mode == "gone" || mode == "gone again" || mode == "no room" || mode == "no room again" || mode == "held" || mode == "held flush" || mode == "held import" ||
                 mode == "named" || mode == "named again") snapshot(path, mode);
        else if (std::string mode = argv[2]; mode == "truncated" || mode == "again" || mode == "deep" || mode == "blocked") recovery(path, mode);
#ifdef __linux__
        else if (std::string mode = argv[2]; mode.starts_with("first") || mode.starts_with("damaged")) starts(path, mode);
#endif
        else { fprintf(stderr, "%s is in the list of steps, but has no test\n", argv[2]); return 2; }
        printf("%s: %d checks, %d failed\n", argv[2], g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    const fs::path dir = own_folder(argc > 1 ? argv[1] : nullptr);
    const fs::path path = dir / "settings.json";

    // An ordinary sibling must survive both a successful save and a failed replacement.
    {
        const auto sibling = dir / "notes.tmp", notes = dir / "notes";
        std::ofstream(sibling) << "another file";
        CHECK(plat::write_file_atomic(notes, "new"));
        CHECK(file_bytes(notes) == "new");
        CHECK(file_bytes(sibling) == "another file");
        remove_file(notes);
        fs::create_directory(notes);
        CHECK(!plat::write_file_atomic(notes, "cannot replace a directory"));
        CHECK(fs::is_directory(notes));
        CHECK(file_bytes(sibling) == "another file");
        remove_file(notes);
        remove_file(sibling);
    }

    // first run: the defaults are written, by the writer thread
    start(path);
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "image");

    // set: the cache changes at once, the file after a flush
    CHECK(cinder_setting_set_string("Test", "name", "a"));
    CHECK(cinder_setting("Test", "name") == "a");
    CHECK(cinder_settings_flush());
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "a");
    CHECK(file_json(path)["plugins"]["Test"]["enabled"] == true);
    for (const auto& e : fs::directory_iterator(dir)) CHECK(e.path().filename().string().find(".tmp") == std::string::npos);

    // typing: one set a key never waits for the disk (a write is an fsync, ~50 ms on a busy disk)
    double worst = 0;
    auto t0 = std::chrono::steady_clock::now();
    std::string typed;
    for (int i = 0; i < 100; i++) {
        typed += (char)('a' + i % 26);
        auto t = std::chrono::steady_clock::now();
        cinder_setting_set_string("Test", "name", typed);
        worst = std::max(worst, ms_since(t));
    }
    double total = ms_since(t0);
    CHECK(cinder_setting("Test", "name") == typed);   // readers see the latest at once
    auto f0 = std::chrono::steady_clock::now();
    CHECK(cinder_settings_flush());
    double flush = ms_since(f0);
    CHECK(file_json(path)["plugins"]["Test"]["name"] == typed);
    printf("100 sets: %.2f ms in all, slowest %.3f ms; flush after them %.1f ms\n", total, worst, flush);
    CHECK(worst < 5.0);

    // an outside edit of the file is kept by the next set (whose write reads the file first)
    std::this_thread::sleep_for(std::chrono::milliseconds(20));   // a later mtime
    {
        nlohmann::json j = file_json(path);
        j["plugins"]["Other"] = {{"x", 1}};
        std::ofstream(path) << j.dump(2);
    }
    CHECK(cinder_setting_set_bool("Test", "enabled", false));
    CHECK(cinder_settings_flush());
    CHECK(cinder_setting("Other", "x") == 1);
    CHECK(file_json(path)["plugins"]["Other"]["x"] == 1);
    CHECK(file_json(path)["plugins"]["Test"]["enabled"] == false);

    // ... and with nothing left to save, a reader sees one by itself: the file is looked at once a second
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    {
        nlohmann::json j = file_json(path);
        j["plugins"]["Other"]["x"] = 3;
        std::ofstream(path) << j.dump(2);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));
    // (that read only asks: the settings' own thread looks at the file)
    for (int i = 0; i < 500 && cinder_setting("Other", "x") != 3; i++) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    CHECK(cinder_setting("Other", "x") == 3);

    // threads: setters and readers at once; the file ends with every setter's last value
    std::atomic<bool> stop{false};
    std::vector<std::thread> readers;
    for (int r = 0; r < 3; r++)
        readers.emplace_back([&] { while (!stop) { (void)cinder_setting("Test", "name"); (void)cinder_settings_generation(); } });
    std::vector<std::thread> setters;
    for (int s = 0; s < 4; s++)
        setters.emplace_back([s] {
            for (int i = 0; i <= 200; i++) cinder_setting_set_number("Test", ("k" + std::to_string(s)).c_str(), i);
        });
    for (auto& t : setters) t.join();
    stop = true;
    for (auto& t : readers) t.join();
    CHECK(cinder_settings_flush());
    auto j = file_json(path);
    for (int s = 0; s < 4; s++) CHECK(j["plugins"]["Test"]["k" + std::to_string(s)] == 200);
    CHECK(j["plugins"]["Test"]["name"] == typed);

    // a failed write is reported (by the next set and by flush), and the value stays in the cache
    remove_file(path);
    remove_file(dir);   // only an empty fixture directory
    CHECK(cinder_setting_set_string("Test", "name", "lost"));   // the last write was fine
    CHECK(!cinder_settings_flush());
    CHECK(!cinder_setting_set_string("Test", "name", "lost2"));
    CHECK(cinder_setting("Test", "name") == "lost2");
    // ... and written once the folder is back, by the writer's retry alone (no other set or flush)
    fs::create_directories(dir);
    bool retried = false;
    for (int i = 0; i < 40 && !retried; i++) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        retried = fs::exists(path) && file_json(path)["plugins"]["Test"]["name"] == "lost2";
    }
    CHECK(retried);
    CHECK(cinder_settings_flush());

    // Writes that keep failing (the folder is read-only: no temp file can be made in it, while
    // settings.json itself stays readable and editable; root would not notice). They are tried again less and less often,
    // logged once when they start failing and once when they work again, and an edit made outside
    // Discord meanwhile is read in and kept, with the change not written yet on top of it.
    {
        std::lock_guard<std::mutex> lk(g_log_mu);
        g_log.clear();
    }
#ifdef _WIN32   // (no read-only folders there: a folder takes the temp file's name instead)
    fs::create_directories(dir / "settings.json.tmp");
#else
    if (geteuid() == 0) { printf("FAIL: run this as a normal user, root can write to any folder\n"); return 1; }
    fs::permissions(dir, fs::perms::owner_read | fs::perms::owner_exec);
#endif
    static std::atomic<int> told[2];   // [failing]: core/unsaved.h's listener
    unsaved::listen([](unsaved::What what, bool now) { if (what == unsaved::kSettings) told[now]++; });
    auto failing = std::chrono::steady_clock::now();
    cinder_setting_set_string("Test", "name", "pending");
    CHECK(!unsaved::failing(unsaved::kSettings));   // a file that is held for a moment is no news
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    {
        nlohmann::json j = file_json(path);
        CHECK(j["plugins"]["Test"]["name"] == "lost2");   // not written
        j["plugins"]["Outside"] = {{"y", 2}};
        std::ofstream(path) << j.dump(2);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));   // the cache re-checks the file once a second
    CHECK(soon([] { return cinder_setting("Outside", "y") == 2; }));   // the outside edit is read in ...
    CHECK(cinder_setting("Test", "name") == "pending");    // ... under the change not written yet
    while (ms_since(failing) < 6500) std::this_thread::sleep_for(std::chrono::milliseconds(50));
    CHECK(file_json(path)["plugins"]["Outside"]["y"] == 2);   // nothing wrote over it meanwhile
    CHECK(unsaved::failing(unsaved::kSettings) && !cinder_settings_paused() && told[1] == 1 && told[0] == 0);   // the third try failed
    CHECK(cinder_settings_warning().empty());   // (that is for what a person has to do with the file)
#ifdef _WIN32
    remove_file(dir / "settings.json.tmp");
#else
    fs::permissions(dir, fs::perms::owner_all);
#endif
    CHECK(cinder_settings_flush());
    unsigned tries = failed_writes();
    printf("failing writes for 6.5 s: %u tries (1 s, 2 s, 4 s apart), %d 'cannot write' and %d 'written again' log lines\n",
           tries, logged("cannot write"), logged("written again"));
    CHECK(tries >= 2 && tries <= 4);   // at 0, 1 and 3 s (7 s is next); once a second would be 7
    CHECK(logged("cannot write") == 1);
    CHECK(logged("written again") == 1);
    CHECK(!unsaved::failing(unsaved::kSettings) && told[0] == 1);   // and over
    CHECK(logged(dir.filename().string().c_str()) == 0);   // no path: a folder can have a name in it
    CHECK(file_json(path)["plugins"]["Outside"]["y"] == 2);
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "pending");

    // A plugin's settings dropped as a whole; the others stay.
    CHECK(cinder_setting_set("Gone", "z", 1) && cinder_settings_flush());
    unsigned gen = cinder_settings_generation();
    cinder_plugin_settings_drop("Gone");
    cinder_plugin_settings_drop("Never there");
    CHECK(cinder_setting("Gone", "z").is_null() && cinder_settings_generation() == gen + 1);
    CHECK(cinder_settings_flush());
    CHECK(!file_json(path)["plugins"].contains("Gone") && file_json(path)["plugins"]["Outside"]["y"] == 2);

    // A look at the file that was asked for just now makes a new one when it is gone, so it is over before the folder goes.
    CHECK(cinder_settings_flush() && cinder_finish_settings_test());
    std::error_code ec;
    fs::remove_all(dir, ec);
    if (ec) printf("could not delete %s: %s\n", dir.string().c_str(), ec.message().c_str());
    CHECK(!ec);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}

// Says what ended it: an exception that nobody catches ends the program on Windows without a word, and what was printed
// before it but not written yet is lost.
int main(int argc, char** argv) {
    setvbuf(stdout, nullptr, _IONBF, 0);
    int result = 1;
    // The existing backup can already match. Force this start's backup to
    // finish after the assertions, as it can on a busy runner.
    if (argc == 3 && std::string(argv[2]) == "restored") cinder_hold_test_snapshot();
    try {
        result = run(argc, argv);
    } catch (const std::exception& e) {
        printf("FAIL %s: ended by an exception after %d checks, %d failed: %s\n", argc > 2 ? argv[2] : "settings_test", g_checks, g_failed, e.what());
    }
    if (!cinder_finish_settings_test() && result == 0) {
        printf("FAIL: settings snapshot did not finish before shutdown.\n");
        return 1;
    }
    return result;
}
