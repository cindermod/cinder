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
    // A process that is gone, so the script does not wait. (Not pid 1: root may signal it, and the
    // script then waits for init to end.)
    pid_t gone = fork();
    if (gone == 0) _exit(0);
    waitpid(gone, nullptr, 0);
    std::string pid = std::to_string(gone);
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

int main(int argc, char** argv) {
    if (argc > 3 && (strcmp(argv[1], "--phoenix-linux-relaunch") == 0 || strcmp(argv[1], "--other") == 0)) {
        FILE* f = fopen((std::string(getenv("MARK_DIR")) + "/helper").c_str(), "a");   // the helper's <app>
        fprintf(f, "%s\n", argv[3]);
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
    }
    // Not the restart script: unchanged (the launcher is never run)
    char* echo[] = {(char*)"/usr/bin/env", (char*)"bash", (char*)"-c", (char*)"exit 0", (char*)"1", self, nullptr};
    pid_t p;
    posix_spawnp(&p, echo[0], nullptr, nullptr, echo, environ);
    int st;
    waitpid(p, &st, 0);
    CHECK(slurp(dir + "/launcher").empty());
    // Links (platform/linux/link_spawn.h): test/relaunch_links.cpp answers for the plugins, by the link.
    auto opened = [&dir](std::initializer_list<const char*> args, bool fork_exec = false) {
        char* a[6] = {};
        int n = 0;
        for (const char* s : args) a[n++] = (char*)s;
        unlink((dir + "/opened").c_str());
        run(a, fork_exec);
        return slurp(dir + "/opened");
    };
    CHECK(opened({"xdg-open", "https://example.com/a?b"}) == "xdg-open https://example.com/a?b\n");
    CHECK(opened({"xdg-open", "https://spotify.test/x"}) == "xdg-open spotify:x\n");
    CHECK(opened({"gio", "open", "HTTPS://spotify.test/x"}) == "gio open spotify:x\n");
    CHECK(opened({(dir + "/xdg-open").c_str(), "http://spotify.test/x"}) == "xdg-open spotify:x\n");
    CHECK(opened({"xdg-open", "https://stop.test/"}).empty() && opened({"gio", "open", "https://stop.test/"}).empty());
    CHECK(opened({"xdg-open", "https://bad.test/"}) == "xdg-open https://bad.test/\n");   // file:, --help: not allowed
    CHECK(opened({"xdg-open", "https://worse.test/"}) == "xdg-open https://worse.test/\n");
    // Not a link, not an opener, not an opener's only argument: nobody is asked.
    CHECK(opened({"xdg-open", "/tmp/spotify.test"}) == "xdg-open /tmp/spotify.test\n");
    CHECK(opened({"firefox", "https://spotify.test/x"}) == "firefox https://spotify.test/x\n");
    CHECK(opened({"gio", "info", "https://spotify.test/x"}) == "gio info https://spotify.test/x\n");
    CHECK(opened({"xdg-open", "https://spotify.test/x", "more"}) == "xdg-open https://spotify.test/x more\n");
    CHECK(opened({"xdg-open", "https://spotify.test/x"}, true) == "xdg-open https://spotify.test/x\n");   // a forked child can't ask
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
