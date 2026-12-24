// Linux counterparts of the Windows-only runtime files: core/fetch.cpp (WinHTTP), core/notify.cpp
// (tray balloons), core/links.cpp (opening links), core/crashlog.cpp (vectored handler) and
// ui/settings_ui.cpp (the Win32 Cinder Settings window), plus the desktop helpers in os.h.
#include <windows.h>
#include "platform/linux/os.h"
#include "core/fetch.h"
#include "core/notify.h"
#include <dlfcn.h>
#include <fcntl.h>
#include <spawn.h>
#include <sys/inotify.h>
#include <sys/wait.h>
#include <unistd.h>
#include <strings.h>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>
#include <set>
#include <thread>
#include <vector>

extern "C" char** environ;
#include "core/log.h"

// ---------------------------------------------------------------- processes
// The environment for programs Cinder starts: Phoenix's, without the preload (the runtime's
// constructor already removed it from this process, this is belt and braces for LD_PRELOAD set
// again later by someone else).
static std::vector<char*> child_env() {
    std::vector<char*> env;
    for (char** e = environ; e && *e; e++)
        if (strncmp(*e, "LD_PRELOAD=", 11) != 0 && strncmp(*e, "CINDER_TARGET=", 14) != 0) env.push_back(*e);
    env.push_back(nullptr);
    return env;
}

#if defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 34))
#define CINDER_SPAWN_CLOSEFROM 1
// Cleared when closing them fails: glibc closes with close_range (Linux 5.9), else by listing
// /proc/self/fd, and fails the whole spawn when it can do neither. Phoenix's distros all ship 5.9+
// with /proc, so this is for odd sandboxes: there the program still starts, with the descriptors.
static std::atomic<bool> g_closefrom{true};
#endif

static int spawn_once(const char* const* argv, int in_fd, int out_fd, int devnull, bool closefrom, pid_t* pid) {
    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_adddup2(&fa, in_fd >= 0 ? in_fd : devnull, 0);
    posix_spawn_file_actions_adddup2(&fa, out_fd >= 0 ? out_fd : devnull, 1);
    posix_spawn_file_actions_adddup2(&fa, devnull, 2);
#ifdef CINDER_SPAWN_CLOSEFROM
    // Phoenix's own descriptors that aren't close-on-exec stay out of the child (a spawned
    // speech-dispatcher outlives Discord holding them otherwise). glibc 2.34; Phoenix needs 2.35.
    if (closefrom) posix_spawn_file_actions_addclosefrom_np(&fa, 3);
#else
    (void)closefrom;
#endif
    std::vector<char*> env = child_env();
    int rc = posix_spawnp(pid, argv[0], &fa, nullptr, (char* const*)argv, env.data());
    posix_spawn_file_actions_destroy(&fa);
    return rc;
}

static bool spawn(const char* const* argv, int in_fd, int out_fd, pid_t* pid) {
    int devnull = open("/dev/null", O_RDWR | O_CLOEXEC);
#ifdef CINDER_SPAWN_CLOSEFROM
    bool closefrom = g_closefrom.load();
#else
    bool closefrom = false;
#endif
    int rc = spawn_once(argv, in_fd, out_fd, devnull, closefrom, pid);
#ifdef CINDER_SPAWN_CLOSEFROM
    // A failed spawn never ran the program (glibc reports the child's error before exec), so one
    // more try without closing is safe. A program that isn't there fails both. Out of memory or
    // processes (clone's own errors) is not a closing failure, so it doesn't turn closing off.
    if (rc != 0 && rc != EAGAIN && rc != ENOMEM && closefrom && spawn_once(argv, in_fd, out_fd, devnull, false, pid) == 0) {
        if (g_closefrom.exchange(false))
            vp_log("spawn: could not close inherited descriptors (%s), starting programs without that", strerror(rc));
        rc = 0;
    }
#endif
    if (devnull >= 0) close(devnull);
    return rc == 0;
}

