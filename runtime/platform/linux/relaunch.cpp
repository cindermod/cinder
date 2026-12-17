// Phoenix restarting itself (Ctrl+R, and after an update) keeps Cinder.
//
// GPUI's Linux restart spawns
//   /usr/bin/env bash -c '<wait while kill -0 "$0">; app_path="$1"; shift; "$app_path" "$@"' <pid> <app> <args...>
// with Phoenix's own path as <app>. The new Phoenix inherits the environment, but not Cinder:
// cinder_linux_init (core/vpcore.cpp) took Cinder's entry out of LD_PRELOAD so that the programs
// Phoenix starts (helpers, xdg-open, the browser) never load it. So the restart came back without
// Cinder. Cinder is preloaded, so its posix_spawnp and execvp are the ones Phoenix calls (Rust's
// Command uses posix_spawnp, or fork + execvp): exactly that restart, with this process's own
// executable as <app>, gets Cinder's launcher (CINDER_LAUNCHER) as <app> instead, which starts
// Phoenix with Cinder as at launch. Every other call goes to libc unchanged.
//
// execvp runs in a forked child, where only async-signal-safe work is allowed: no allocation and no
// dlsym there (libc's functions are looked up once, at load).
#include <dlfcn.h>
#include <spawn.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

namespace {

constexpr int kMaxArgs = 256;

// The restart script's argument list: argv = env, bash, -c, script, pid, app, args...
bool is_restart(char* const argv[]) {
    if (!argv || !argv[0] || !argv[1] || !argv[2] || !argv[3] || !argv[4] || !argv[5]) return false;
    const char* env = strrchr(argv[0], '/');
    if (strcmp(env ? env + 1 : argv[0], "env") != 0 || strcmp(argv[1], "bash") != 0 || strcmp(argv[2], "-c") != 0)
        return false;
    return strstr(argv[3], "kill -0 \"$0\"") && strstr(argv[3], "app_path=\"$1\"");
}

// The launcher in place of <app> when <app> is this program; out has room for kMaxArgs + 1.
bool relaunch_args(char* const argv[], char** out) {
    if (!is_restart(argv)) return false;
    const char* launcher = getenv("CINDER_LAUNCHER");
    if (!launcher || !*launcher || access(launcher, X_OK) != 0) return false;
    char self[4096];
    ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
    if (n <= 0) return false;
    self[n] = 0;
    if (strcmp(argv[5], self) != 0) return false;   // GPUI passes current_exe(): the resolved path
    int i = 0;
    for (; argv[i]; i++) {
        if (i >= kMaxArgs) return false;
        out[i] = i == 5 ? (char*)launcher : argv[i];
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
    return real(pid, file, actions, attr, argv, envp);
}

extern "C" __attribute__((visibility("default"))) int execvp(const char* file, char* const argv[]) {
    ExecVP real = g_execvp ? g_execvp : (ExecVP)dlsym(RTLD_NEXT, "execvp");
    char* args[kMaxArgs + 1];
    if (relaunch_args(argv, args)) return real(file, args);
    return real(file, argv);
}
