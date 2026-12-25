// Phoenix restarting itself (Ctrl+R) keeps Cinder.
//
// Phoenix restarts through a helper, a second copy of itself:
//   <phoenix> --phoenix-linux-relaunch <pid> <app> <n> <n files> [--args <arguments>]
// which waits for <pid> to exit, deletes the files (what an update of Phoenix in its own folder left there; else n is 0)
// and starts <app> with the arguments (seen in 2.0.102204 and by running the helper). GPUI's own restart, which other
// code may use, spawns
//   /usr/bin/env bash -c '<wait while kill -0 "$0">; app_path="$1"; shift; "$app_path" "$@"' <pid> <app> <args...>
// Both pass Phoenix's own path as <app>. The new Phoenix inherits the environment, but not Cinder:
// cinder_linux_init (core/vpcore.cpp) took Cinder's entry out of LD_PRELOAD so that the programs
// Phoenix starts (helpers, xdg-open, the browser) never load it. So a restart came back without
// Cinder. Cinder is preloaded, so its posix_spawnp and execvp are the ones Phoenix calls (Rust's
// Command uses posix_spawnp, or fork + execvp): exactly those restarts, with this process's own
// executable as <app>, get Cinder's launcher (CINDER_LAUNCHER) as <app> instead, which starts
// Phoenix with Cinder as at launch. Every other call goes to libc unchanged.
//
// The Phoenix of Discord's own package (~/.config/discord/phoenix-<version>/bin/discord-phoenix) is a new folder
// after each update, and its restart may name that new build, or the package's launcher, which runs it. Both are
// this Discord too, so they get Cinder's launcher as well, unless the launcher is to run the regular app ("Switch
// Back": Phoenix writes that choice into launcher_settings.toml first, and then restarts through the launcher).
//
// execvp runs in a forked child, where only async-signal-safe work is allowed: no allocation and no
// dlsym there (libc's functions are looked up once, at load).
#include <dlfcn.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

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

// out = dir + name, or false when that is too long.
bool join(char (&out)[4096], const char* dir, size_t len, const char* name) {
    size_t n = strlen(name);
    if (len + n >= sizeof out) return false;
    memcpy(out, dir, len);
    memcpy(out + len, name, n + 1);
    return true;
}

// The length of Discord's folder in self when this program is one of its builds,
// <folder>/phoenix-<version>/bin/discord-phoenix, else 0.
size_t official_root(const char* self) {
    const char* build = nullptr;
    for (const char* p = strstr(self, "/phoenix-"); p; p = strstr(p + 1, "/phoenix-")) build = p;
    char state[4096];
    if (!build || build[9] < '0' || build[9] > '9' || !join(state, self, (size_t)(build - self), "/install-state")) return 0;
    return access(state, F_OK) == 0 ? (size_t)(build - self) : 0;
}

// Whether the package's launcher runs Phoenix: distribution = "phoenix" in Discord's launcher_settings.toml, before any
// [table], as that launcher reads it.
bool phoenix_selected(const char* self, size_t root) {
    char buf[4096];
    if (!join(buf, self, root, "/launcher_settings.toml")) return false;
    int fd = open(buf, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return false;
    size_t n = 0;
    for (ssize_t got; n < sizeof buf - 1 && (got = read(fd, buf + n, sizeof buf - 1 - n)) > 0;) n += (size_t)got;
    close(fd);
    buf[n] = 0;
    for (const char* line = buf; line; line = strchr(line, '\n') ? strchr(line, '\n') + 1 : nullptr) {
        const char* p = line + strspn(line, " \t");
        if (*p == '[') return false;
        if (strncmp(p, "distribution", 12) != 0) continue;
        p += 12 + strspn(p + 12, " \t");
        if (*p != '=') continue;
        p += 1 + strspn(p + 1, " \t");
        return strncmp(p, "\"phoenix\"", 9) == 0;
    }
    return false;
}

// Whether path is the launcher of Discord's package: launcher.conf is beside it (/usr/bin/discord is a link to it).
bool package_launcher(const char* path) {
    int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0) return false;
    char link[64], real[4096];   // (no realpath: it may allocate)
    char* d = link + sizeof link - 1;
    *d = 0;
    for (int v = fd; v || !*d; v /= 10) *--d = (char)('0' + v % 10);
    const char dir[] = "/proc/self/fd/";
    d -= sizeof dir - 1;
    memcpy(d, dir, sizeof dir - 1);
    ssize_t n = readlink(d, real, sizeof real - 1);
    close(fd);
    if (n <= 0) return false;
    real[n] = 0;
    char conf[4096];
    const char* slash = strrchr(real, '/');
    return slash && join(conf, real, (size_t)(slash - real), "/launcher.conf") && access(conf, F_OK) == 0;
}

// Whether <app> is this same Discord although it is another file: a newer build in its folder, or its package's launcher.
bool official_app(char* const argv[], int app, const char* self) {
    size_t root = official_root(self);
    if (!root) return false;
    const char* path = argv[app];
    if (strncmp(path, self, root) == 0 && strncmp(path + root, "/phoenix-", 9) == 0 && path[root + 9] >= '0' &&
        path[root + 9] <= '9')
        return true;
    for (int i = app + 1; argv[i]; i++)
        if (strncmp(argv[i], "--distribution=", 15) == 0 && strcmp(argv[i] + 15, "phoenix") != 0) return false;
    return package_launcher(path) && phoenix_selected(self, root);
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
    if (strcmp(argv[app], self) != 0 && !official_app(argv, app, self)) return false;   // both pass current_exe(): the resolved path
    const int given = count(argv);
    int files = app == 3 && given > 4 ? atoi(argv[4]) : 0, o = 0;
    if (files < 0 || files > given - 5) files = 0;
    for (int i = 0; i < given; i++) {
        if (o >= kMaxArgs) return false;
        if (i > 4 && i <= 4 + files) continue;   // (with files outside <app>'s own folders the helper starts nothing)
        out[o++] = i == app ? (char*)launcher : files && i == 4 ? (char*)"0" : argv[i];
    }
    out[o] = nullptr;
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

// Whether that program is this Discord: this executable, or what official_app takes for it (autostart.cpp).
bool starts_this_discord(const char* path) {
    char self[4096];
    const ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
    if (n <= 0) return false;
    self[n] = 0;
    char* const argv[] = {(char*)path, nullptr};
    return strcmp(path, self) == 0 || official_app(argv, 0, self);
}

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
