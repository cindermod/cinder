// core/settings.cpp's test, without Phoenix: the cache, the writer thread, outside edits.
// Built and run by test/settings_test.sh (Linux).
#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <thread>
#include <vector>
#include "core/settings.h"

nlohmann::json cinder_default_settings() {   // core/plugins.cpp: the registry's defaults
    return {{"plugins", {{"Test", {{"enabled", true}, {"name", "image"}}}}}};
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

int main(int argc, char** argv) {
    namespace fs = std::filesystem;
    fs::path dir = argc > 1 ? fs::path(argv[1]) : fs::temp_directory_path() / "cinder-settings-test";
    fs::create_directories(dir);
    fs::path path = dir / "settings.json";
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

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
