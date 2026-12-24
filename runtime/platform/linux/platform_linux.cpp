// core/platform.h on Linux. Desktop services go through the helpers of platform/linux/os.cpp
// (wl-copy/xclip, zenity/kdialog, xdg-open), each "not available" when its program is missing.
#include "core/platform.h"
#include "core/data_dir.h"
#include "platform/linux/os.h"
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <mutex>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>

#include "core/log.h"

namespace plat {

uint64_t now_ms() {
    timespec t{};
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// $XDG_DATA_HOME/cinder (~/.local/share/cinder); CINDER_DATA_DIR overrides it (tests, a second
// profile). Empty: refused, and data_dir_problem() says why (the log would be in there).
// constinit: Cinder's library asks while it is still being loaded.
static constinit std::mutex g_problem_mu;
static constinit std::string g_problem;
std::string data_dir_problem() { std::lock_guard<std::mutex> lk(g_problem_mu); return g_problem; }
static fs::path refuse(const fs::path& d, const std::string& why) {
    std::lock_guard<std::mutex> lk(g_problem_mu);
    g_problem = "Cinder can't use its data folder " + d.string() + ": " + why;
    return {};
}
fs::path data_dir() {
    fs::path standard;
    if (const char* x = getenv("XDG_DATA_HOME"); x && *x) standard = fs::path(x) / "cinder";
    else if (const char* h = getenv("HOME"); h && *h) standard = fs::path(h) / ".local/share/cinder";
    const char* o = getenv("CINDER_DATA_DIR");
    fs::path d = o && *o ? fs::path(o) : standard;
    if (!safe_base(d)) return refuse(d, "it has to be the full path of a folder below the root.");   // (empty, relative or a root: before anything is made)
    // Without a slash at the end: with one, the folder counts as its own parent below (made for everybody to look into),
    // and a link as what it leads to.
    std::string name = d.native();
    while (name.ends_with('/') || name.ends_with("/.")) name.pop_back();
    d = name;
    std::error_code ec;
    if (!d.parent_path().empty()) fs::create_directories(d.parent_path(), ec);
    if (ec || (mkdir(d.c_str(), 0700) && errno != EEXIST)) return refuse(d, "it can't be made (" + (ec ? ec.message() : std::string(strerror(errno))) + ").");
    if (!safe_resolved(d)) return refuse(d, "it is a link to a place that is not there or to the root of the disk.");   // (a link may lead to a root: before anything is changed there)
    // The user's own link (the folder moved to another disk) is followed; what it leads to has to be
    // private already, since it may be any directory. patcher/linux.py's folder_problem agrees.
    struct stat st{};
    bool linked = lstat(d.c_str(), &st) == 0 && S_ISLNK(st.st_mode);
    if (linked && st.st_uid != geteuid()) return refuse(d, "it is a link that belongs to another user.");
    int fd = open(d.c_str(), O_DIRECTORY | O_RDONLY | O_CLOEXEC | (linked ? 0 : O_NOFOLLOW));
    if (fd < 0) return refuse(d, std::string("it can't be opened (") + strerror(errno) + ").");
    // Only migrate the default folder. An override may point at an unrelated directory.
    const bool own = fstat(fd, &st) == 0 && st.st_uid == geteuid();
    const bool closed = own && (!(st.st_mode & 0077) || (d == standard && !linked && fchmod(fd, 0700) == 0));
    close(fd);
    if (!own) return refuse(d, "it belongs to another user.");
    if (!closed) return refuse(d, "other users can open it. If only Cinder uses it, allow only yourself in it (mode 700).");
    return d;
}

bool read_file(const fs::path& path, std::string& out) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    out.clear();
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) out.append(buf, n);
    fclose(f);
    return true;
}

bool write_file_atomic(const fs::path& path, const std::string& data, int64_t* mtime) {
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
    close(fd);
    if (!ok || rename(tmp.c_str(), path.c_str()) != 0) {
        unlink(tmp.c_str());
        return false;
    }
    if (mtime) file_mtime(path, *mtime);
    return true;
}

bool file_mtime(const fs::path& path, int64_t& mtime) {
    struct stat st{};
    if (stat(path.c_str(), &st) != 0) return false;
    mtime = (int64_t)st.st_mtim.tv_sec * 1000000000 + st.st_mtim.tv_nsec;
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

static bool thread_started(size_t stack, std::function<void()> fn);   // below
void pick_file(const std::string& title, std::function<void(std::string, std::string, std::string)> done) {
    const bool started = thread_started(256 << 10, [title, done] {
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
    if (!started) done("", "could not start the file dialog", "");   // (whoever asked waits for an answer)
}

static bool thread_started(size_t stack, std::function<void()> fn) {
    auto* job = new std::function<void()>(std::move(fn));
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setstacksize(&a, stack < (64u << 10) ? (64u << 10) : stack);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    pthread_t t;
    int rc = pthread_create(&t, &a, [](void* p) -> void* {
        auto* f = (std::function<void()>*)p;
        (*f)();
        delete f;
        return nullptr;
    }, job);
    pthread_attr_destroy(&a);
    if (rc != 0) {
        vp_log("platform: thread could not start (%d)", rc);
        delete job;
    }
    return rc == 0;
}

void start_thread(size_t stack, std::function<void()> fn) { thread_started(stack, std::move(fn)); }

bool open_url(const std::string& url) {
    const char* a[] = {"xdg-open", url.c_str(), nullptr};
    return os_spawn(a);
}

}  // namespace plat
