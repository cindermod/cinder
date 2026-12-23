// Whether this process is the program that the launcher named (core/vpcore.cpp's constructor).
#pragma once
#include <sys/stat.h>
#include <cstring>

// exe: this process's executable, as the kernel names it (every link followed). named: CINDER_TARGET, in
// which a folder may still be a link (~/.local/share on another disk, /var/home), or a bind mount: then the
// file itself decides.
inline bool same_program(const char* exe, const char* named) {
    if (!exe || !*exe || !named || !*named) return false;
    if (strcmp(exe, named) == 0) return true;
    struct stat a, b;
    return stat(exe, &a) == 0 && stat(named, &b) == 0 && a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
