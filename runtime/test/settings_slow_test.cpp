// core/settings.cpp on a disk that takes its time: whoever reads or sets a setting (Discord's threads do) never uses the
// disk itself, nor waits for the thread that does. Built and run by test/settings_slow_test.sh.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>
#include "core/platform.h"
#include "core/plugins.h"
#include "core/settings.h"

namespace fs = std::filesystem;
using nlohmann::json;
json cinder_default_settings() { return {{"plugins", json::object()}}; }
void vp_log(const char*, ...) {}

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// The disk: each use takes 300 ms once settings are there, and says whether Discord's thread asked for it.
static std::atomic<int> g_slow_ms{0}, g_uses{0}, g_ours{0};
static std::thread::id g_discord;
static void used() {
    g_uses++;
    if (g_slow_ms && std::this_thread::get_id() == g_discord) g_ours++;
    std::this_thread::sleep_for(std::chrono::milliseconds(g_slow_ms));
}
namespace plat {
uint64_t now_ms() { return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
bool read_file(const fs::path& path, std::string& out) {
    used();
    std::ifstream f(path, std::ios::binary);
    if (!f) return false;
    out.assign(std::istreambuf_iterator<char>(f), {});
    return true;
}
bool file_mtime(const fs::path& path, int64_t& mtime) {
    used();
    struct stat st{};
    if (stat(path.c_str(), &st)) return false;
    mtime = (int64_t)st.st_mtim.tv_sec * 1000000000 + st.st_mtim.tv_nsec;
    return true;
}
bool write_file_atomic(const fs::path& path, const std::string& data, int64_t* mtime) {
    used();
    fs::path tmp = path;
    tmp += ".tmp";
    { std::ofstream f(tmp, std::ios::binary); if (!(f << data << std::flush)) return false; }
    if (mtime) file_mtime(tmp, *mtime);     // (of what was written: somebody may edit the new file at once)
    fs::rename(tmp, path);
    return true;
}
}  // namespace plat

static int copies(const fs::path& dir) {
    int n = 0;
    for (const auto& e : fs::directory_iterator(dir)) n += e.path().filename().string().starts_with("settings.json.damaged-");
    return n;
}

int main() {
    char made[] = "/tmp/cinder-settings-slow-test.XXXXXX";
    if (!mkdtemp(made)) return 2;
    const fs::path dir = made, path = dir / "settings.json";
    g_discord = std::this_thread::get_id();
    std::ofstream(path) << R"({"plugins":{"Test":{"name":"saved"},"Old":{"a":1}}})";
    cinder_settings_init(path);
    CHECK(cinder_setting("Test", "name") == "saved");
    std::this_thread::sleep_for(std::chrono::milliseconds(300));   // (the backup of a good start)

    g_slow_ms = 300;
    double worst = 0;
    int set = 0;
    // What Discord's threads do all the time, until done() or 15 s are over.
    auto live = [&](auto done) {
        const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(15);
        while (!done()) {
            if (std::chrono::steady_clock::now() > until) return false;
            const auto t = std::chrono::steady_clock::now();
            (void)cinder_setting("Test", "name");
            (void)cinder_settings_generation();
            (void)cinder_settings_warning();
            (void)cinder_plugin_enabled("Test", true);
            if (set >= 0) cinder_setting_set_number("Test", "n", ++set);
            worst = std::max(worst, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count());
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        return true;
    };
    int uses = g_uses;
    CHECK(live([&] { return g_uses > uses + 6; }));     // several writes, with a look at the file before each

    // no more changes, until the last one is in the file
    auto rest = [&] {
        const int last = set;
        set = -1;
        CHECK(live([&] { std::ifstream f(path); const json now = json::parse(f, nullptr, false); return now.is_object() && now["plugins"]["Test"].value("n", 0) == last; }));
        return last;
    };
    // somebody else edits the file, just before changes are made here
    const int last = rest();
    json j = json::parse(std::ifstream(path));
    j["plugins"]["Outside"] = {{"x", 1}};
    std::ofstream(path) << j;
    cinder_plugin_settings_drop("Old");                 // (the edit still has it)
    set = last;
    CHECK(live([] { return cinder_setting("Outside", "x") == 1; }));
    CHECK(cinder_plugin_settings("Old").is_null());
    // and while none are
    rest();
    j = json::parse(std::ifstream(path));
    CHECK(j["plugins"]["Outside"]["x"] == 1 && !j["plugins"].contains("Old"));
    j["plugins"]["Outside"]["x"] = 2;
    std::ofstream(path) << j;
    CHECK(live([] { return cinder_setting("Outside", "x") == 2; }));

    // a hand edit with a mistake: kept as a copy, and the settings in use stay
    std::ofstream(path) << "{\"plugins\": {,}}";
    CHECK(live([&] { return !cinder_settings_warning().empty(); }));
    CHECK(copies(dir) == 1 && cinder_setting("Outside", "x") == 2);
    // and a file that is gone comes back
    fs::remove(path);
    CHECK(live([&] { return fs::exists(path); }));

    printf("the slowest round took %.1f ms, with %d ms for each use of the disk (%d uses, %d of them by the thread that reads settings)\n", worst,
           g_slow_ms.load(), g_uses.load(), g_ours.load());
    CHECK(g_ours == 0);
    CHECK(worst < 150);
    g_slow_ms = 0;
    cinder_settings_flush();
    fs::remove_all(dir);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
