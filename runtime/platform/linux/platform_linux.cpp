// core/platform.h on Linux. File dialogs: platform/linux/filedialog.cpp. clipboard_copy:
// platform/linux/clipboard.cpp. open_url: platform/linux/open.cpp.
#include "core/platform.h"
#include "core/data_dir.h"
#include "platform/linux/os.h"
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <map>
#include <mutex>
#include <pthread.h>
#include <set>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <unistd.h>
#include <utility>
#include <vector>

#include "core/log.h"
#include "core/no_throw.h"
#include "core/utf8_text.h"

namespace plat {

uint64_t now_ms() {
    timespec t{};
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// $XDG_DATA_HOME/cinder (~/.local/share/cinder); CINDER_DATA_DIR overrides it (tests, a second
// profile). Empty: refused, and data_dir_problem() says why (the log would be in there).
// Cinder's library asks while it is still being loaded: the mutex is there from the start, the text from its first use.
// (Not a constinit std::string: the release is built with GCC 11, where that doesn't compile.)
static constinit std::mutex g_problem_mu;
static std::string& problem() { static std::string* s = new std::string; return *s; }
std::string data_dir_problem() { std::lock_guard<std::mutex> lk(g_problem_mu); return problem(); }
static fs::path refuse(const fs::path& d, const std::string& why) {
    std::lock_guard<std::mutex> lk(g_problem_mu);
    problem() = "Cinder can't use its data folder " + utf8_repair(d.string()) + ": " + why;   // (a notification has to be UTF-8)
    return {};
}
fs::path data_dir() {
    fs::path standard;
    if (const char* x = getenv("XDG_DATA_HOME"); x && *x) standard = fs::path(x) / "cinder";
    else if (const char* h = getenv("HOME"); h && *h) standard = fs::path(h) / ".local/share/cinder";
    const char* o = getenv("CINDER_DATA_DIR");
    fs::path d = o && *o ? fs::path(o) : standard;
    if (!safe_base(d)) return refuse(d, "it has to be the full path of a folder below the root.");   // (empty, relative or a root: before anything is made)
    // Any bytes can be a name here. Cinder also keeps this one as wide text (themes, the log), which would lead to another
    // folder. patcher/linux.py's not_utf8 agrees.
    if (utf8_repair(d.native()) != d.native()) return refuse(d, "its path has to be in UTF-8.");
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

bool app_focused() { return os_app_focused(); }
bool reduced_motion() { return os_reduced_motion(); }
int pointer_inside() { return os_pointer_inside(); }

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

void save_file(const std::string& title, const std::string& name, std::string bytes, std::function<void(bool, std::string)> done) {
    const bool started = thread_started(256 << 10, [title, name, bytes = std::move(bytes), done] {
        std::string error;
        const std::string path = os_pick_file_ex(true, title, name, "", error);
        const bool saved = !path.empty() && write_file_atomic(path, bytes);
        if (!path.empty() && !saved) error = "could not write the file";
        done(saved, std::move(error));
    });
    if (!started) done(false, "could not start the file dialog");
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
        cinder_no_throw("thread", *f);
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

// inotify watches one folder, not what is below it: so each folder there gets a watch, and new ones after a change.
void watch_folder(const fs::path& folder, std::function<void(bool over)> changed) {
    const bool started = thread_started(256 << 10, [folder, changed] {
        const int in = inotify_init1(IN_CLOEXEC);
        // (IN_ATTRIB: a file that couldn't be read has other permissions now)
        constexpr uint32_t kWhat = IN_CLOSE_WRITE | IN_ATTRIB | IN_CREATE | IN_DELETE | IN_MOVED_FROM | IN_MOVED_TO | IN_DELETE_SELF | IN_MOVE_SELF | IN_ONLYDIR | IN_EXCL_UNLINK;
        constexpr int kMost = 2000;   // (node_modules of somebody's; the system has a limit for all programs together)
        // A link to a single file, or to what isn't there now: the folder that it leads into is watched for it, because an editor
        // may put a new file in the old one's place. That folder can be anybody's, so there only these names count.
        std::map<int, std::set<std::string>> only;
        auto watch_all = [&] {
            auto before = std::exchange(only, {});
            std::set<int> whole;
            const int top_watch = inotify_add_watch(in, folder.c_str(), kWhat);
            if (top_watch < 0) return false;
            whole.insert(top_watch);
            std::error_code ec;
            int n = 1;
            // A link in the folder itself that leads to a plugin somebody keeps elsewhere: that folder is watched too. Links
            // further down aren't followed, they may lead back up, or to a library with thousands of folders.
            std::vector<fs::path> tops{folder};
            auto plugin = [](const fs::path& p) {
                for (const char* index : {"index.tsx", "index.ts", "index.jsx", "index.js"}) if (access((p / index).c_str(), F_OK) == 0) return true;
                return false;
            };
            for (size_t top = 0; top < tops.size(); top++) {
                ec.clear();
                fs::recursive_directory_iterator it(tops[top], fs::directory_options::skip_permission_denied, ec), end;
                for (; !ec && it != end && n < kMost; it.increment(ec)) {
                    std::error_code kind;
                    if (!it->is_directory(kind)) {
                        if (top != 0 || it.depth() != 0 || !it->is_symlink(kind)) continue;
                        fs::path file = fs::canonical(it->path(), kind);
                        if (kind) file = fs::weakly_canonical(folder / fs::read_symlink(it->path(), kind), kind);
                        if (kind || !file.has_filename()) continue;
                        if (const int w = inotify_add_watch(in, file.parent_path().c_str(), kWhat); w >= 0) only[w].insert(file.filename().string()), n++;
                        continue;
                    }
                    if (it->is_symlink(kind)) { if (top == 0 && it.depth() == 0 && plugin(it->path())) tops.push_back(it->path()); else continue; }
                    if (const int w = inotify_add_watch(in, it->path().c_str(), kWhat); w >= 0) whole.insert(w), n++;
                }
            }
            for (const int w : whole) only.erase(w), before.erase(w);
            for (const auto& [w, names] : before) if (!only.count(w)) inotify_rm_watch(in, w);
            return true;
        };
        alignas(inotify_event) char events[16 << 10];
        auto ours = [&](ssize_t n) {
            for (ssize_t at = 0; at < n;) {
                const auto* e = (const inotify_event*)(events + at);
                at += (ssize_t)(sizeof *e + e->len);
                const auto it = only.find(e->wd);
                if (it == only.end() ? !(e->mask & IN_IGNORED) : !e->len || it->second.count(e->name)) return true;
            }
            return false;
        };
        for (bool again = true; in >= 0 && (!again || watch_all());) {
            const ssize_t n = read(in, events, sizeof events);
            again = false;
            if (n < 0 && errno == EINTR) continue;
            std::error_code ec;
            if (n <= 0) break;
            if (!ours(n)) continue;
            if (!fs::is_directory(folder, ec)) break;
            again = true;
            changed(false);
            usleep(100 * 1000);
        }
        if (in >= 0) close(in);
        changed(true);
    });
    if (!started) changed(true);
}
}  // namespace plat
