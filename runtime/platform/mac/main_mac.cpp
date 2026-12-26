// libcinder.dylib entry on macOS: the counterpart of core/vpcore.cpp's DllMain/vp_main.
// Loaded with DYLD_INSERT_LIBRARIES into Phoenix (see platform/mac/README.md). A constructor runs
// before Phoenix's main(); the real start happens on a thread of its own.
#include "core/js.h"
#include "core/platform.h"
#include "core/settings.h"
#include "core/broken.h"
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

#include "core/log.h"
#include "core/log_file.h"
#include "core/log_queue.h"
void cinder_import_vencord_file(const std::filesystem::path& dir);   // core/import_vencord.cpp
void gateway_mac_install();                                          // platform/mac/gateway_mac.cpp
void gateway_out_install();                                          // the same file
void http_mac_install();                                             // platform/mac/http_mac.cpp
void rest_mac_install();                                             // platform/mac/rest_mac.cpp
void notify_mac_install();                                           // platform/mac/notify_mac.mm
void settings_entry_mac_install();                                   // platform/mac/settings_entry_mac.cpp
bool context_menu_install();                                         // core/context_menu.cpp
bool toast_install(uint8_t* exe);                                    // platform/mac/toast_mac.cpp
bool notice_install(uint8_t* exe);                                   // platform/mac/notice_mac.cpp
bool frame_mac_install();                                            // platform/mac/frame_mac.mm
void decor_mac_install();                                            // platform/mac/decor_mac.cpp
void debug_mac_start();                                              // platform/mac/debug_mac.mm (test builds)
extern "C" bool cinder_patch_code(void* at, const void* bytes, size_t n);   // platform/mac/minhook_arm64.cpp

namespace {
FILE* g_log = nullptr;
int g_log_fd = -1;
// Function-local, like the folder below. Never freed: its thread runs until the process is gone.
LogQueue<>& log_q() { static LogQueue<>& q = *new LogQueue<>; return q; }
void log_write(const char* text, size_t n) { cinder_log_put(g_log_fd, text, n); }
struct LogEnd { ~LogEnd() { log_q().finish(); } } g_log_end;   // the process ends the normal way
// Function-local: the constructor runs before this file's dynamic initializers, which would
// otherwise reset a global path after the constructor set it.
std::filesystem::path& cinder_dir() {
    static std::filesystem::path dir;
    return dir;
}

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
    if (plat::read_file(cinder_dir() / "vp-symbols.json", text)) return text;
    return {};
}

bool g_have_map = false;
bool g_crash_reports_off = false;

// Phoenix's crash reporter uploads to Sentry with every loaded image listed, Cinder's included.
// Its gate (crash/mod.rs) has a "no DSN in this build" outcome: make the branch into it
// unconditional, before Phoenix's main() reaches the gate. Same result as phxpatch's
// crash-reports-off on Windows; Phoenix then logs "crash reports off".
// One branch per path through the CRASH_REPORTS variable: crash_reports_gate_branch, _2, _3...
bool crash_reports_off() {
    int patched = 0;
    for (int i = 0; i < 4; i++) {
        std::string name = i ? "crash_reports_gate_branch_" + std::to_string(i + 1) : "crash_reports_gate_branch";
        uint8_t* at = i ? cinder_symbol_opt(name.c_str()) : cinder_symbol(name.c_str());
        if (!at) break;
        uint32_t ins;
        memcpy(&ins, at, 4);
        if ((ins & 0xff00001fu) != 0x54000000u) return false;   // b.eq
        int64_t off = (int64_t)((uint64_t)((ins >> 5) & 0x7ffff) << 45) >> 43;   // imm19 * 4, signed
        uint32_t b = 0x14000000u | ((uint32_t)(off >> 2) & 0x3ffffffu);
        if (!cinder_patch_code(at, &b, 4)) return false;
        patched++;
    }
    return patched > 0;
}

// Runs in the constructor: the map, then the crash-report gate, before Phoenix starts.
void load_map_early() {
    uint8_t* exe = exe_image();
    std::string map = load_symbol_map();
    if (!exe || map.empty()) return;
    cinder_symbols_load(std::move(map), exe);
    g_have_map = true;
    g_crash_reports_off = crash_reports_off();
}

void install_hooks() {
    if (!g_have_map) {
        vp_log("cinder: no symbol map (vp-symbols.json), hooks off");
        return;
    }
    vp_log("cinder: crash reports %s", g_crash_reports_off ? "off (gate patched)" : "NOT turned off");
    // A crash in a hooked function would be reported with Cinder in it: no hooks unless the
    // reporter is off.
    if (!g_crash_reports_off) { vp_log("cinder: hooks off (crash reports could not be turned off)"); return; }
    uint8_t* exe = cinder_exe_base();
    if (MH_STATUS st = MH_Initialize(); st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) { vp_log("MH_Initialize failed"); return; }
    vp_log("cinder: Phoenix %s, image %p", *cinder_build() ? cinder_build() : "(unknown version)", (void*)exe);
    gateway_mac_install();
    http_mac_install();
    rest_mac_install();
    notify_mac_install();
    settings_entry_mac_install();
    context_menu_install();
    frame_mac_install();
    toast_install(exe);
    notice_install(exe);
    decor_mac_install();
}

