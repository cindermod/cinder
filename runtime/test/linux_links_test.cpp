// Linux test: links_install (platform/linux/os.cpp). While Discord runs, Cinder's discord:// handler goes back over the one
// Discord writes, with the icon the launcher names; with `cinder --links off` or --desktop-id none Discord's stays.
// Run: runtime/test/linux_links_test.sh (Linux only).
#include <unistd.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>

void links_install();
void vp_log(const char*, ...) {}

static std::string read(const std::string& path) {
    std::stringstream s;
    s << std::ifstream(path).rdbuf();
    return s.str();
}

int main(int argc, char** argv) {
    if (argc < 3) return 2;
    const std::string dir = argv[1], how = argv[2], path = dir + "/applications/org.example.App.url-handler.desktop";
    const std::string theirs = "[Desktop Entry]\nExec=/opt/discord %u\n";
    setenv("CINDER_LAUNCHER", (dir + "/bin/cinder").c_str(), 1);
    setenv("CINDER_DESKTOP_ID", how == "none" ? "" : "org.example.App", 1);
    setenv("CINDER_DESKTOP_ICON", "an.icon", 1);
    setenv("CINDER_LINKS", how == "on" ? "on" : "off", 1);
    std::ofstream(path) << theirs;
    links_install();
    bool ours = false;
    for (int i = 0; i < (how == "on" ? 500 : 50) && !ours; i++) {
        usleep(10 * 1000);
        const std::string now = read(path);
        const std::string quote = dir.find(' ') == std::string::npos ? "" : "\"";   // (only where it has to be)
        ours = now.find("\nExec=" + quote + dir + "/bin/cinder" + quote + " %u\n") != std::string::npos && now.find("\nIcon=an.icon\n") != std::string::npos;
    }
    const bool ok = how == "on" ? ours : read(path) == theirs;
    printf("%s  links %s: %s\n", ok ? "ok  " : "FAIL", how.c_str(), how == "on" ? "Cinder's handler is back" : "Discord's handler stays");
    return !ok;
}
