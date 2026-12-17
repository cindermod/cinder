// libcinder.dylib entry on macOS: the counterpart of core/vpcore.cpp's DllMain/vp_main.
// Loaded with DYLD_INSERT_LIBRARIES into Phoenix (see platform/mac/README.md). A constructor runs
// before Phoenix's main(); the real start happens on a thread of its own.
#include "core/js.h"
#include "core/platform.h"
#include "core/settings.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <dlfcn.h>
#include <mach-o/loader.h>
#include "plugins/messageLogger/logger.h"
#include <crt_externs.h>
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <sys/file.h>
#include <sys/time.h>
#include <unistd.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <mutex>
#include <string>
#include <thread>

void vp_log(const char* fmt, ...);
void cinder_import_vencord_file(const std::filesystem::path& dir);   // core/import_vencord.cpp
void gateway_mac_install();                                          // platform/mac/gateway_mac.cpp

namespace {
FILE* g_log = nullptr;
std::mutex g_log_mu;
std::filesystem::path g_dir;

std::string exe_path() {
    uint32_t n = 0;
    _NSGetExecutablePath(nullptr, &n);
    std::string p(n, '\0');
    if (_NSGetExecutablePath(p.data(), &n) != 0) return {};
    p.resize(strlen(p.c_str()));
    return p;
}

// Phoenix's own process: the app's main executable, not a helper started from it (they inherit
// DYLD_INSERT_LIBRARIES unless it is cleared, which the constructor does) or a crash reporter.
bool is_phoenix_main() {
    std::string exe = exe_path();
    const char* tail = "/Contents/MacOS/Discord";
    if (exe.size() < strlen(tail) || exe.compare(exe.size() - strlen(tail), std::string::npos, tail) != 0) return false;
    int argc = *_NSGetArgc();
    char** argv = *_NSGetArgv();
    for (int i = 1; i < argc; i++)
        if (strncmp(argv[i], "--type=", 7) == 0) return false;
    return true;
}

// Phoenix's executable image (the symbol map's rvas are relative to it). Image 0 is not it when
// Cinder is inserted with DYLD_INSERT_LIBRARIES: look for the MH_EXECUTE one.
uint8_t* exe_image() {
    for (uint32_t i = 0, n = _dyld_image_count(); i < n; i++) {
        const mach_header* h = _dyld_get_image_header(i);
        if (h && h->filetype == MH_EXECUTE) return (uint8_t*)h;
    }
    return nullptr;
}

// vp-symbols.json beside libcinder.dylib (the installer writes both), else in Cinder's folder.
std::string load_symbol_map() {
    Dl_info info{};
    std::string text;
    if (dladdr((void*)&exe_image, &info) && info.dli_fname &&
        plat::read_file(std::filesystem::path(info.dli_fname).parent_path() / "vp-symbols.json", text))
        return text;
    if (plat::read_file(g_dir / "vp-symbols.json", text)) return text;
    return {};
}

void install_hooks() {
    uint8_t* exe = exe_image();
    std::string map = load_symbol_map();
    if (!exe || map.empty()) {
        vp_log("cinder: no symbol map (vp-symbols.json), hooks off");
        return;
    }
    cinder_symbols_load(std::move(map), exe);
    if (MH_Initialize() != MH_OK) { vp_log("MH_Initialize failed"); return; }
    vp_log("cinder: Phoenix %s, image %p", *cinder_build() ? cinder_build() : "(unknown version)", (void*)exe);
    gateway_mac_install();
}

void cinder_main() {
    g_dir = plat::data_dir();
    if (g_dir.empty()) return;
    g_log = fopen((g_dir / "cinder.log").c_str(), "a");
    // Phoenix is single-instance: a second process hands its arguments over and exits. Only the
    // first one gets Cinder (Windows: the Local\CinderCore mutex).
    int lock = open((g_dir / "cinder.lock").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) != 0) {
        vp_log("cinder: another Cinder process holds the lock (pid=%d), staying inactive", (int)getpid());
        return;
    }
    cinder_settings_init(g_dir / "settings.json");
    msglog_open(g_dir / "msglog.jsonl");
    if (!cinder_js_init(g_dir / "userplugins")) vp_log("js: runtime failed to start, JS plugins off");
    cinder_import_vencord_file(g_dir);
    vp_log("cinder loaded (macOS): pid=%d exe=%s", (int)getpid(), exe_path().c_str());
    install_hooks();
    cinder_js_start();
}

__attribute__((constructor)) void cinder_ctor() {
    // Helpers Phoenix starts must not load Cinder: clear the variable before any of them exists.
    if (const char* v = getenv("DYLD_INSERT_LIBRARIES"); v && strstr(v, "libcinder")) unsetenv("DYLD_INSERT_LIBRARIES");
    if (!is_phoenix_main()) return;
    plat::start_thread(1 << 20, cinder_main);
}
}  // namespace

void vp_log(const char* fmt, ...) {
    if (!g_log) return;
    std::lock_guard<std::mutex> lk(g_log_mu);
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    struct tm t{};
    localtime_r(&tv.tv_sec, &t);
    fprintf(g_log, "%02d:%02d:%02d.%03d ", t.tm_hour, t.tm_min, t.tm_sec, (int)(tv.tv_usec / 1000));
    va_list ap;
    va_start(ap, fmt);
    vfprintf(g_log, fmt, ap);
    va_end(ap);
    fputc('\n', g_log);
    fflush(g_log);
}