bool os_spawn(const char* const* argv, const std::string* input) {
    int p[2] = {-1, -1};
    if (input && pipe2(p, O_CLOEXEC) != 0) return false;
    pid_t pid;
    bool ok = spawn(argv, input ? p[0] : -1, -1, &pid);
    if (input) {
        close(p[0]);
        if (ok) {
            size_t done = 0;
            while (done < input->size()) {
                ssize_t n = write(p[1], input->data() + done, input->size() - done);
                if (n <= 0) break;
                done += (size_t)n;
            }
        }
        close(p[1]);
    }
    if (ok) std::thread([pid] { int st; waitpid(pid, &st, 0); }).detach();   // reap it
    return ok;
}

std::string os_run(const char* const* argv, int* status) {
    int p[2];
    if (pipe2(p, O_CLOEXEC) != 0) { if (status) *status = -1; return ""; }
    pid_t pid;
    if (!spawn(argv, -1, p[1], &pid)) { close(p[0]); close(p[1]); if (status) *status = -1; return ""; }
    close(p[1]);
    std::string out;
    char buf[4096];
    ssize_t n;
    while ((n = read(p[0], buf, sizeof buf)) > 0) out.append(buf, (size_t)n);
    close(p[0]);
    int st = 0;
    waitpid(pid, &st, 0);
    if (status) *status = WIFEXITED(st) ? WEXITSTATUS(st) : -1;
    return out;
}

static bool have(const char* prog) {
    const char* path = getenv("PATH");
    std::string p = path ? path : "/usr/bin:/bin";
    size_t a = 0;
    while (a <= p.size()) {
        size_t b = p.find(':', a);
        if (b == std::string::npos) b = p.size();
        std::string f = p.substr(a, b - a) + "/" + prog;
        if (access(f.c_str(), X_OK) == 0) return true;
        a = b + 1;
    }
    return false;
}

// ---------------------------------------------------------------- desktop helpers (os.h)
bool os_clipboard_set(const std::string& text) {
    bool wayland = getenv("WAYLAND_DISPLAY") != nullptr;
    if (wayland && have("wl-copy")) { const char* a[] = {"wl-copy", nullptr}; return os_spawn(a, &text); }
    if (have("xclip")) { const char* a[] = {"xclip", "-selection", "clipboard", nullptr}; return os_spawn(a, &text); }
    if (have("xsel")) { const char* a[] = {"xsel", "--clipboard", "--input", nullptr}; return os_spawn(a, &text); }
    vp_log("copy: no clipboard program (wl-copy, xclip or xsel)");
    return false;
}

std::string os_pick_file_ex(bool save, const std::string& title, const std::string& name, const std::string& filter,
                            std::string& error) {
    int st = -1;
    std::string out;
    if (have("zenity")) {
        std::vector<std::string> args = {"zenity", "--file-selection", "--title=" + title};
        if (save) { args.push_back("--save"); args.push_back("--confirm-overwrite"); }
        if (!name.empty()) args.push_back("--filename=" + name);
        if (!filter.empty()) { args.push_back("--file-filter=" + filter); args.push_back("--file-filter=*"); }
        std::vector<const char*> a;
        for (auto& x : args) a.push_back(x.c_str());
        a.push_back(nullptr);
        out = os_run(a.data(), &st);
    } else if (have("kdialog")) {
        std::string start = name.empty() ? "." : name;
        const char* a[] = {"kdialog", "--title", title.c_str(), save ? "--getsavefilename" : "--getopenfilename",
                           start.c_str(), filter.empty() ? nullptr : filter.c_str(), nullptr};
        out = os_run(a, &st);
    } else {
        error = "no file dialog program (zenity or kdialog)";
        return "";
    }
    while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
    if (st != 0) return "";   // cancelled
    return out;
}

std::string os_pick_file(const std::string& title, std::string& error) {
    return os_pick_file_ex(false, title, "", "", error);
}

bool os_app_focused() { return false; }

// os_decode_image: platform/linux/image.cpp.

// ---------------------------------------------------------------- notify.h
// notify-send (libnotify). A click on the notification runs on_click, as on Windows: with a
// "default" action (what notification servers run for a click on the notification itself),
// notify-send waits until the notification is closed and prints "default" if it was clicked. That
// needs libnotify 0.7.10+ (--action) and keeps a thread and a notify-send process per waiting
// notification, so at most kMaxWaiting wait at once; the rest are shown without a click. "--" keeps
// a title or body that starts with "-" from being read as an option.
namespace {
constexpr int kMaxWaiting = 8;
std::atomic<int> g_waiting{0};

bool notify_send_has_actions() {
    static bool yes = false;
    static std::once_flag once;
    std::call_once(once, [] {
        const char* a[] = {"notify-send", "--help", nullptr};
        int st = -1;
        yes = os_run(a, &st).find("--action") != std::string::npos;
    });
    return yes;
}
}  // namespace

