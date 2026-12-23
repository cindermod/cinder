// Opening Cinder's logs. People can put anything where a log is expected: a link to another file, a second name of one
// (a hard link), a folder. What is written there would go into that file. So a log is opened without following a link and
// then looked at through the open file, and everything that reads, empties or writes it uses that same handle: nothing can
// be swapped in between. Only a regular file with one name counts, in a folder that is the user's own. Cinder's folder
// itself may be a link: some keep its data on another disk. A channel's folder in it (ptb, canary) may not. Behind such a
// link can be any folder, and names like install.log exist in many.
// Anything else stays exactly as it is, also a file that doesn't begin as a log of Cinder's (cinder_log_start), and that log isn't written. There is no other file instead: nobody would look for
// it, and it would need the same care everywhere. The other logs say so once. The same in patcher/buildinfo.py (open_log).
#pragma once
#include "core/log_clean.h"
#include <cerrno>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <vector>
#include <fcntl.h>
#ifdef _WIN32
#include <windows.h>
#include <aclapi.h>
#include <io.h>
#pragma comment(lib, "advapi32.lib")
#else
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

enum class CinderLogGot { file, none, refused, no_folder };   // no_folder: the channel's folder is something else

#ifdef _WIN32
// Checks whose folder this is, and holds it open: until it is let go, nobody can rename it or put a link in its place.
// The administrators, the system, and everybody (a disk without owners) count as well: nobody else can make those.
struct CinderLogFolder {
    HANDLE h = INVALID_HANDLE_VALUE;
    bool ok = false;
    // follow: it may be a link.
    CinderLogFolder(const std::filesystem::path& folder, bool follow) {
        h = CreateFileW(folder.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | (follow ? FILE_SHARE_DELETE : 0), nullptr,
                        OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | (follow ? 0 : FILE_FLAG_OPEN_REPARSE_POINT), nullptr);
        BY_HANDLE_FILE_INFORMATION info{};
        if (h == INVALID_HANDLE_VALUE || !GetFileInformationByHandle(h, &info) || !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
            (!follow && (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))) return;
        PSID owner = nullptr;
        PSECURITY_DESCRIPTOR sd = nullptr;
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
    }
    ~CinderLogFolder() { if (h != INVALID_HANDLE_VALUE) CloseHandle(h); }
    CinderLogFolder(const CinderLogFolder&) = delete;
    CinderLogFolder& operator=(const CinderLogFolder&) = delete;
};
#endif

// The log of this name in Cinder's folder ("vpcore.log", "ptb/launcher.log"), open for reading and adding, or -1.
// create: make it when there is none.
inline int cinder_log_open_fd(const std::filesystem::path& home, const std::string& name, bool create, CinderLogGot* got) {
    const size_t slash = name.find('/');
    const std::string channel = slash == std::string::npos ? "" : name.substr(0, slash), file = name.substr(slash == std::string::npos ? 0 : slash + 1);
    *got = CinderLogGot::refused;
#ifdef _WIN32
    auto none = [](const std::filesystem::path& p) {   // not even a link
        if (GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES) return false;
        const DWORD why = GetLastError();
        return why == ERROR_FILE_NOT_FOUND || why == ERROR_PATH_NOT_FOUND;
    };
    CinderLogFolder top(home, true);
    if (!top.ok) { if (!create && none(home)) *got = CinderLogGot::none; return -1; }
    const std::filesystem::path folder = channel.empty() ? home : home / channel, path = folder / file;
    std::optional<CinderLogFolder> in;
    if (!channel.empty()) {
        in.emplace(folder, false);
        if (!in->ok) { *got = none(folder) ? CinderLogGot::none : CinderLogGot::no_folder; return -1; }
    }
    if (!create && none(path)) { *got = CinderLogGot::none; return -1; }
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
    if (fd < 0) { CloseHandle(h); return -1; }
#else
    int at = open(home.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (at < 0) { if (!create && errno == ENOENT) *got = CinderLogGot::none; return -1; }
    struct stat st {};
    if (fstat(at, &st) != 0 || st.st_uid != geteuid()) { close(at); return -1; }
    if (!channel.empty()) {
        int in = openat(at, channel.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC), why = errno;
        close(at);
        if (in < 0) { *got = why == ENOENT ? CinderLogGot::none : CinderLogGot::no_folder; return -1; }
        at = in;
        if (fstat(at, &st) != 0 || st.st_uid != geteuid()) { close(at); *got = CinderLogGot::no_folder; return -1; }
    }
    // O_NONBLOCK: a pipe with nobody at its other end must not hold up the start.
    int fd = openat(at, file.c_str(), O_RDWR | O_APPEND | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | (create ? O_CREAT : 0), 0600);
    int why = errno;
    close(at);
    if (fd < 0) { if (!create && why == ENOENT) *got = CinderLogGot::none; return -1; }
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_uid != geteuid()) { close(fd); return -1; }
#endif
    *got = CinderLogGot::file;
    return fd;
}

