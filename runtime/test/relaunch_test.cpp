// platform/linux/relaunch.cpp's test: Phoenix's restart calls (its --phoenix-linux-relaunch helper,
// and GPUI's restart script), with the interposer preloaded (as libcinder.so is). Built and run by
// test/relaunch_test.sh.
#include <spawn.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

// The script in Phoenix 2.0.101686 (gpui_platform_linux's restart), byte for byte.
static const char* kScript = R"(
            while kill -0 "$0" 2>/dev/null; do
                sleep 0.1
            done
            app_path="$1"
            shift
            "$app_path" "$@"
            )";

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::string slurp(const std::string& p) {
    std::string s;
    if (FILE* f = fopen(p.c_str(), "r")) { char b[256]; size_t n; while ((n = fread(b, 1, sizeof b, f))) s.append(b, n); fclose(f); }
    return s;
}

// Starts argv with posix_spawnp (fork_exec = false) or fork + execvp; waits for it.
static void run(char* const argv[], bool fork_exec) {
    pid_t p = -1;
    if (fork_exec) {
        p = fork();
        if (p == 0) { execvp(argv[0], argv); _exit(127); }
    } else {
        posix_spawnp(&p, argv[0], nullptr, nullptr, argv, environ);
    }
    int st = 0;
    waitpid(p, &st, 0);
}

// GPUI's restart script for app.
static void restart(const char* app, bool fork_exec) {
    // The script waits until this process is gone. A child that has already ended, so it doesn't wait. (Not pid 1: in a
    // container or a sandbox that is a process of ours, and the script would wait forever.)
    const pid_t gone = fork();
    if (gone == 0) _exit(0);
    waitpid(gone, nullptr, 0);
    const std::string pid = std::to_string(gone);
    char* argv[] = {(char*)"/usr/bin/env", (char*)"bash", (char*)"-c", (char*)kScript, (char*)pid.c_str(),
                    (char*)app, (char*)"--arg", nullptr};
    run(argv, fork_exec);
}

// Phoenix's helper for app, as Phoenix 2.0.101686 starts it: <phoenix> --phoenix-linux-relaunch <pid> <app> 0.
// Here <phoenix> is this program, which records the <app> it was given (see main).
static void helper(const char* self, const char* flag, const char* app, bool fork_exec) {
    char* argv[] = {(char*)self, (char*)flag, (char*)"1", (char*)app, (char*)"0", nullptr};
    run(argv, fork_exec);
}

// The helper's arguments after <pid>, one per word, when it is started with two files to delete.
static std::string with_files(const char* self, const char* app, bool fork_exec) {
    const std::string out = std::string(getenv("MARK_DIR")) + "/all";
    unlink(out.c_str());
    char* argv[] = {(char*)self, (char*)"--phoenix-linux-relaunch", (char*)"1", (char*)app, (char*)"2", (char*)"/x/a.~old", (char*)"/x/b.~old",
                    (char*)"--args", (char*)"--start-minimized", nullptr};
    run(argv, fork_exec);
    return slurp(out);
}

static void write(const std::string& p, const char* text) {
    if (FILE* f = fopen(p.c_str(), "w")) { fputs(text, f); fclose(f); }
}

// This program as the Phoenix of Discord's own package, <dir>/discord/phoenix-2.0.1/bin/discord-phoenix (the script
// puts it there). relaunch_test.sh also makes: the build 2.0.2 beside it, the package's launcher usr/share/discord/discord
// with its launcher.conf, and usr/bin/discord, a link to that.
static int official(const std::string& dir) {
    char self[4096] = {};
    readlink("/proc/self/exe", self, sizeof self - 1);
    std::string launcher = getenv("CINDER_LAUNCHER"), root = dir + "/discord", settings = root + "/launcher_settings.toml";
    std::string next = root + "/phoenix-2.0.2/bin/discord-phoenix", package = dir + "/usr/bin/discord";
    CHECK(std::string(self) == root + "/phoenix-2.0.1/bin/discord-phoenix");
    for (bool fork_exec : {false, true}) {
        // What the helper is told to start, given <app> and an argument for it.
        auto starts = [&](const std::string& app, const char* arg = nullptr) {
            unlink((dir + "/helper").c_str());
            char* a[] = {self, (char*)"--phoenix-linux-relaunch", (char*)"1", (char*)app.c_str(), (char*)"0",
                         (char*)(arg ? "--args" : nullptr), (char*)arg, nullptr};
            run(a, fork_exec);
            return slurp(dir + "/helper");
        };
        write(settings, "channel = \"stable\"\ndistribution = \"phoenix\"\n");
        CHECK(starts(self) == launcher + "\n");
        CHECK(starts(next) == launcher + "\n");      // restart to the update
        CHECK(starts(package) == launcher + "\n");   // the same through the package's launcher
        CHECK(starts(package, "--distribution=phoenix") == launcher + "\n");
        CHECK(starts(package, "--distribution=app") == package + "\n");   // back to the regular app: not Cinder's
        CHECK(starts("/bin/true") == "/bin/true\n");
        CHECK(starts(root + "/phoenix-crash") == root + "/phoenix-crash\n");   // (no build)
        CHECK(starts(dir + "/gone") == dir + "/gone\n");
        write(settings, "distribution = \"app\"\n");   // "Switch Back": Phoenix writes this, then restarts so
        CHECK(starts(package) == package + "\n");
        CHECK(starts(next) == launcher + "\n");
        for (const char* text : {"distribution = 'phoenix'", "[x]\ndistribution = \"phoenix\"\n"}) {   // the package's launcher doesn't take these
            write(settings, text);
            CHECK(starts(package) == package + "\n");
        }
        write(settings, "distribution=\"phoenix\" # chosen\r\n[x]\n");
        CHECK(starts(package) == launcher + "\n");
        unlink(settings.c_str());   // no choice made: the package's launcher runs the regular app
        CHECK(starts(package) == package + "\n");
        // Without install-state it isn't Discord's folder: only this program itself, as anywhere else.
        rename((root + "/install-state").c_str(), (root + "/other").c_str());
        CHECK(starts(next) == next + "\n");
        CHECK(starts(self) == launcher + "\n");
        rename((root + "/other").c_str(), (root + "/install-state").c_str());
    }
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}

