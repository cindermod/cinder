// platform/linux/autostart.cpp's test: the entries that open Discord at login. This program is the Phoenix of Discord's
// own package; autostart_test.sh puts it and the package's launcher into the folder $MARK_DIR. Run: test/autostart_test.sh
#include <atomic>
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
static std::atomic<int> g_logged{0};
void vp_log(const char*, ...) { g_logged++; }

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string slurp(const std::string& p) { std::ifstream f(p); std::stringstream s; s << f.rdbuf(); return s.str(); }
static void write(const std::string& p, const std::string& text) { std::ofstream(p) << text; }
static std::string entry(const std::string& exec) {   // as Phoenix 2.0.102204 writes it
    return "[Desktop Entry]\nType=Application\nExec=" + exec + "\nHidden=false\nNoDisplay=false\nName=Discord\nIcon=discord\nX-GNOME-Autostart-enabled=true\n";
}

static std::string g_launcher;
static std::string with_cinder(const std::string& app, const std::string& args = "") {
    return "/bin/sh -c \"[ -x '" + g_launcher + "' ] && exec '" + g_launcher + "'" + args + "; exec '" + app + "'" + args + "\"";
}
// What a login runs: the entry's Exec= value, whose one quoted argument means the same to a shell.
static std::string login(const std::string& file) {
    std::string text = slurp(file), exec = text.substr(text.find("\nExec=") + 6);
    exec.resize(exec.find('\n'));
    std::string said;
    if (FILE* p = popen(exec.c_str(), "r")) {
        char b[256];
        while (fgets(b, sizeof b, p)) said += b;
        pclose(p);
    }
    return said;
}

int main() {
    const std::string config = getenv("XDG_CONFIG_HOME"), usr = std::string(getenv("MARK_DIR")) + "/usr", launcher = getenv("CINDER_LAUNCHER");
    const std::string dir = config + "/autostart", file = dir + "/discord.desktop", settings = config + "/discord/launcher_settings.toml";
    const std::string package = usr + "/share/discord/discord", other = dir + "/discord-ptb.desktop";   // (a name Phoenix has too)
    g_launcher = launcher;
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
                CHECK(slurp(file) == entry(with_cinder(app, args) + "\nX-Cinder-Exec=" + exec));
                CHECK(autostart_settle(dir, launcher) == 0);   // once
            }
        }
    }
    // Each name Phoenix has for its entry, and no other: that one is the user's own.
    for (const char* n : {"com.discord.libdiscord", "discord-ptb", "discord-canary", "discord-development"}) {
        write(dir + "/" + n + ".desktop", entry(package));
        CHECK(autostart_settle(dir, launcher) == 1);
        unlink((dir + "/" + n + ".desktop").c_str());
    }
    for (const char* n : {"mine", "discord-phoenix", "com.discordapp.Discord"}) {
        write(dir + "/" + n + ".desktop", entry(package));
        CHECK(autostart_settle(dir, launcher) == 0 && slurp(dir + "/" + n + ".desktop") == entry(package));
        unlink((dir + "/" + n + ".desktop").c_str());
    }
    // A login opens Cinder, and Discord when somebody deleted Cinder's folders. The file's mode stays.
    write(file, entry(package + " --start-minimized"));
    chmod(file.c_str(), 0600);
    CHECK(autostart_settle(dir, launcher) == 1);
    struct stat st = {};
    CHECK(stat(file.c_str(), &st) == 0 && (st.st_mode & 0777) == 0600);
    CHECK(login(file) == "cinder --start-minimized\n");
    CHECK(rename(launcher.c_str(), (launcher + ".gone").c_str()) == 0);
    CHECK(login(file) == "discord --start-minimized\n");
    CHECK(rename((launcher + ".gone").c_str(), launcher.c_str()) == 0);
    // A path that can't be quoted for both the entry and sh: the launcher alone.
    const std::string odd = std::string(getenv("MARK_DIR")) + "/it's $1";
    CHECK(symlink(launcher.c_str(), odd.c_str()) == 0);
    write(file, entry(package + " --start-minimized"));
    CHECK(autostart_settle(dir, odd) == 1);
    CHECK(slurp(file) == entry("\"" + odd + "\" --start-minimized\nX-Cinder-Exec=" + package + " --start-minimized"));
    CHECK(autostart_settle(dir, odd) == 0);
    // One that not every desktop reads right from an entry: Discord's line stays, so a login opens Discord.
    for (const char* part : {"/50%", "/a\"b", "/a\\b"}) {
        const std::string bad = std::string(getenv("MARK_DIR")) + part;
        CHECK(symlink(launcher.c_str(), bad.c_str()) == 0);
        write(file, entry(package + " --start-minimized"));
        CHECK(autostart_settle(dir, bad) == 0 && slurp(file) == entry(package + " --start-minimized"));
    }
    // Somebody changed the line after Cinder: theirs stays, also when the regular app is chosen.
    const std::string changed = entry("/bin/true\nX-Cinder-Exec=" + package);
    write(file, changed);
    CHECK(autostart_settle(dir, launcher) == 0 && slurp(file) == changed);
    write(settings, "distribution = \"app\"\n");
    CHECK(autostart_settle(dir, launcher) == 0 && slurp(file) == changed);
    write(settings, "distribution = \"phoenix\"\n");
    // A link into a folder where somebody keeps their settings.
    const std::string kept = config + "/kept";
    write(kept, entry(package));
    unlink(file.c_str());
    CHECK(symlink(kept.c_str(), file.c_str()) == 0);
    CHECK(autostart_settle(dir, launcher) == 0 && slurp(kept) == entry(package));
    CHECK(lstat(file.c_str(), &st) == 0 && S_ISLNK(st.st_mode));
    unlink(file.c_str());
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
    const std::string ours = entry(with_cinder(package) + "\nX-Cinder-Exec=" + package), theirs = entry(package);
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
    // The worker publishes the file before it logs the change. Seeing the last
    // file does not yet mean the test's log counter has been incremented.
    for (int i = 0; i < 1000 && g_logged.load() < 3; i++) usleep(20 * 1000);
    CHECK(g_logged.load() >= 3);
    printf("%d checks, %d failed\n", g_checks, g_failed);
    fflush(stdout);
    _exit(g_failed ? 1 : 0);   // (the thread waits for the next change)
}
