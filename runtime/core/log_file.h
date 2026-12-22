// Opening Cinder's logs. People can put anything where a log is expected: a link to another file, a second name of one
// (a hard link), a folder. What is written there would go into that file. So a log is opened without following a link and
// then looked at through the open file, and everything that reads, empties or writes it uses that same handle: nothing can
// be swapped in between. Only a regular file with one name counts, in a folder that is the user's own. The folder may be a
// link: some keep Cinder's data on another disk.
// Anything else stays exactly as it is, and that log isn't written. There is no other file instead: nobody would look for
// it, and it would need the same care everywhere. The other logs say so once. The same in patcher/buildinfo.py (open_log).
#pragma once
#include "core/log_clean.h"
#include <cerrno>
#include <filesystem>
#include <string>
#include <vector>
#include <fcntl.h>
#ifdef _WIN32
#include <windows.h>
#include <aclapi.h>
#include <io.h>
#pragma comment(lib, "advapi32.lib")
#else
#include <sys/stat.h>
#include <unistd.h>
#endif

#ifdef _WIN32
// Whose folder it is. A link to one is followed. The administrators, the system, and everybody (a disk without owners)
// count as well: nobody else can make those.
inline bool cinder_log_folder_ok(const std::filesystem::path& folder) {
    HANDLE h = CreateFileW(folder.c_str(), READ_CONTROL, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    PSID owner = nullptr;
    PSECURITY_DESCRIPTOR sd = nullptr;
    bool ok = false;
    if (GetSecurityInfo(h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &owner, nullptr, nullptr, nullptr, &sd) == ERROR_SUCCESS && owner) {
        ok = IsWellKnownSid(owner, WinBuiltinAdministratorsSid) || IsWellKnownSid(owner, WinLocalSystemSid) || IsWellKnownSid(owner, WinWorldSid);
        HANDLE token = nullptr;
        if (!ok && OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) {
            alignas(TOKEN_USER) BYTE me[256];
            DWORD n = 0;
            ok = GetTokenInformation(token, TokenUser, me, sizeof me, &n) && EqualSid(owner, ((TOKEN_USER*)me)->User.Sid);
            CloseHandle(token);
        }
    }
    if (sd) LocalFree(sd);
    CloseHandle(h);
    return ok;
}
#endif

// The log at path, open for reading and adding, or -1. create: make it when there is none. refused: something else is
// there, or it can't be written.
inline int cinder_log_open_fd(const std::filesystem::path& path, bool create, bool* refused) {
    *refused = false;
#ifdef _WIN32
    if (GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES && !create) return -1;   // none: not even a link
    *refused = true;
    if (!cinder_log_folder_ok(path.parent_path())) return -1;
    // FILE_FLAG_OPEN_REPARSE_POINT: a link is opened itself, not what it points to.
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           create ? OPEN_ALWAYS : OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (h == INVALID_HANDLE_VALUE) return -1;
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(h, &info) || (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) ||
        info.nNumberOfLinks != 1) {
        CloseHandle(h);
        return -1;
    }
    int fd = _open_osfhandle((intptr_t)h, _O_APPEND | _O_NOINHERIT);
    if (fd < 0) CloseHandle(h);
#else
    int at = open(path.parent_path().c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (at < 0) { *refused = create || errno != ENOENT; return -1; }
    struct stat st {};
    if (fstat(at, &st) != 0 || st.st_uid != geteuid()) { close(at); *refused = true; return -1; }
    // O_NONBLOCK: a pipe with nobody at its other end must not hold up the start.
    int fd = openat(at, path.filename().c_str(), O_RDWR | O_APPEND | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | (create ? O_CREAT : 0), 0600);
    int why = errno;
    close(at);
    if (fd < 0) { *refused = create || why != ENOENT; return -1; }
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_uid != geteuid()) { close(fd); *refused = true; return -1; }
#endif
    *refused = fd < 0;
    return fd;
}

// Empties the open log when it begins with another line than ours. fill: one that is empty gets that line too.
// whole: also when only the ids differ.
inline void cinder_log_restart(int fd, bool show_ids, bool whole, bool fill) {
#ifdef _WIN32
    auto to_start = [&] { return _lseeki64(fd, 0, SEEK_SET) == 0; };
    auto get = [&](char* b, unsigned n) { return (long long)_read(fd, b, n); };
    auto put = [&](const char* b, size_t n) { return _write(fd, b, (unsigned)n) == (int)n; };
    auto empty = [&] { return _chsize_s(fd, 0) == 0; };
#else
    auto to_start = [&] { return lseek(fd, 0, SEEK_SET) == 0; };
    auto get = [&](char* b, unsigned n) { return (long long)read(fd, b, n); };
    auto put = [&](const char* b, size_t n) { return write(fd, b, n) == (ssize_t)n; };
    auto empty = [&] { return ftruncate(fd, 0) == 0; };
#endif
    char first[160];
    if (!to_start()) return;
    long long n = get(first, sizeof first);
    if (n > 0 && cinder_log_is_other(first, (size_t)n, show_ids, whole)) {
        if (!empty()) return;
        n = 0;
        fill = true;
    }
    if (n != 0 || !fill) return;
    const std::string note = std::string(cinder_log_note(show_ids)) + "\n";
    (void)put(note.data(), note.size());
}

// Opens Cinder's own log in its folder, after starting every old one there again. nullptr: something else is in its
// place. refused: the logs that nobody writes to, by their names under the folder.
inline FILE* cinder_log_open(const std::filesystem::path& folder, const char* own, bool show_ids, std::vector<std::string>* refused) {
    bool no = false;
    cinder_logs([&](const std::string& name) {
        if (name == own) return;
        int fd = cinder_log_open_fd(folder / name, false, &no);
        if (no) refused->push_back(name);
        if (fd < 0) return;
        cinder_log_restart(fd, false, false, false);
#ifdef _WIN32
        _close(fd);
#else
        close(fd);
#endif
    });
    int fd = cinder_log_open_fd(folder / own, true, &no);
    if (fd < 0) return nullptr;
    cinder_log_restart(fd, show_ids, true, true);
#ifdef _WIN32
    FILE* f = _fdopen(fd, "a");
    if (!f) _close(fd);
#else
    FILE* f = fdopen(fd, "a");
    if (!f) close(fd);
#endif
    return f;
}