int main(int argc, char** argv) {
    if (argc > 3 && (strcmp(argv[1], "--phoenix-linux-relaunch") == 0 || strcmp(argv[1], "--other") == 0)) {
        FILE* f = fopen((std::string(getenv("MARK_DIR")) + "/helper").c_str(), "a");   // the helper's <app>
        fprintf(f, "%s\n", argv[3]);
        fclose(f);
        f = fopen((std::string(getenv("MARK_DIR")) + "/all").c_str(), "a");
        for (int i = 3; i < argc; i++) fprintf(f, "%s ", argv[i]);
        fclose(f);
        return 0;
    }
    if (argc > 1 && strcmp(argv[1], "--arg") == 0) {   // this program started as <app> itself
        FILE* f = fopen((std::string(getenv("MARK_DIR")) + "/app").c_str(), "a");
        fputs("app\n", f);
        fclose(f);
        return 0;
    }
    std::string dir = getenv("MARK_DIR");
    if (argc > 1 && strcmp(argv[1], "--official") == 0) return official(dir);
    char self[4096] = {};
    readlink("/proc/self/exe", self, sizeof self - 1);
    for (bool fork_exec : {false, true}) {
        unlink((dir + "/launcher").c_str());
        unlink((dir + "/app").c_str());
        restart(self, fork_exec);   // Phoenix restarting itself: the launcher runs instead
        CHECK(slurp(dir + "/launcher") == "--arg\n");
        CHECK(slurp(dir + "/app").empty());
        unlink((dir + "/launcher").c_str());
        restart("/bin/true", fork_exec);   // another program: unchanged
        CHECK(slurp(dir + "/launcher").empty());
    }
    std::string launcher = getenv("CINDER_LAUNCHER");
    for (bool fork_exec : {false, true}) {
        unlink((dir + "/helper").c_str());
        helper(self, "--phoenix-linux-relaunch", self, fork_exec);   // restarting itself: the launcher instead
        CHECK(slurp(dir + "/helper") == launcher + "\n");
        unlink((dir + "/helper").c_str());
        helper(self, "--phoenix-linux-relaunch", "/bin/true", fork_exec);   // another program: unchanged
        CHECK(slurp(dir + "/helper") == "/bin/true\n");
        unlink((dir + "/helper").c_str());
        helper(self, "--other", self, fork_exec);   // not the helper: unchanged
        CHECK(slurp(dir + "/helper") == std::string(self) + "\n");
        // The helper starts nothing when a file to delete is not in <app>'s own folders, which the launcher's aren't.
        CHECK(with_files(self, self, fork_exec) == launcher + " 0 --args --start-minimized ");
        CHECK(with_files(self, "/bin/true", fork_exec) == "/bin/true 2 /x/a.~old /x/b.~old --args --start-minimized ");
    }
    // Not the restart script: unchanged (the launcher is never run)
    char* echo[] = {(char*)"/usr/bin/env", (char*)"bash", (char*)"-c", (char*)"exit 0", (char*)"1", self, nullptr};
    pid_t p;
    posix_spawnp(&p, echo[0], nullptr, nullptr, echo, environ);
    int st;
    waitpid(p, &st, 0);
    CHECK(slurp(dir + "/launcher").empty());
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