void cinder_notify(const std::string& title, const std::string& body, std::function<void()> on_click) {
    if (!have("notify-send")) {
        static std::once_flag once;
        std::call_once(once, [] { vp_log("notify: no notify-send (libnotify), notifications off"); });
        return;
    }
    bool wait = on_click && notify_send_has_actions();
    if (wait && g_waiting.fetch_add(1) >= kMaxWaiting) {
        g_waiting--;
        wait = false;
    }
    if (!wait) {
        const char* a[] = {"notify-send", "--app-name=Cinder", "--", title.c_str(), body.c_str(), nullptr};
        os_spawn(a);
        return;
    }
    std::thread([title, body, on_click = std::move(on_click)] {
        const char* a[] = {"notify-send", "--app-name=Cinder", "--action=default=Open", "--", title.c_str(), body.c_str(), nullptr};
        int st = -1;
        std::string out = os_run(a, &st);
        g_waiting--;
        while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
        if (st == 0 && out == "default") on_click();
    }).detach();
}

// ---------------------------------------------------------------- links (core/links.cpp on Windows)
void cinder_open_url_direct(const std::string& u) {
    const char* a[] = {"xdg-open", u.c_str(), nullptr};
    if (!os_spawn(a)) vp_log("links: xdg-open could not start");
}
// Key history comes from Phoenix's window messages on Windows; not tracked on Linux.
bool cinder_key_pressed_within(int, unsigned) { return false; }
// Plugin keybinds (core/links.cpp on Windows): not ported, so plugins get no onKeyDown here.
void cinder_key_want(int, int, bool) {}
void cinder_set_key_listener(void (*)(int, int, bool)) {}

// ---------------------------------------------------------------- crash log / settings window
void crashlog_install() {}   // faults outside guarded blocks go to Phoenix's own crash handler
void settings_ui_start() {}
void settings_ui_show(const char*) {
    vp_log("settings: the Cinder Settings window is Windows-only; use the Cinder pages in Discord's User Settings");
}

