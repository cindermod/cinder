// The discord:// entry of the desktop (platform/linux/os.cpp's links_install) in a made-up folder: put back when
// Discord changes it, never replaced by half a file, and left alone when another program insists on it.
//   sh test/url_handler_test.sh   (from runtime/; Linux)
#include <sys/stat.h>
#include <unistd.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

void links_install();
static std::atomic<int> g_given_up{0}, g_not_written{0};
void vp_log(const char* fmt, ...) {
    if (std::string(fmt).find("keeps changing") != std::string::npos) g_given_up++;
    if (std::string(fmt).find("could not write") != std::string::npos) g_not_written++;
}

namespace fs = std::filesystem;
static int g_fail = 0;
static void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) g_fail++;
}
static fs::path g_entry;
static std::string text() {
    std::stringstream s;
    s << std::ifstream(g_entry).rdbuf();
    return s.str();
}
static bool cinders() { return text().find("X-Cinder=true\n") != std::string::npos; }
static void discord_writes() {
    std::ofstream(g_entry.string() + ".new") << "[Desktop Entry]\nExec=/opt/other\n";
    fs::rename(g_entry.string() + ".new", g_entry);
}
template <class F> static bool soon(F&& f) {   // within 10 s
    for (int i = 0; i < 1000; i++) { if (f()) return true; usleep(10 * 1000); }
    return false;
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const fs::path dir = argv[1], apps = dir / "applications", launcher = dir / "cinder", half = "/dev/full";
    fs::create_directories(apps);
    std::ofstream(launcher) << "#!/bin/sh\n";
    chmod(launcher.c_str(), 0700);
    setenv("XDG_DATA_HOME", dir.c_str(), 1);
    setenv("CINDER_LAUNCHER", launcher.c_str(), 1);
    setenv("CINDER_DESKTOP_ID", "org.example.madeup", 1);
    setenv("PATH", dir.c_str(), 1);   // no update-desktop-database
    g_entry = apps / "org.example.madeup.url-handler.desktop";

    // No room on the disk: the entry that is there stays whole.
    discord_writes();
    const std::string before = text();
    fs::create_symlink(half, g_entry.string() + ".cinder");
    links_install();
    check(soon([] { return g_not_written > 0; }) && text() == before, "a full disk leaves the entry as it was");
    check(!fs::exists(fs::symlink_status(g_entry.string() + ".cinder")), "and no half file beside it");

    // Discord writes it at its start (the folder is watched once links_install's thread is that far).
    check(soon([] { discord_writes(); return soon([] { return cinders(); }); }), "put back when Discord changed it");
    check(text().find("\nExec=" + launcher.string() + " %u\n") != std::string::npos, "letters outside ASCII in the path are no reason for quotes, which xdg-open can't take");

    // Another program that puts its own back each time.
    int times = 1;
    for (; times < 20 && !g_given_up; times++) {
        discord_writes();
        if (!soon([] { return cinders() || g_given_up; })) break;
    }
    usleep(100 * 1000);
    check(g_given_up == 1 && times <= 7, "given up after a few times");
    discord_writes();
    usleep(700 * 1000);
    check(!cinders(), "the other program keeps it then");

    printf(g_fail ? "%d FAILED\n" : "all passed\n", g_fail);
    return g_fail ? 1 : 0;
}
