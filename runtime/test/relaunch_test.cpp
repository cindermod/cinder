// platform/linux/relaunch.cpp's test: GPUI's restart call, as Phoenix makes it, with the interposer
// preloaded (as libcinder.so is). Built and run by test/relaunch_test.sh.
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

// Runs the restart for app with posix_spawnp (fork = false) or fork + execvp; waits for it.
static void restart(const char* app, bool fork_exec) {
    std::string pid = "1";   // init: `kill -0 1` fails for us, so the script does not wait
    char* argv[] = {(char*)"/usr/bin/env", (char*)"bash", (char*)"-c", (char*)kScript, (char*)pid.c_str(),
                    (char*)app, (char*)"--arg", nullptr};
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

int main(int argc, char** argv) {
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