// ---------------------------------------------------------------- fetch.h through libcurl
// libcurl is loaded when first needed (dlopen), so a system without it only loses fetch().
namespace {
using CURL = void;
struct curl_slist;
struct Curl {
    int (*global_init)(long);
    CURL* (*easy_init)();
    int (*easy_setopt)(CURL*, int, ...);
    int (*easy_perform)(CURL*);
    int (*easy_getinfo)(CURL*, int, ...);
    void (*easy_cleanup)(CURL*);
    const char* (*easy_strerror)(int);
    curl_slist* (*slist_append)(curl_slist*, const char*);
    void (*slist_free_all)(curl_slist*);
    bool ok = false;
};
enum {
    CURLOPT_WRITEDATA = 10001, CURLOPT_URL = 10002, CURLOPT_POSTFIELDS = 10015, CURLOPT_USERAGENT = 10018,
    CURLOPT_HTTPHEADER = 10023, CURLOPT_HEADERDATA = 10029, CURLOPT_CUSTOMREQUEST = 10036,
    CURLOPT_ACCEPT_ENCODING = 10102, CURLOPT_TIMEOUT = 13, CURLOPT_SSLVERSION = 32, CURLOPT_NOBODY = 44, CURLOPT_FOLLOWLOCATION = 52,
    CURLOPT_MAXREDIRS = 68,
    CURLOPT_CONNECTTIMEOUT = 78, CURLOPT_NOSIGNAL = 99, CURLOPT_PROTOCOLS_STR = 10318, CURLOPT_REDIR_PROTOCOLS_STR = 10319,
    CURLOPT_PROTOCOLS = 181, CURLOPT_REDIR_PROTOCOLS = 182,
    CURLOPT_WRITEFUNCTION = 20011, CURLOPT_HEADERFUNCTION = 20079, CURLOPT_POSTFIELDSIZE_LARGE = 30120,
    CURLINFO_RESPONSE_CODE = 0x200002,
};
Curl& curl() {
    static Curl c;
    static std::once_flag once;
    std::call_once(once, [] {
        void* h = dlopen("libcurl.so.4", RTLD_NOW | RTLD_LOCAL);
        if (!h) h = dlopen("libcurl.so", RTLD_NOW | RTLD_LOCAL);
        if (!h) { vp_log("fetch: libcurl not found, fetch off"); return; }
#define L(f, n) c.f = (decltype(c.f))dlsym(h, n); if (!c.f) { vp_log("fetch: libcurl lacks %s", n); return; }
        L(global_init, "curl_global_init") L(easy_init, "curl_easy_init") L(easy_setopt, "curl_easy_setopt")
        L(easy_perform, "curl_easy_perform") L(easy_getinfo, "curl_easy_getinfo") L(easy_cleanup, "curl_easy_cleanup")
        L(easy_strerror, "curl_easy_strerror") L(slist_append, "curl_slist_append") L(slist_free_all, "curl_slist_free_all")
#undef L
        c.global_init(3);   // CURL_GLOBAL_ALL
        c.ok = true;
    });
    return c;
}

size_t on_body(char* p, size_t sz, size_t n, void* ud) {
    auto* r = (FetchResult*)ud;
    if (r->body.size() + sz * n > (64u << 20)) { r->error = "response too large"; return 0; }
    r->body.append(p, sz * n);
    return sz * n;
}
size_t on_header(char* p, size_t sz, size_t n, void* ud) {
    auto* r = (FetchResult*)ud;
    std::string line(p, sz * n);
    if (line.rfind("HTTP/", 0) == 0) r->headers.clear();   // a redirect's response starts over
    r->headers += line;
    return sz * n;
}

// Limits what a request (or its redirects) may use. The options that take names came with libcurl 7.85;
// an older one refuses them and takes bits (CURLPROTO_*). False: it takes neither, so there is no limit.
bool limit_protocols(Curl& c, CURL* h, int by_name, const char* names, int by_bits, long bits) {
    return c.easy_setopt(h, by_name, names) == 0 || c.easy_setopt(h, by_bits, bits) == 0;
}

// Once per option and run: it is the same for every request that needs the option.
void log_refused(int option) {
    static std::mutex lock;
    static std::set<int> said;
    std::lock_guard<std::mutex> l(lock);
    if (said.insert(option).second) vp_log("fetch: libcurl refused option %d, so requests that need it are not sent", option);
}

FetchResult run(const std::string& method, const std::string& url,
                const std::vector<std::pair<std::string, std::string>>& headers, const std::string& body, bool follow) {
    FetchResult r;
    if (url.rfind("https://", 0) != 0 && url.rfind("http://", 0) != 0) { r.error = "only http(s)"; return r; }
    Curl& c = curl();
    if (!c.ok) { r.error = "libcurl not available"; return r; }
    CURL* h = c.easy_init();
    if (!h) { r.error = "curl_easy_init failed"; return r; }
    curl_slist* hs = nullptr;
    bool typed = false;
    for (auto& [k, v] : headers) {
        hs = c.slist_append(hs, (k + ": " + v).c_str());
        typed |= strcasecmp(k.c_str(), "content-type") == 0;
    }
    // A POST or PUT without a body says so ("Content-Length: 0"), as in a browser: some servers refuse one that says
    // nothing (411). libcurl would then call the nothing a form, so that header is left out unless the caller gave it.
    const bool empty_body = body.empty() && (method == "POST" || method == "PUT");
    if (empty_body && !typed) hs = c.slist_append(hs, "Content-Type:");
    int refused = 0;   // an option the request must not go out without
    auto must = [&](int option, auto value) { if (c.easy_setopt(h, option, value) != 0 && !refused) refused = option; };
    must(CURLOPT_URL, url.c_str());
    must(CURLOPT_NOSIGNAL, 1L);
    must(CURLOPT_CONNECTTIMEOUT, 10L);
    must(CURLOPT_TIMEOUT, 60L);
    must(CURLOPT_SSLVERSION, 6L);   // CURL_SSLVERSION_TLSv1_2: that or newer
    if (!limit_protocols(c, h, CURLOPT_PROTOCOLS_STR, "http,https", CURLOPT_PROTOCOLS, 1L | 2L)) refused = CURLOPT_PROTOCOLS;
    bool redirects = follow && fetch_can_follow(method, url, headers, body);
    if (redirects && !limit_protocols(c, h, CURLOPT_REDIR_PROTOCOLS_STR, "https", CURLOPT_REDIR_PROTOCOLS, 2L)) {
        static std::once_flag said;
        std::call_once(said, [] { vp_log("fetch: this libcurl can't limit redirects to https, so none are followed"); });
        redirects = false;
    }
    must(CURLOPT_FOLLOWLOCATION, redirects ? 1L : 0L);
    must(CURLOPT_MAXREDIRS, 10L);   // (WinHTTP's limit; before libcurl 8.3 there is none)
    if (method == "HEAD") must(CURLOPT_NOBODY, 1L);
    else if (method != "GET") must(CURLOPT_CUSTOMREQUEST, method.c_str());
    if (!body.empty() || empty_body) {
        must(CURLOPT_POSTFIELDS, body.data());
        must(CURLOPT_POSTFIELDSIZE_LARGE, (long long)body.size());
    }
    if (hs) must(CURLOPT_HTTPHEADER, hs);
    must(CURLOPT_WRITEFUNCTION, &on_body);
    must(CURLOPT_WRITEDATA, &r);
    must(CURLOPT_HEADERFUNCTION, &on_header);
    must(CURLOPT_HEADERDATA, &r);
    c.easy_setopt(h, CURLOPT_USERAGENT, "Cinder");   // (these two may be missing)
    c.easy_setopt(h, CURLOPT_ACCEPT_ENCODING, "");
    int rc = refused ? 0 : c.easy_perform(h);
    if (refused) {
        log_refused(refused);
        r.error = "libcurl refused option " + std::to_string(refused);
    } else if (rc == 0) {
        long status = 0;
        c.easy_getinfo(h, CURLINFO_RESPONSE_CODE, &status);
        r.status = (int)status;
    } else {
        if (r.error.empty()) r.error = std::string("request failed (") + c.easy_strerror(rc) + ")";
        r.status = 0;
    }
    if (hs) c.slist_free_all(hs);
    c.easy_cleanup(h);
    return r;
}
}  // namespace

