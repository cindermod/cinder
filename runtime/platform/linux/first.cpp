// Discord opened again right after it was quit. The old one needs about half a second until it is really gone, and holds
// Cinder's core.lock until then. So the new one looks like a second Discord, which only hands its link to the running one
// and doesn't get Cinder. But it stayed, and ran without Cinder until it was started again.
//
// Discord itself knows which of the two it is: it takes app.lock in its own folder (flock, seen in 2.0.102204, on its main
// thread, before it goes online), and only the one that gets it goes on. libcinder.so is preloaded, so the flock() below is
// the one Discord calls: when app.lock goes to a Discord that was left without Cinder, Cinder starts there, before Discord
// goes on. A second Discord doesn't get that lock and isn't held up. test/linux_start_test.sh, test/first_events_test.sh
#include "first.h"
#include <atomic>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static std::atomic<void (*)()> g_start{nullptr};   // constant-initialised: it is set before this file's turn

void cinder_when_discord_is_first(void (*start)()) { g_start = start; }

static bool app_lock(const char* link) {
    char path[4096];
    const ssize_t n = readlink(link, path, sizeof path);
    constexpr char name[] = "/app.lock";
    constexpr ssize_t len = sizeof name - 1;
    return n >= len && memcmp(path + n - len, name, len) == 0;
}

extern "C" __attribute__((visibility("default"))) int flock(int fd, int how) noexcept {
    const int r = (int)syscall(SYS_flock, fd, how);
    if (r != 0 || !(how & LOCK_EX) || !g_start.load()) return r;
    const int before = errno;
    char link[32];
    snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    if (app_lock(link))
        if (void (*start)() = g_start.exchange(nullptr))
            try { start(); } catch (...) {}   // (Discord's code can't take an exception)
    errno = before;
    return r;
}

// Whether the process has no memory any more: it is ending. Everybody may read this file, also when the kernel shows the
// process's open files to root only (up to Linux 7.1 that is so from here until the files are closed, and with them the lock).
static bool without_memory(const std::string& proc) {
    unsigned long pages = 1;
    if (FILE* f = fopen((proc + "/statm").c_str(), "re")) {
        if (fscanf(f, "%lu", &pages) != 1) pages = 1;
        fclose(f);
    }
    return pages == 0;
}

CinderHolder cinder_lock_holder(const char* file) {
    struct stat ours, st;
    FILE* f = stat(file, &ours) == 0 ? fopen("/proc/locks", "re") : nullptr;
    if (!f) return CinderHolder::unknown;
    // "51: FLOCK  ADVISORY  WRITE 4711 00:23:212814 0 EOF": the process and the file. (A lock that somebody waits for has "->"
    // before FLOCK.) Its device isn't always the one that stat() gives, so a file elsewhere can have the same number.
    struct Held { int pid; unsigned long long file; };
    std::vector<Held> all;
    char line[256];
    for (Held h; fgets(line, sizeof line, f);)
        if (sscanf(line, "%*d: FLOCK %*s WRITE %d %*x:%*x:%llu", &h.pid, &h.file) == 2 && h.pid > 0) all.push_back(h);
    fclose(f);
    CinderHolder holder = CinderHolder::unknown;
    for (const Held& one : all) {
        if (one.file != ours.st_ino) continue;
        const std::string proc = "/proc/" + std::to_string(one.pid);
        bool has_ours = false, has_app = false;
        std::error_code ec;
        for (std::filesystem::directory_iterator it(proc + "/fd", ec), end; !ec && it != end; it.increment(ec)) {
            const std::string link = it->path().native();
            if (stat(link.c_str(), &st) != 0) continue;
            if (st.st_dev == ours.st_dev && st.st_ino == ours.st_ino) has_ours = true;
            else if (app_lock(link.c_str()))
                for (const Held& h : all) has_app |= h.pid == one.pid && h.file == st.st_ino;
        }
        if (has_ours && has_app) return CinderHolder::runs;
        // Its files can be read, or are closed already, or it is past that.
        if (ec != std::errc::permission_denied || without_memory(proc)) holder = CinderHolder::ends;
    }
    return holder;
}
