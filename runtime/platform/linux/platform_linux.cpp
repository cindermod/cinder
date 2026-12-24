// core/platform.h on Linux. Desktop services go through the helpers of platform/linux/os.cpp
// (wl-copy/xclip, zenity/kdialog, xdg-open), each "not available" when its program is missing.
#include "core/platform.h"
#include "core/data_dir.h"
#include "platform/linux/os.h"
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fcntl.h>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>

#include "core/log.h"
#include "core/no_throw.h"

namespace plat {

uint64_t now_ms() {
    timespec t{};
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// $XDG_DATA_HOME/cinder (~/.local/share/cinder); CINDER_DATA_DIR overrides it (tests, a second
// profile).
fs::path data_dir() {
    fs::path standard;
    if (const char* x = getenv("XDG_DATA_HOME"); x && *x) standard = fs::path(x) / "cinder";
    else if (const char* h = getenv("HOME"); h && *h) standard = fs::path(h) / ".local/share/cinder";
    const char* o = getenv("CINDER_DATA_DIR");
    fs::path d = o && *o ? fs::path(o) : standard;
    if (!safe_base(d)) return {};   // (empty, relative or a root: before anything is made)
    // Without a slash at the end: with one, the folder counts as its own parent below (made for everybody to look into),
    // and a link as what it leads to.
    std::string name = d.native();
    while (name.ends_with('/') || name.ends_with("/.")) name.pop_back();
    d = name;
    std::error_code ec;
    if (!d.parent_path().empty()) fs::create_directories(d.parent_path(), ec);
    if (ec || (mkdir(d.c_str(), 0700) && errno != EEXIST)) return {};
    if (!safe_resolved(d)) return {};   // (a link may lead to a root: before anything is changed there)
    // The user's own link (the folder moved to another disk) is followed; what it leads to has to be
    // private already, since it may be any directory. patcher/linux.py's folder_problem agrees.
    struct stat st{};
    bool linked = lstat(d.c_str(), &st) == 0 && S_ISLNK(st.st_mode);
    if (linked && st.st_uid != geteuid()) return {};
    int fd = open(d.c_str(), O_DIRECTORY | O_RDONLY | O_CLOEXEC | (linked ? 0 : O_NOFOLLOW));
    if (fd < 0) return {};
    // Only migrate the default folder. An override may point at an unrelated directory.
    bool ok = fstat(fd, &st) == 0 && st.st_uid == geteuid() &&
              (!(st.st_mode & 0077) || (d == standard && !linked && fchmod(fd, 0700) == 0));
    close(fd);
    return ok ? d : fs::path();
}

bool read_file(const fs::path& path, std::string& out) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    out.clear();
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) out.append(buf, n);
    const bool ok = !ferror(f);   // else out is only the first part
    fclose(f);
    return ok;
}

static int64_t mtime_of(const struct stat& st) { return (int64_t)st.st_mtim.tv_sec * 1000000000 + st.st_mtim.tv_nsec; }

bool write_file_atomic(const fs::path& given, const std::string& data, int64_t* mtime) {
    // A link (somebody keeps the file in another folder) stays one, and what it leads to is replaced. One that leads
    // nowhere, as when that disk isn't there, is left alone too.
    fs::path path = given;
    struct stat st{};
    if (lstat(given.c_str(), &st) == 0 && S_ISLNK(st.st_mode)) {
        char* real = realpath(given.c_str(), nullptr);
        if (!real) return false;
        path = real;
        free(real);
    }
    std::string tmp = path.string() + ".tmp.XXXXXX";
    int fd = mkstemp(tmp.data());
    if (fd < 0) return false;
    bool ok = fcntl(fd, F_SETFD, FD_CLOEXEC) == 0;
    for (size_t off = 0; ok && off < data.size();) {
        ssize_t w = write(fd, data.data() + off, data.size() - off);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) ok = false;
        else off += (size_t)w;
    }
    ok = ok && fsync(fd) == 0;
    // (asked before the rename: somebody may edit the new file at once, and that has to be seen as a change)
    if (ok && mtime && fstat(fd, &st) == 0) *mtime = mtime_of(st);
    close(fd);
    if (!ok || rename(tmp.c_str(), path.c_str()) != 0) {
        unlink(tmp.c_str());
        return false;
    }
    // The new name is only sure to be there after a power cut once the folder is on the disk too.
    const fs::path dir = path.has_parent_path() ? path.parent_path() : fs::path(".");
    if (int at = open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC); at >= 0) {
        fsync(at);
        close(at);
    }
    return true;
}

bool file_mtime(const fs::path& path, int64_t& mtime) {
    struct stat st{};
    if (stat(path.c_str(), &st) != 0) return false;
    mtime = mtime_of(st);
    return true;
}

bool clipboard_set(const std::string& text) { return os_clipboard_set(text); }
bool app_focused() { return os_app_focused(); }
int pointer_inside() { return -1; }   // no portable pointer query on X11/Wayland

bool decode_image(const std::string& bytes, uint32_t& w, uint32_t& h, std::string& rgba) {
    int iw = 0, ih = 0;
    if (bytes.empty() || bytes.size() > (64u << 20) || !os_decode_image(bytes, iw, ih, rgba)) return false;
    if (iw <= 0 || ih <= 0 || iw > 4096 || ih > 4096 || rgba.size() != (size_t)iw * ih * 4) return false;
    w = (uint32_t)iw;
    h = (uint32_t)ih;
    return true;
}

void pick_file(const std::string& title, std::function<void(std::string, std::string, std::string)> done) {
    start_thread(256 << 10, [title, done = std::move(done)] {
        std::string name, error, bytes;
        std::string path = os_pick_file(title, error);
        if (!path.empty()) {
            name = path.substr(path.find_last_of('/') + 1);
            std::error_code ec;
            uintmax_t size = fs::file_size(path, ec);
            if (ec) error = "could not open the file";
            else if (size > (500ull << 20)) error = "the file is larger than 500 MB";
            else if (!read_file(path, bytes)) error = "could not read the file";
            if (!error.empty()) bytes.clear();
        }
        done(std::move(name), std::move(error), std::move(bytes));
    });
}

void start_thread(size_t stack, std::function<void()> fn) {
    auto* job = new std::function<void()>(std::move(fn));
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setstacksize(&a, stack < (64u << 10) ? (64u << 10) : stack);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    pthread_t t;
    int rc = pthread_create(&t, &a, [](void* p) -> void* {
        auto* f = (std::function<void()>*)p;
        cinder_no_throw("thread", *f);
        delete f;
        return nullptr;
    }, job);
    pthread_attr_destroy(&a);
    if (rc != 0) {
        vp_log("platform: thread could not start (%d)", rc);
        delete job;
    }
}

bool open_url(const std::string& url) {
    const char* a[] = {"xdg-open", url.c_str(), nullptr};
    return os_spawn(a);
}

}  // namespace plat
