// platform/linux/autostart.cpp's test: the entries that open Discord at login. This program is the Phoenix of Discord's
// own package; autostart_test.sh puts it and the package's launcher into the folder $MARK_DIR. Run: test/autostart_test.sh
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

int autostart_settle(const std::string& dir, const std::string& launcher);
void autostart_install();
static int g_logged = 0;
void vp_log(const char*, ...) { g_logged++; }

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string slurp(const std::string& p) { std::ifstream f(p); std::stringstream s; s << f.rdbuf(); return s.str(); }
static void write(const std::string& p, const std::string& text) { std::ofstream(p) << text; }
static std::string entry(const std::string& exec) {   // as Phoenix 2.0.102204 writes it
    return "[Desktop Entry]\nType=Application\nExec=" + exec + "\nHidden=false\nNoDisplay=false\nName=Discord\nIcon=discord\nX-GNOME-Autostart-enabled=true\n";
}

int main() {
    const std::string config = getenv("XDG_CONFIG_HOME"), usr = std::string(getenv("MARK_DIR")) + "/usr", launcher = getenv("CINDER_LAUNCHER");
    const std::string dir = config + "/autostart", file = dir + "/discord.desktop", settings = config + "/discord/launcher_settings.toml";
    const std::string package = usr + "/share/discord/discord", other = dir + "/other.desktop";
    char self[4096] = {};
    CHECK(readlink("/proc/self/exe", self, sizeof self - 1) > 0);
    CHECK(autostart_settle(dir, launcher) == 0);   // no such folder
    mkdir(dir.c_str(), 0755);
    write(settings, "distribution = \"phoenix\"\n");
    for (const std::string& app : {package, usr + "/bin/discord", std::string(self)}) {
        for (const std::string args : {"", " --start-minimized"}) {
            const std::string kept = app + args;
            for (const std::string& exec : {kept, "\"" + app + "\"" + args}) {
                write(file, entry(exec));
                CHECK(autostart_settle(dir, launcher) == 1);
                CHECK(slurp(file) == entry("\"" + launcher + "\"" + args + "\nX-Cinder-Exec=" + exec));
                CHECK(autostart_settle(dir, launcher) == 0);   // once
            }
        }
    }
    // Another program's entry, and one that names no program, stay as they are.
    for (const std::string& text : {entry("/bin/true"), entry("env X=1 " + package), entry(""), std::string("[Desktop Entry]\n")}) {
        write(other, text);
        CHECK(autostart_settle(dir, launcher) == 0 && slurp(other) == text);
    }
    std::string longer = entry(package);   // more than an entry has: nothing of it gets lost
    for (int i = 0; i < 1000; i++) longer += "#\n";
    write(other, longer);
    CHECK(autostart_settle(dir, launcher) == 0 && slurp(other) == longer);
    unlink(other.c_str());
    // cinder --uninstall --force while Discord runs: the launcher is gone, so no login may be sent to it again.
    write(file, entry(package));
    CHECK(rename(launcher.c_str(), (launcher + ".gone").c_str()) == 0);
    CHECK(autostart_settle(dir, launcher) == 0 && slurp(file) == entry(package));
    CHECK(rename((launcher + ".gone").c_str(), launcher.c_str()) == 0);
    // The user goes back to the regular app: the package's launcher opens it, so the entry is Discord's again.
    write(file, entry(package + " --start-minimized"));
    CHECK(autostart_settle(dir, launcher) == 1);
    write(settings, "distribution = \"app\"\n");
    CHECK(autostart_settle(dir, launcher) == 1 && slurp(file) == entry(package + " --start-minimized"));
    CHECK(autostart_settle(dir, launcher) == 0);
    // While Discord runs: the folder comes later, the entry is written again, and the choice changes.
    write(settings, "distribution = \"phoenix\"\n");
    unlink(file.c_str());
    unlink(other.c_str());
    rmdir(dir.c_str());
    setenv("CINDER_DESKTOP_ID", "", 1);
    autostart_install();   // leaves the entries alone: no thread
    setenv("CINDER_DESKTOP_ID", "com.example.app", 1);
    autostart_install();
    const std::string ours = entry("\"" + launcher + "\"\nX-Cinder-Exec=" + package), theirs = entry(package);
    auto becomes = [&](const std::string& want) {
        for (int i = 0; i < 1000 && slurp(file) != want; i++) usleep(20 * 1000);
        return slurp(file) == want;
    };
    usleep(500 * 1000);
    mkdir(dir.c_str(), 0755);
    write(file, theirs);
    CHECK(becomes(ours));
    write(file, theirs);
    CHECK(becomes(ours));
    write(settings + ".tmp", "distribution = \"app\"\n");
    rename((settings + ".tmp").c_str(), settings.c_str());
    CHECK(becomes(theirs));
    CHECK(g_logged >= 3);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    fflush(stdout);
    _exit(g_failed ? 1 : 0);   // (the thread waits for the next change)
}
