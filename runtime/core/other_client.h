// The settings file of a Vencord, Vesktop or Equibop on this computer (Linux), for the first welcome
// (js/cinder/welcome.js). find() only asks the system whether the files are there, and opens none of them. read() is for
// after the person's click. The folders are the ones those apps use themselves (Electron's userData), and the same inside
// their Flatpaks.
#pragma once
#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <ctime>
#include <fcntl.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace other_client {

struct Found {
    std::string app, path;
    dev_t dev = 0;
    ino_t ino = 0;
    timespec changed{};
};

// A plain file with something in it that isn't far too large. A link counts as what it leads to: people keep their
// settings in a folder of their own and link them. A pipe, a device or a folder is no settings file.
inline bool plain(const struct stat& st, uintmax_t max) { return S_ISREG(st.st_mode) && st.st_size > 0 && (uintmax_t)st.st_size <= max; }

// home and config: $HOME and $XDG_CONFIG_HOME ("": not set; one that isn't absolute doesn't count). The file changed last is
// the first; one that two names lead to is there once.
inline std::vector<Found> find(const std::string& home, const std::string& config, uintmax_t max) {
    std::vector<Found> out;
    auto look = [&](const char* app, const std::string& folder) {
        Found f{app, folder + "/settings/settings.json"};
        struct stat st;
        if (stat(f.path.c_str(), &st) || !plain(st, max)) return;
        f.dev = st.st_dev, f.ino = st.st_ino, f.changed = st.st_mtim;
        for (const Found& o : out) if (o.dev == f.dev && o.ino == f.ino) return;
        out.push_back(std::move(f));
    };
    const bool at_home = !home.empty() && home[0] == '/';
    const std::string base = !config.empty() && config[0] == '/' ? config : at_home ? home + "/.config" : "";
    if (!base.empty()) {
        look("Vencord", base + "/Vencord");
        look("Vesktop", base + "/vesktop");
        look("Equibop", base + "/equibop");
    }
    if (at_home) {
        const std::string flatpak = home + "/.var/app/";
        look("Vencord", flatpak + "com.discordapp.Discord/config/Vencord");
        look("Vencord", flatpak + "com.discordapp.DiscordCanary/config/Vencord");
        look("Vesktop", flatpak + "dev.vencord.Vesktop/config/vesktop");
        look("Equibop", flatpak + "org.equicord.equibop/config/equibop");
        look("Equibop", flatpak + "io.github.equicord.equibop/config/equibop");
    }
    std::stable_sort(out.begin(), out.end(), [](const Found& a, const Found& b) {
        return a.changed.tv_sec != b.changed.tv_sec ? a.changed.tv_sec > b.changed.tv_sec : a.changed.tv_nsec > b.changed.tv_nsec;
    });
    return out;
}

// The file's text. False: it isn't a plain file any more, it is too large by now, or it can't be read. O_NONBLOCK: what became
// a pipe meanwhile must not keep the reader waiting.
inline bool read(const std::string& path, uintmax_t max, std::string& out) {
    out.clear();
    const int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY);
    if (fd < 0) return false;
    struct stat st;
    bool ok = !fstat(fd, &st) && plain(st, max);
    char part[16384];
    while (ok) {
        const ssize_t n = ::read(fd, part, sizeof part);
        if (!n) break;
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 || out.size() + (size_t)n > max) { ok = false; break; }
        out.append(part, (size_t)n);
    }
    close(fd);
    if (!ok) out.clear();
    return ok;
}

}  // namespace other_client
