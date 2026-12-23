// Phoenix restarting itself (Ctrl+R) keeps Cinder.
//
// Phoenix restarts through a helper, a second copy of itself:
//   <phoenix> --phoenix-linux-relaunch <pid> <app> 0
// which waits for <pid> to exit and then starts <app> (any program, with no arguments; checked by
// running the helper). GPUI's own restart, which other code may use, spawns
//   /usr/bin/env bash -c '<wait while kill -0 "$0">; app_path="$1"; shift; "$app_path" "$@"' <pid> <app> <args...>
// Both pass Phoenix's own path as <app>. The new Phoenix inherits the environment, but not Cinder:
// cinder_linux_init (core/vpcore.cpp) took Cinder's entry out of LD_PRELOAD so that the programs
// Phoenix starts (helpers, xdg-open, the browser) never load it. So a restart came back without
// Cinder. Cinder is preloaded, so its posix_spawnp and execvp are the ones Phoenix calls (Rust's
// Command uses posix_spawnp, or fork + execvp): exactly those restarts, with this process's own
// executable as <app>, get Cinder's launcher (CINDER_LAUNCHER) as <app> instead, which starts
// Phoenix with Cinder as at launch. A web link that Phoenix hands to the desktop's opener goes past the
// plugins on the way (platform/linux/link_spawn.h). Every other call goes to libc unchanged.
//
// execvp runs in a forked child, where only async-signal-safe work is allowed: no allocation and no
// dlsym there (libc's functions are looked up once, at load).
#include <dlfcn.h>
#include <spawn.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <string>
#include "platform/linux/link_spawn.h"

namespace {

constexpr int kMaxArgs = 256;

int count(char* const argv[]) {
    int n = 0;
    while (argv[n] && n <= kMaxArgs) n++;
    return n;
}

// The index of <app> in a restart's arguments, or -1:
//   <phoenix> --phoenix-linux-relaunch <pid> <app> ...           (Phoenix's helper: 3)
//   env bash -c <script with kill -0 "$0" / app_path="$1"> <pid> <app> ...   (GPUI: 5)
int restart_app(char* const argv[]) {
    if (!argv || !argv[0]) return -1;
    int n = count(argv);
    if (n >= 4 && strcmp(argv[1], "--phoenix-linux-relaunch") == 0) return 3;
    if (n < 6) return -1;
    const char* env = strrchr(argv[0], '/');
    if (strcmp(env ? env + 1 : argv[0], "env") != 0 || strcmp(argv[1], "bash") != 0 || strcmp(argv[2], "-c") != 0)
        return -1;
    return strstr(argv[3], "kill -0 \"$0\"") && strstr(argv[3], "app_path=\"$1\"") ? 5 : -1;
}

// The launcher in place of <app> when <app> is this program; out has room for kMaxArgs + 1.
bool relaunch_args(char* const argv[], char** out) {
    int app = restart_app(argv);
    if (app < 0) return false;
    const char* launcher = getenv("CINDER_LAUNCHER");
    if (!launcher || !*launcher || access(launcher, X_OK) != 0) return false;
    char self[4096];
    ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
    if (n <= 0) return false;
    self[n] = 0;
    if (strcmp(argv[app], self) != 0) return false;   // both pass current_exe(): the resolved path
    int i = 0;
    for (; argv[i]; i++) {
        if (i >= kMaxArgs) return false;
        out[i] = i == app ? (char*)launcher : argv[i];
    }
    out[i] = nullptr;
    return true;
}

using SpawnP = int (*)(pid_t*, const char*, const posix_spawn_file_actions_t*, const posix_spawnattr_t*,
                       char* const[], char* const[]);
using ExecVP = int (*)(const char*, char* const[]);
SpawnP g_spawnp = nullptr;
ExecVP g_execvp = nullptr;

__attribute__((constructor)) void find_libc() {
    g_spawnp = (SpawnP)dlsym(RTLD_NEXT, "posix_spawnp");
    g_execvp = (ExecVP)dlsym(RTLD_NEXT, "execvp");
}

}  // namespace

extern "C" __attribute__((visibility("default"))) int posix_spawnp(
        pid_t* pid, const char* file, const posix_spawn_file_actions_t* actions, const posix_spawnattr_t* attr,
        char* const argv[], char* const envp[]) {
    SpawnP real = g_spawnp ? g_spawnp : (SpawnP)dlsym(RTLD_NEXT, "posix_spawnp");   // only before find_libc ran
    char* args[kMaxArgs + 1];
    if (relaunch_args(argv, args)) return real(pid, file, actions, attr, args, envp);
    if (int at = opener_link(argv); at > 0) {
        std::string link;
        switch (ask_opener_link(argv, at, link)) {
            case LinkAnswer::same: case LinkAnswer::refused: break;
            case LinkAnswer::cancel: {   // Phoenix would try the next opener if none started
                char* none[] = {(char*)"true", nullptr};
                return real(pid, none[0], actions, attr, none, envp);
            }
            case LinkAnswer::other: {
                char* other[4] = {argv[0], argv[1], nullptr, nullptr};
                other[at] = link.data();
                return real(pid, file, actions, attr, other, envp);
            }
        }
    }
    return real(pid, file, actions, attr, argv, envp);
}

extern "C" __attribute__((visibility("default"))) int execvp(const char* file, char* const argv[]) {
    ExecVP real = g_execvp ? g_execvp : (ExecVP)dlsym(RTLD_NEXT, "execvp");
    char* args[kMaxArgs + 1];
    if (relaunch_args(argv, args)) return real(file, args);
    return real(file, argv);
}
