// "Open Discord" at login keeps Cinder.
//
// With that setting on, Phoenix writes $XDG_CONFIG_HOME/autostart/<name>.desktop again at every start, with Exec= its own
// program, or the launcher of Discord's own package (/usr/share/discord/discord). So a login would open Discord without
// Cinder. While Cinder runs, that entry's program is Cinder's launcher (CINDER_LAUNCHER) with the same arguments, and
// Phoenix's line stays beside it as X-Cinder-Exec=. It comes back with --uninstall (patcher/linux.py restore_autostart),
// and once the package's launcher is to run the regular app (relaunch.cpp starts_this_discord).
// Nothing happens without the launcher, or when Cinder leaves the menu entries alone (--desktop-id none).
#include <dirent.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <unistd.h>
#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <string>
#include <thread>
#include <vector>

#include "core/log.h"

bool starts_this_discord(const char* path);   // relaunch.cpp

namespace {

const char kExec[] = "Exec=", kKept[] = "X-Cinder-Exec=";
constexpr size_t kMaxLines = 1000;   // (a longer file is no entry of Discord's: left alone)

// The program an Exec= value starts, and what follows it.
std::string program(const std::string& exec, std::string* rest = nullptr) {
    const bool quoted = exec[0] == '"';
    size_t end = exec.find(quoted ? '"' : ' ', 1);
    if (end == std::string::npos) end = exec.size();
    if (rest) *rest = exec.substr(std::min(end + quoted, exec.size()));
    return exec.substr(quoted, end - quoted);
}

// One entry. True when it was changed.
bool settle(const std::string& path, const std::string& launcher) {
    std::vector<std::string> lines;
    std::string exec, kept;
    FILE* f = fopen(path.c_str(), "r");
    if (!f) return false;
    char* line = nullptr;
    size_t cap = 0;
    for (ssize_t n; lines.size() <= kMaxLines && (n = getline(&line, &cap, f)) > 0;) {
        std::string l(line, (size_t)n - (line[n - 1] == '\n'));
        if (l.rfind(kExec, 0) == 0 && exec.empty()) exec = l.substr(strlen(kExec));
        if (l.rfind(kKept, 0) == 0) { kept = l.substr(strlen(kKept)); continue; }
        lines.push_back(l);
    }
    free(line);
    fclose(f);
    if (exec.empty() || lines.size() > kMaxLines) return false;
    std::string want, rest;
    if (kept.empty()) {
        if (access(launcher.c_str(), X_OK) != 0) return false;   // uninstalled while Discord runs (--force)
        if (!starts_this_discord(program(exec, &rest).c_str())) return false;   // another program, or the regular app
        want = "\"" + launcher + "\"" + rest + "\n" + kKept + exec;
    } else {
        if (program(exec) != launcher || starts_this_discord(program(kept).c_str())) return false;
        want = kept;
    }
    const std::string tmp = path + ".cinder";
    if (!(f = fopen(tmp.c_str(), "w"))) return false;
    bool done = false, ok = true;
    for (const std::string& l : lines) {
        const bool here = !done && l.rfind(kExec, 0) == 0;
        ok = fprintf(f, "%s%s\n", here ? kExec : "", here ? want.c_str() : l.c_str()) > 0 && ok;
        done |= here;
    }
    ok = fclose(f) == 0 && ok;
    if (ok && rename(tmp.c_str(), path.c_str()) == 0) return true;
    unlink(tmp.c_str());
    return false;
}

}  // namespace

// Every entry in the folder; how many were changed.
int autostart_settle(const std::string& dir, const std::string& launcher) {
    std::vector<std::string> names;
    if (DIR* d = opendir(dir.c_str())) {
        while (dirent* e = readdir(d)) {
            std::string n = e->d_name;
            if (n.size() > 8 && n.compare(n.size() - 8, 8, ".desktop") == 0) names.push_back(n);
        }
        closedir(d);
    }
    int changed = 0;
    for (const std::string& n : names) changed += settle(dir + "/" + n, launcher);
    return changed;
}

void autostart_install() {
    const char *l = getenv("CINDER_LAUNCHER"), *id = getenv("CINDER_DESKTOP_ID"), *x = getenv("XDG_CONFIG_HOME"), *h = getenv("HOME");
    if (!l || !*l || access(l, X_OK) != 0 || (id && !*id) || ((!x || !*x) && !h)) return;
    const std::string launcher = l, config = x && *x ? std::string(x) : std::string(h) + "/.config";
    std::thread([launcher, config] {
        const std::string dir = config + "/autostart";
        const int fd = inotify_init1(IN_CLOEXEC);
        if (fd < 0) return;
        // (the folder may come with the first entry, and Discord's own folder has the choice between its two apps)
        inotify_add_watch(fd, config.c_str(), IN_CREATE | IN_MOVED_TO | IN_ONLYDIR);
        for (const char* d : {"discord", "discordptb", "discordcanary"})
            inotify_add_watch(fd, (config + "/" + d).c_str(), IN_MOVED_TO | IN_CLOSE_WRITE | IN_ONLYDIR);
        alignas(inotify_event) char buf[4096];
        for (bool look = true;;) {
            if (look) {
                usleep(200 * 1000);   // (what writes the entry may not have finished)
                inotify_add_watch(fd, dir.c_str(), IN_CLOSE_WRITE | IN_MOVED_TO | IN_ONLYDIR);
                if (autostart_settle(dir, launcher)) vp_log("autostart: Discord's entry for the login changed (%s)", launcher.c_str());
            }
            const ssize_t n = read(fd, buf, sizeof buf);
            if (n <= 0 && errno != EINTR) return;
            look = false;
            for (const char* p = buf; p < buf + n; p += sizeof(inotify_event) + ((const inotify_event*)p)->len) {
                const auto* ev = (const inotify_event*)p;
                const std::string name = ev->len ? ev->name : "";
                look |= name == "autostart" || name == "launcher_settings.toml" ||
                        (name.size() > 8 && name.compare(name.size() - 8, 8, ".desktop") == 0);
            }
        }
    }).detach();
}
