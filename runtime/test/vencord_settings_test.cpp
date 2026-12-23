// Vencord's and Vesktop's own settings on Linux (core/import_vencord.cpp): found where they keep them, read only
// when asked for, never written. In a made-up home folder. Build and run with test/vencord_settings_test.sh.
#include "core/platform.h"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <unistd.h>

namespace fs = std::filesystem;
void vp_log(const char*, ...) {}
bool cinder_js_preview_vencord(const std::string&, bool) { return false; }
std::string cinder_vencord_apps();
bool cinder_read_vencord_settings(const std::string& app, std::string& text);

static int failed = 0;
static void check(const char* what, bool ok) {
    printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failed++;
}
static fs::path put(const fs::path& dir, const std::string& text, int age) {
    fs::create_directories(dir / "settings");
    const fs::path file = dir / "settings/settings.json";
    std::ofstream(file) << text;
    fs::last_write_time(file, fs::file_time_type::clock::now() - std::chrono::hours(age));
    return file;
}
static std::string read(const char* app) {
    std::string text;
    return cinder_read_vencord_settings(app, text) ? text : "(none)";
}

int main() {
    char name[] = "/tmp/cinder-vencord-test-XXXXXX";
    const fs::path home = mkdtemp(name);
    setenv("HOME", home.c_str(), 1);
    unsetenv("XDG_CONFIG_HOME");
    check("nothing there", cinder_vencord_apps().empty() && read("Vencord") == "(none)");
    fs::create_directories(home / ".config/Vencord/settings/settings.json");
    check("a folder of that name is no file", cinder_vencord_apps().empty());
    fs::remove_all(home / ".config/Vencord");

    const fs::path own = put(home / ".config/Vencord", "own", 5);
    check("Vencord's", cinder_vencord_apps() == "Vencord" && read("Vencord") == "own" && read("Vesktop") == "(none)");
    const auto before = fs::last_write_time(own);
    put(home / ".var/app/com.discordapp.Discord/config/Vencord", "flatpak", 9);
    check("the one that was changed last, of two", read("Vencord") == "own");
    put(home / ".var/app/com.discordapp.Discord/config/Vencord", "flatpak", 1);
    check("... which can be the Flatpak's", read("Vencord") == "flatpak");
    put(home / ".var/app/dev.vencord.Vesktop/config/vesktop", "vesktop flatpak", 1);
    check("Vesktop's Flatpak", cinder_vencord_apps() == "Vencord\nVesktop" && read("Vesktop") == "vesktop flatpak");
    put(home / ".config/vesktop", "vesktop", 0);
    check("Vesktop's", read("Vesktop") == "vesktop");
    check("no other name is a path", read("../Vencord") == "(none)" && read("") == "(none)");

    put(home / "elsewhere/Vencord", "elsewhere", 0);
    setenv("XDG_CONFIG_HOME", (home / "elsewhere").c_str(), 1);
    check("$XDG_CONFIG_HOME", read("Vencord") == "elsewhere");
    setenv("XDG_CONFIG_HOME", "elsewhere", 1);
    check("... only a whole path", read("Vencord") == "flatpak");
    fs::resize_file(own, 40u * 1024 * 1024);
    fs::last_write_time(own, fs::file_time_type::clock::now() + std::chrono::hours(1));
    check("one of 40 MB is not read", read("Vencord") == "(none)");
    fs::resize_file(own, 3);
    fs::last_write_time(own, before);
    check("reading changes nothing", fs::file_size(own) == 3 && fs::last_write_time(own) == before && fs::directory_entry(own.parent_path()).exists()
        && std::distance(fs::directory_iterator(own.parent_path()), fs::directory_iterator()) == 1);
    unsetenv("HOME");
    unsetenv("XDG_CONFIG_HOME");
    check("no home folder", cinder_vencord_apps().empty());
    fs::remove_all(home);
    printf("%s\n", failed ? "FAILED" : "all passed");
    return failed ? 1 : 0;
}