namespace {
void start(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
           std::string body, std::function<void(FetchResult)> done, bool follow) {
    struct Job {
        std::string method, url, body;
        std::vector<std::pair<std::string, std::string>> headers;
        std::function<void(FetchResult)> done;
        bool follow;
    };
    auto j = std::make_shared<Job>(Job{std::move(method), std::move(url), std::move(body), std::move(headers), std::move(done), follow});
    try {
        std::thread([j] { j->done(run(j->method, j->url, j->headers, j->body, j->follow)); }).detach();
    } catch (...) {
        FetchResult r;
        r.error = "no thread";
        j->done(r);
    }
}
}  // namespace

void cinder_fetch(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                  std::string body, std::function<void(FetchResult)> done) {
    start(std::move(method), std::move(url), std::move(headers), std::move(body), std::move(done), true);
}
void cinder_fetch_no_redirect(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                              std::string body, std::function<void(FetchResult)> done) {
    start(std::move(method), std::move(url), std::move(headers), std::move(body), std::move(done), false);
}

// ---------------------------------------------------------------- research probes / pre-hooks
// core/prehook.cpp builds Windows-ABI stubs (rcx, rdx, r8, r9) and core/probe.cpp uses them for
// research; neither is in the Linux build. A pre-hook asked for is not available.
void* make_prehook_stub(void*, uintptr_t, void**) { return nullptr; }

