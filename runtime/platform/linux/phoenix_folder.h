// The version of the running Phoenix on Linux, from the folder its program lies in (core/phoenix_version.h says what is read
// there). The program itself doesn't have it: only a release id made from the build's date.
#pragma once
#include <cerrno>
#include <climits>
#include <fcntl.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include "core/phoenix_version.h"

// A plain file of at most max bytes in the folder dir; false for a link, a pipe and anything that can't be read whole.
inline bool phoenix_folder_file(int dir, const char* name, size_t max, std::string& out) {
    const int fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return false;
    struct stat st{};
    bool ok = fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > 0 && (size_t)st.st_size <= max;
    if (ok) {
        out.resize((size_t)st.st_size);
        size_t have = 0;
        ssize_t n = 0;
        while (have < out.size() && ((n = read(fd, &out[have], out.size() - have)) > 0 || (n < 0 && errno == EINTR)))
            if (n > 0) have += (size_t)n;
        ok = have == out.size();
    }
    close(fd);
    return ok;
}

// self: the kernel's link to the running program (test/phoenix_version_test.cpp has another process's). Small files only, but
// ask once: later the folder can be gone.
//
// The link follows the program when its folder is renamed, which is how a newer Discord takes the place of one that still
// runs (each with its own marker). When the program was deleted, the link ends in " (deleted)" and another Discord can lie
// at its path. So the program must still be the file at that path, and everything is read through the folder that was
// opened first, which stays the same one when a rename comes in between.
inline std::string phoenix_folder_version(const char* self = "/proc/self/exe") {
    char at[PATH_MAX];
    const ssize_t n = readlink(self, at, sizeof at);
    if (n <= 0 || (size_t)n >= sizeof at) return "";
    const std::string program(at, (size_t)n);
    const size_t name = program.rfind('/'), sub = name == 0 || name == std::string::npos ? std::string::npos : program.rfind('/', name - 1);
    if (sub == std::string::npos) return "";
    const std::string folder = program.substr(0, sub + 1), inside = program.substr(sub + 1);   // ".../", "bin/discord-phoenix"
    const int dir = open(folder.c_str(), O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (dir < 0) return "";
    std::string version, marker, files;
    struct stat running{}, there{}, mark{};
    if (stat(self, &running) == 0 && fstatat(dir, inside.c_str(), &there, AT_SYMLINK_NOFOLLOW) == 0 && running.st_dev == there.st_dev &&
        running.st_ino == there.st_ino) {
        if (fstatat(dir, ".cinder-phoenix", &mark, AT_SYMLINK_NOFOLLOW) != 0) {
            version = phoenix_version("", program);
        } else if (phoenix_folder_file(dir, ".cinder-phoenix", 4096, marker) && phoenix_folder_file(dir, ".cinder-phoenix-files", 1 << 20, files)) {
            // Only the marker counts here: Cinder puts newer ones into the same folder, whatever its name says.
            version = phoenix_marked_version(marker, files, inside, (unsigned long long)running.st_size);
        }
    }
    close(dir);
    return version;
}