// Empties the open log when it is one of Cinder's from before our first line. fill: an empty one gets that line too.
// whole: also when only the ids differ. False: it isn't a log of Cinder's, and nothing was changed.
inline bool cinder_log_restart(int fd, const std::string& name, bool show_ids, bool whole, bool fill) {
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
    char head[4096];
    if (!to_start()) return false;
    long long n = get(head, sizeof head);
    if (n < 0) return false;
    const std::string_view text(head, (size_t)n);
    const std::string note = std::string(cinder_log_note(show_ids)) + "\n";
    const CinderLogStart start = cinder_log_start(name, text);
    if (start == CinderLogStart::foreign) return false;
    const bool other_ids = whole && start == CinderLogStart::now && text.substr(0, text.find_first_of("\r\n")) != cinder_log_note(show_ids);
    if (start == CinderLogStart::older || other_ids) {
        if (!empty()) return false;
        n = 0;
        fill = true;
    }
    if (n == 0 && fill) (void)put(note.data(), note.size());
    return true;
}

#ifndef _WIN32
// A log this long becomes its older half (its name + ".1") at the next start, as with launcher.log and install.log.
constexpr long long kCinderLogBytes = 2ll << 20;

// Gives the open log its older half's name. Only in place of nothing or of an older half of Cinder's: when something else has
// that name, it stays, and the log is started again instead. True: the log's own name is free now.
inline bool cinder_log_turn(const std::filesystem::path& home, const std::string& name, int fd, bool show_ids) {
    struct stat mine {}, there {};
    if (fstat(fd, &mine) != 0 || mine.st_size < kCinderLogBytes) return false;
    const std::string older = name + ".1";
    CinderLogGot got = CinderLogGot::none;
    int was = cinder_log_open_fd(home, older, false, &got);
    bool free = got == CinderLogGot::none;
    if (was >= 0) {
        free = cinder_log_restart(was, older, false, false, false);
        close(was);
    }
    int at = open(home.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    free = free && at >= 0 && fstatat(at, name.c_str(), &there, AT_SYMLINK_NOFOLLOW) == 0 && there.st_ino == mine.st_ino && there.st_dev == mine.st_dev &&
           renameat(at, name.c_str(), at, older.c_str()) == 0;
    if (at >= 0) close(at);
    if (!free && ftruncate(fd, 0) == 0) cinder_log_restart(fd, name, show_ids, false, true);
    return free;
}
#endif

// How much one run writes: a plugin that logs every event would fill the disk.
struct CinderLogLimit {
    static constexpr size_t kBytes = 5u << 20;
    static constexpr const char* kLast = "logs: 5 MB since Discord started, so nothing more is written until it starts again";
    size_t bytes = 0;
    bool full = false;
    // The format to write in place of this one, or nullptr for nothing. A crash (core/crashlog.cpp, a few lines) always goes in.
    const char* pass(const char* fmt) {
        if (std::string_view(fmt).substr(0, 6) == "crash?") return fmt;
        if (full) return nullptr;
        if (bytes <= kBytes) return fmt;
        full = true;
        return kLast;
    }
};

// Whether another Cinder writes to the same log now. alone: none. beside: one may (PTB beside stable, on Windows). unknown:
// the lock or mutex that says so couldn't be had.
enum class CinderLogUse { alone, beside, unknown };

#ifdef _WIN32
// use, after a look for the mutex of another channel's Cinder. Only "there is none" means that none runs: when Windows
// doesn't let this one look (access denied, for example), nobody knows, and what the next look finds can't change that.
inline CinderLogUse cinder_log_look(CinderLogUse use, const wchar_t* mutex) {
    const HANDLE h = OpenMutexW(SYNCHRONIZE, FALSE, mutex);
    const DWORD why = GetLastError();
    if (!h) return why == ERROR_FILE_NOT_FOUND ? use : CinderLogUse::unknown;
    CloseHandle(h);
    return use == CinderLogUse::unknown ? use : CinderLogUse::beside;
}
#else
// The lock of this Cinder's folder, which goes with the process: a second Phoenix (a discord:// link opens one) hands its
// arguments to the running one and exits.
enum class CinderLock { mine, others, failed };
inline CinderLock cinder_take_lock(const std::filesystem::path& file) {
    int fd = open(file.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return CinderLock::failed;
    if (flock(fd, LOCK_EX | LOCK_NB) == 0) return CinderLock::mine;   // (kept open)
    const int why = errno;
    close(fd);
    return why == EWOULDBLOCK ? CinderLock::others : CinderLock::failed;
}
#endif

// Opens Cinder's own log in its folder, after starting every old one there again. nullptr: something else is in its
// place, or use is unknown: then every log stays exactly as it is, as another Cinder may be writing to it. If one is beside
// this one, a line that says the log shows ids stays, as that one may still write them. refused: what nobody writes to, by its name under the folder. A channel's folder is there once, and not its logs.
inline FILE* cinder_log_open(const std::filesystem::path& folder, const char* own, bool show_ids, CinderLogUse use, std::vector<std::string>* refused) {
    if (use == CinderLogUse::unknown) return nullptr;
    CinderLogGot got = CinderLogGot::none;
    cinder_logs([&](const std::string& name) {
        if (name == own) return;
        int fd = cinder_log_open_fd(folder, name, false, &got);
        const std::string what = got == CinderLogGot::no_folder ? name.substr(0, name.find('/')) : name;
        if ((got == CinderLogGot::refused || got == CinderLogGot::no_folder) && (refused->empty() || refused->back() != what)) refused->push_back(what);
        if (fd < 0) return;
        if (!cinder_log_restart(fd, name, false, false, false)) refused->push_back(name);
#ifdef _WIN32
        _close(fd);
#else
        close(fd);
#endif
    });
    int fd = cinder_log_open_fd(folder, own, true, &got);
    if (fd < 0) return nullptr;
    if (!cinder_log_restart(fd, own, show_ids, show_ids || use == CinderLogUse::alone, true)) {
#ifdef _WIN32
        _close(fd);
#else
        close(fd);
#endif
        return nullptr;
    }
#ifndef _WIN32
    if (use == CinderLogUse::alone && cinder_log_turn(folder, own, fd, show_ids)) {
        close(fd);
        fd = cinder_log_open_fd(folder, own, true, &got);
        if (fd < 0) return nullptr;
        cinder_log_restart(fd, own, show_ids, false, true);
    }
    (void)fchmod(fd, 0600);   // one from an older Cinder may be open to others
#endif
#ifdef _WIN32
    FILE* f = _fdopen(fd, "a");
    if (!f) _close(fd);
#else
    FILE* f = fdopen(fd, "a");
    if (!f) close(fd);
#endif
    return f;
}