// --- discord:// links. Phoenix (re)writes $XDG_DATA_HOME/applications/
// <desktop id>.url-handler.desktop (com.discord.libdiscord) on every start, with Exec= its own executable, so a
// link would start Discord without Cinder. While Cinder runs, that file is put back to the Cinder
// launcher (CINDER_LAUNCHER, set by the launcher script) whenever it changes. Nothing happens
// when Discord was started without the launcher.
// A second program that wants the file for itself (another Cinder, say) would answer each write with one of its own:
// after kRewrites in kRewritesIn it gets to keep it, until Discord starts again.
namespace {
constexpr int kRewrites = 5;
constexpr std::chrono::seconds kRewritesIn{60};

std::string apps_dir() {
    const char* x = getenv("XDG_DATA_HOME");
    if (x && *x) return std::string(x) + "/applications";
    const char* h = getenv("HOME");
    return h ? std::string(h) + "/.local/share/applications" : std::string();
}

// The desktop id the installer took over (CINDER_DESKTOP_ID from the launcher; Phoenix's own by default).
std::string g_desktop_id = "com.discord.libdiscord";

// Whether it wrote the file.
bool restore_url_handler(const std::string& dir, const std::string& launcher) {
    std::string path = dir + "/" + g_desktop_id + ".url-handler.desktop";
    std::string want =
        "[Desktop Entry]\nType=Application\nName=Discord URL Handler\nNoDisplay=true\n"
        "Exec=\"" + launcher + "\" %u\nTryExec=" + launcher + "\nIcon=" + g_desktop_id + "\n"
        "MimeType=x-scheme-handler/discord;\nTerminal=false\nX-Discord-Phoenix-Url-Handler=true\n"
        "X-Cinder=true\n";   // same bytes as patcher/linux.py URL_HANDLER
    std::string have;
    if (FILE* f = fopen(path.c_str(), "rb")) {
        char buf[4096]; size_t n;
        while ((n = fread(buf, 1, sizeof buf, f)) > 0) have.append(buf, n);
        fclose(f);
    }
    if (have == want) return false;
    std::string tmp = path + ".cinder";
    FILE* f = fopen(tmp.c_str(), "wb");
    if (!f) return false;
    bool whole = fwrite(want.data(), 1, want.size(), f) == want.size();
    whole = fclose(f) == 0 && whole;   // (a full disk may only say so here)
    if (!whole || rename(tmp.c_str(), path.c_str()) != 0) {
        vp_log("links: could not write the discord:// handler (%s)", strerror(errno));
        unlink(tmp.c_str());
        return false;
    }
    vp_log("links: discord:// handler pointed back at %s", launcher.c_str());
    const char* a[] = {"update-desktop-database", dir.c_str(), nullptr};
    os_spawn(a);
    return true;
}
}  // namespace

void links_install() {
    const char* l = getenv("CINDER_LAUNCHER");
    if (!l || !*l || access(l, X_OK) != 0) return;
    if (const char* id = getenv("CINDER_DESKTOP_ID")) {
        if (!*id) return;   // --desktop-id none: Cinder leaves the menu entries alone
        g_desktop_id = id;
    }
    std::string launcher = l, dir = apps_dir();
    if (dir.empty()) return;
    std::thread([launcher, dir] {
        std::chrono::steady_clock::time_point wrote[kRewrites];
        int writes = restore_url_handler(dir, launcher);
        if (writes) wrote[0] = std::chrono::steady_clock::now();
        int fd = inotify_init1(IN_CLOEXEC);
        if (fd < 0 || inotify_add_watch(fd, dir.c_str(), IN_CLOSE_WRITE | IN_MOVED_TO) < 0) return;
        alignas(inotify_event) char buf[4096];
        for (;;) {
            ssize_t n = read(fd, buf, sizeof buf);
            if (n <= 0) { if (errno == EINTR) continue; return; }
            for (char* p = buf; p < buf + n;) {
                auto* ev = (inotify_event*)p;
                if (ev->len && g_desktop_id + ".url-handler.desktop" == ev->name) {
                    usleep(200 * 1000);   // let a writer finish its rename/update-desktop-database
                    if (restore_url_handler(dir, launcher)) {
                        const auto now = std::chrono::steady_clock::now();
                        auto& oldest = wrote[writes++ % kRewrites];
                        if (writes > kRewrites && now - oldest < kRewritesIn) {
                            vp_log("links: another program keeps changing the discord:// handler, it is left as it is until the next start");
                            close(fd);
                            return;
                        }
                        oldest = now;
                    }
                }
                p += sizeof(inotify_event) + ev->len;
            }
        }
    }).detach();
}
