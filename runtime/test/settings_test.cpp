// core/settings.cpp's test, without Phoenix: the cache, the writer thread, outside edits.
// Built and run by test/settings_test.sh (Linux).
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include "core/settings.h"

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
    std::stringstream s;
    s << f.rdbuf();
    return s.str();
}
static nlohmann::json file_json(const std::filesystem::path& p) {
    return nlohmann::json::parse(file_bytes(p), nullptr, false);
}
static double ms_since(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
}

// Each case gets a fresh process. The second recovery shares the first one's directory
// so the earlier copy must survive another broken settings file.
static void recovery(const std::filesystem::path& path, const std::string& which) {
    namespace fs = std::filesystem;
    const std::string truncated = "{\r\n  \"plugins\": {\"Test\": {\"name\": \"unfinished";
    const std::string damaged = which == "again" ? R"({"plugins":null})" : truncated;
    std::ofstream(path, std::ios::binary) << damaged;
    const auto dir = path.parent_path();
    if (which == "blocked") {
        fs::permissions(dir, fs::perms::owner_read | fs::perms::owner_exec);
        if (std::ofstream(dir / "probe")) {
            printf("SKIP read-only recovery: this user can still create files\n");
            return;
        }
    }
    cinder_settings_init(path);
    CHECK(cinder_setting("Test", "name") == "image");
    const auto warning = cinder_settings_warning();
    CHECK(!warning.empty());
    CHECK(warning.find("Using defaults") != std::string::npos);
    CHECK(logged(warning.c_str()) == 1);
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
        if (bytes == damaged && warning.find(entry.path().string()) != std::string::npos) found = true;
        if (bytes == truncated) previous = true;
    }
    CHECK(found);
    if (which == "again") CHECK(previous);
}

static void backups(const std::filesystem::path& path) {
    using nlohmann::json;
    namespace fs = std::filesystem;
    cinder_settings_init(path);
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
    fs::remove(alias);
    fs::create_symlink(path.filename(), alias);
    CHECK(!cinder_settings_export_to(alias));
    fs::remove(alias);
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
}

int main(int argc, char** argv) {
    namespace fs = std::filesystem;
    fs::path dir = argc > 1 ? fs::path(argv[1]) : fs::temp_directory_path() / "cinder-settings-test";
    fs::create_directories(dir);
    fs::path path = dir / "settings.json";
    if (argc == 3) {
        if (std::string(argv[2]) == "restart") {
            cinder_settings_init(path);
            CHECK(cinder_setting("Test", "name") == "saved");
            CHECK(cinder_setting("Other", "items") == nlohmann::json::array({1, "two", false}));
            CHECK(cinder_setting("Extra", "enabled").is_null());
            CHECK(cinder_settings_warning().empty());
            CHECK(file_json(path) == file_json(dir / "backup.json")["settings"]);
        } else if (std::string(argv[2]) == "backups") backups(path);
        else recovery(path, argv[2]);
        printf("%s: %d checks, %d failed\n", argv[2], g_checks, g_failed);
        return g_failed ? 1 : 0;
    }
    fs::remove(path);

    // first run: the defaults are written
    cinder_settings_init(path);
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "image");

    // set: the cache changes at once, the file after a flush
    CHECK(cinder_setting_set_string("Test", "name", "a"));
    CHECK(cinder_setting("Test", "name") == "a");
    CHECK(cinder_settings_flush());
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "a");
    CHECK(file_json(path)["plugins"]["Test"]["enabled"] == true);
    CHECK(!fs::exists(dir / "settings.json.tmp"));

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

    // an outside edit of the file is kept by the next set (which re-reads the file first)
    std::this_thread::sleep_for(std::chrono::milliseconds(20));   // a later mtime
    {
        nlohmann::json j = file_json(path);
        j["plugins"]["Other"] = {{"x", 1}};
        std::ofstream(path) << j.dump(2);
    }
    CHECK(cinder_setting_set_bool("Test", "enabled", false));
    CHECK(cinder_setting("Other", "x") == 1);
    CHECK(cinder_settings_flush());
    CHECK(file_json(path)["plugins"]["Other"]["x"] == 1);
    CHECK(file_json(path)["plugins"]["Test"]["enabled"] == false);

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
    fs::remove_all(dir);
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

    // Writes that keep failing (settings.json.tmp is a folder: the temp file cannot be made, while
    // settings.json itself stays readable and editable). They are tried again less and less often,
    // logged once when they start failing and once when they work again, and an edit made outside
    // Discord meanwhile is read in and kept, with the change not written yet on top of it.
    {
        std::lock_guard<std::mutex> lk(g_log_mu);
        g_log.clear();
    }
    fs::create_directories(dir / "settings.json.tmp");
    auto failing = std::chrono::steady_clock::now();
    cinder_setting_set_string("Test", "name", "pending");
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    {
        nlohmann::json j = file_json(path);
        CHECK(j["plugins"]["Test"]["name"] == "lost2");   // not written
        j["plugins"]["Outside"] = {{"y", 2}};
        std::ofstream(path) << j.dump(2);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));   // the cache re-checks the file once a second
    CHECK(cinder_setting("Outside", "y") == 2);            // the outside edit is read in ...
    CHECK(cinder_setting("Test", "name") == "pending");    // ... under the change not written yet
    while (ms_since(failing) < 6500) std::this_thread::sleep_for(std::chrono::milliseconds(50));
    CHECK(file_json(path)["plugins"]["Outside"]["y"] == 2);   // nothing wrote over it meanwhile
    fs::remove(dir / "settings.json.tmp");
    CHECK(cinder_settings_flush());
    unsigned tries = failed_writes();
    printf("failing writes for 6.5 s: %u tries (1 s, 2 s, 4 s apart), %d 'cannot write' and %d 'written again' log lines\n",
           tries, logged("cannot write"), logged("written again"));
    CHECK(tries >= 2 && tries <= 4);   // at 0, 1 and 3 s (7 s is next); once a second would be 7
    CHECK(logged("cannot write") == 1);
    CHECK(logged("written again") == 1);
    CHECK(file_json(path)["plugins"]["Outside"]["y"] == 2);
    CHECK(file_json(path)["plugins"]["Test"]["name"] == "pending");

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
