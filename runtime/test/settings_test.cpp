// core/settings.cpp's test, without Phoenix: the cache, the writer thread, outside edits.
// Built and run by test/settings_test.sh (Linux).
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include <unistd.h>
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

static nlohmann::json file_json(const std::filesystem::path& p) {
    std::ifstream f(p);
    std::stringstream s;
    s << f.rdbuf();
    return nlohmann::json::parse(s.str(), nullptr, false);
}
static double ms_since(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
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

int main(int argc, char** argv) {
    namespace fs = std::filesystem;
    const fs::path dir = own_folder(argc > 1 ? argv[1] : nullptr);
    const fs::path path = dir / "settings.json";

    // first run: the defaults are written
    cinder_settings_init(path);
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

    // Writes that keep failing (the folder is read-only: no temp file can be made in it, while
    // settings.json itself stays readable and editable; root would not notice). They are tried again less and less often,
    // logged once when they start failing and once when they work again, and an edit made outside
    // Discord meanwhile is read in and kept, with the change not written yet on top of it.
    {
        std::lock_guard<std::mutex> lk(g_log_mu);
        g_log.clear();
    }
    // Root can write to any folder: go on as nobody for this part (a container's tests often run as root).
    // glibc changes the user of every thread, the settings writer's too.
    const uid_t nobody = 65534;
    const bool root = geteuid() == 0;
    if (root) {
        bool ok = chown(dir.c_str(), nobody, (gid_t)-1) == 0;
        for (auto& e : fs::recursive_directory_iterator(dir)) ok = ok && chown(e.path().c_str(), nobody, (gid_t)-1) == 0;
        if (!ok || seteuid(nobody) != 0 || access(path.c_str(), F_OK) != 0) {
            printf("FAIL: run this as a normal user, root can write to any folder\n");
            return 1;
        }
    }
    fs::permissions(dir, fs::perms::owner_read | fs::perms::owner_exec);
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
    fs::permissions(dir, fs::perms::owner_all);
    CHECK(cinder_settings_flush());
    if (root) CHECK(seteuid(0) == 0);
    unsigned tries = failed_writes();
    printf("failing writes for 6.5 s: %u tries (1 s, 2 s, 4 s apart), %d 'cannot write' and %d 'written again' log lines\n",
           tries, logged("cannot write"), logged("written again"));
    CHECK(tries >= 2 && tries <= 4);   // at 0, 1 and 3 s (7 s is next); once a second would be 7
    CHECK(logged("cannot write") == 1);
    CHECK(logged("written again") == 1);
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

    std::error_code ec;
    fs::remove_all(dir, ec);
    if (ec) printf("could not delete %s: %s\n", dir.string().c_str(), ec.message().c_str());
    CHECK(!ec);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