void cinder_main() {
    if (cinder_dir().empty()) return;
    cinder_settings_init(cinder_dir() / "settings.json");
    cinder_broken_apply(cinder_dir());   // (the constructor loaded the map)
    msglog_open(cinder_dir() / "msglog.jsonl");
    // What Discord sends, before the plugins load: a login that isn't seen isn't filtered (core/js.cpp).
    if (g_have_map && g_crash_reports_off && MH_Initialize() == MH_OK && !getenv("CINDER_GW_PASSTHRU")) gateway_out_install();
    if (!cinder_js_init(cinder_dir() / "userplugins")) vp_log("js: runtime failed to start, JS plugins off");
    cinder_import_vencord_file(cinder_dir());
    vp_log("cinder loaded (macOS): pid=%d", (int)getpid());
    install_hooks();
    debug_mac_start();
    cinder_user_native_start();   // (nothing is loaded here yet: the page of a plugin with C++ says so)
    cinder_js_start();
}

bool g_log_ids = false;   // log-ids.txt is there: ids are shown

void open_log(const std::filesystem::path& dir) {
    if (FILE* f = fopen((dir / "log-ids.txt").c_str(), "rb")) { g_log_ids = true; fclose(f); }
    std::vector<std::string> refused;
    g_log = cinder_log_open(dir, "cinder.log", g_log_ids, CinderLogUse::alone, &refused);
    if (g_log) {
        g_log_fd = fileno(g_log);
        log_q().open(log_write);
        log_q().start();
    }
    for (const std::string& name : refused) vp_log("logs: %s isn't a plain file or folder of Cinder's: it is left as it is, and nothing is written to it", name.c_str());
}

bool g_start_main = false;   // constant-initialised: set by the constructor, read by init_last.cpp's

// Runs as the first of libcinder's initialisers: dyld runs this file's constructor before the
// dynamic initialisers of every file linked after it (settings.cpp, symbols.cpp, native_page.cpp,
// the toast, notice and ui_inject files...). cinder_main must not start here: on a thread of its
// own it raced them, and when it won, settings.cpp's initialiser reset the settings it had just
// loaded (an empty path: every plugin read as its default, PlatformIndicators off). The thread
// starts from platform/mac/init_last.cpp, which build.sh links last, so every initialiser has run.
__attribute__((constructor)) void cinder_ctor() {
    // Helpers Phoenix starts must not load Cinder: clear the variable before any of them exists.
    if (const char* v = getenv("DYLD_INSERT_LIBRARIES"); v && strstr(v, "libcinder")) unsetenv("DYLD_INSERT_LIBRARIES");
    if (!is_phoenix_main()) return;
    cinder_dir() = plat::data_dir();
    if (cinder_dir().empty()) return;
    // Phoenix is single-instance: a second process hands its arguments over and exits. Only the
    // first one gets Cinder (Windows: the Local\CinderCore mutex), and the log: a second one would start it
    // again, and say what is in it for the first one, which goes on writing.
    const bool first = cinder_take_lock(cinder_dir() / "cinder.lock") == CinderLock::mine;
    if (first) open_log(cinder_dir());
    load_map_early();   // for the second one too: it turns Phoenix's crash reports off
    g_start_main = first;
}
}  // namespace

// Called by the last initialiser of libcinder (platform/mac/init_last.cpp).
extern "C" void cinder_mac_start_main() {
    static bool started = false;
    if (!g_start_main || started) return;
    started = true;
    plat::start_thread(1 << 20, cinder_main);
}

void vp_log(const char* fmt, ...) {
    if (!g_log) return;
    std::lock_guard<std::mutex> lk(log_q().mu);
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    struct tm t{};
    localtime_r(&tv.tv_sec, &t);
    static char line[16384];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(line, sizeof line, fmt, ap);
    va_end(ap);
    if (n < 0) n = snprintf(line, sizeof line, "(a line that could not be written: %s)", fmt);
    size_t len = cinder_log_clean(line, (size_t)n < sizeof line ? (size_t)n : sizeof line - 1, g_log_ids);
    char at[16];
    snprintf(at, sizeof at, "%02d:%02d:%02d.%03d ", t.tm_hour % 24, t.tm_min % 60, t.tm_sec % 100, (int)(tv.tv_usec / 1000) % 1000);
    log_q().add(at, strlen(at), line, len);
}
void cinder_log_flush() { if (g_log) log_q().flush(); }
