// See updater_native.h. Files (all in plat::data_dir(), written by launcher/updater.py unless said):
//   update.json          the update state, read only here
//   update-request.json  {"action", "at"}: written here, taken (and deleted) by the watcher
//   launcher.json        the launcher's settings; "updates" is changed here, everything else kept
//   discord-end.json     when the Discord that is open stops working, and whether a newer one is ready (launcher/cinder.py tell_end)
//   discord-request.json {"action", "at"}: written here, taken by the watcher, also with "updates" off
//   app\Cinder.exe       the installed launcher (absent in a dev setup: nothing to update)
// Windows: the launcher's watcher (launcher/cinder.py --watch, there while Discord is open) takes requests. Linux (a release
// install of the one-line installer: install.sh saved, app/patcher/linux_update.py there): there is
// no watcher, so each request starts `linux.py --update-check` (patcher/linux_update.py), and
// Restart starts a helper that waits for Discord to close, installs the staged release and starts
// Cinder's launcher ($CINDER_LAUNCHER) again. macOS has no self-update yet (docs/updater.md): there
// the natives say {supported: false} and do nothing.
#include "core/updater_native.h"
#include "core/file_writer.h"
#include "core/js.h"
#include "core/json_get.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "json.hpp"
#include <ctime>
#include <string>
#ifdef _WIN32
#include <windows.h>
#elif defined(__linux__)
#include <cstdlib>
#include <unistd.h>
#include "platform/linux/os.h"
#endif


namespace {
using nlohmann::json;
namespace fs = std::filesystem;

std::string str_arg(JSContext* ctx, int argc, JSValueConst* argv, int i) {
    if (i >= argc) return {};
    size_t n = 0;
    const char* s = JS_ToCStringLen(ctx, &n, argv[i]);
    std::string out = s ? std::string(s, n) : std::string();
    if (s) JS_FreeCString(ctx, s);
    return out;
}

// The release a button showed: version characters only ("" for anything else), starting with a digit
// so that a command line never takes it for an option.
std::string release_arg(JSContext* ctx, int argc, JSValueConst* argv, int i) {
    std::string v = i < argc && JS_IsString(argv[i]) ? str_arg(ctx, argc, argv, i) : std::string();
    bool ok = !v.empty() && v.size() <= 64 && v[0] >= '0' && v[0] <= '9' && v.find_first_not_of(
        "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz.+-") == std::string::npos;
    return ok ? v : std::string();
}

// launcher.json and update.json can be edited by hand: read every field by its type, never throw.
std::string str_of(const json& j, const char* key, const std::string& def = {}) {
    auto it = j.find(key);
    return it != j.end() && it->is_string() ? it->get<std::string>() : def;
}
bool bool_of(const json& j, const char* key) {
    auto it = j.find(key);
    return it != j.end() && it->is_boolean() && it->get<bool>();
}
bool path_exists(const fs::path& p) {
    std::error_code ec;
    return !p.empty() && fs::exists(p, ec);
}
bool g_watcher_in_our_job = false;   // the watcher we started could not leave Discord's job object

json read_json(const fs::path& p) {
    std::string s;
    if (p.empty() || !plat::read_file(p, s)) return json::object();
    json j = json_file(s, true);
    return j.is_object() ? j : json::object();
}

#if defined(_WIN32) || defined(__linux__)
constexpr bool kSupported = true;
#else
constexpr bool kSupported = false;
#endif

fs::path home() { return plat::data_dir(); }

// launcher.json's "updates", as launcher/updater.py takes it (mode_now, on Linux the one in patcher/linux_update.py). chosen:
// whether there is one. A value nobody knows, or a file that is there but can't be read, is never more automatic than "notify".
std::string update_mode(bool* chosen = nullptr, bool* handles_links = nullptr) {
    if (handles_links) *handles_links = false;
    if (chosen) *chosen = true;
    fs::path h = home();
    std::string text;
    json cfg = json::object();
    bool there = !h.empty() && path_exists(h / "launcher.json");
#ifdef __linux__
    std::error_code ec;
    there = there || fs::is_symlink(h / "launcher.json", ec);   // (one that leads nowhere)
#endif
    if (there) {
        if (!plat::read_file(h / "launcher.json", text)) return "notify";
        cfg = json::parse(text, nullptr, false, true);
        if (!cfg.is_object()) return "notify";
    }
    // Stable Replace registers Discord links. Keep the actual command private.
    if (handles_links) *handles_links = !str_of(cfg, "url_handler").empty();
    if (cfg.contains("updates")) {
        std::string m = str_of(cfg, "updates");
        return m == "auto" || m == "off" ? m : "notify";
    }
    if (chosen) *chosen = false;
#ifdef _WIN32
    // Automatic, but no yes for the Discord build that Cinder is paused for: there the launcher asks first.
    auto number = [](const std::string& b) { return b.rfind("phoenix-", 0) == 0 ? b.substr(8) : b; };
    std::string paused = number(str_of(cfg, "paused"));
    return !paused.empty() && paused == number(cinder_build()) ? "notify" : "auto";
#elif defined(__linux__)
    return "auto";
#else
    return "notify";
#endif
}
#ifdef _WIN32
fs::path launcher_exe() { fs::path h = home(); return h.empty() ? h : h / "app" / "Cinder.exe"; }
bool installed() {
    std::error_code ec;
    fs::path exe = launcher_exe();
    return kSupported && !exe.empty() && fs::is_regular_file(exe, ec);
}
#elif defined(__linux__)
// linux.json (patcher/linux.py): "python" and "cli" run the installed linux.py; "source" (a
// checkout install, updated by `cinder --update`) or "dev" mean nothing updates itself here.
json linux_conf() { fs::path h = home(); return read_json(h.empty() ? h : h / "linux.json"); }
bool installed() {
    fs::path h = home();
    if (h.empty()) return false;
    std::error_code ec;
    json c = linux_conf();
    return fs::is_regular_file(h / "install.sh", ec) && fs::is_regular_file(h / "app" / "patcher" / "linux_update.py", ec) &&
           !str_of(c, "python").empty() && !str_of(c, "cli").empty() && !c.contains("source") && !bool_of(c, "dev");
}

// The start of the /bin/sh lines below: $0 is python, $1 linux.py, $2 Cinder's folder. `run` starts linux.py with its
// arguments. What it says goes into launcher.log when it is done, as in the launcher (patcher/linux.py): buildinfo.py takes
// out names and paths, and never writes through a link. When that can't be written, linux.py runs all the same.
const std::string kRunLogged =
    "cli=$1 data=$2; run() { "
    "[ -d \"$data/runtime\" ] || mkdir -p \"$data/runtime\" 2>/dev/null; "
    "said=$(mktemp \"$data/runtime/say.XXXXXX\" 2>/dev/null) || said=/dev/null; "
    "\"$0\" \"$cli\" \"$@\" </dev/null >\"$said\" 2>&1; "
    "[ \"$said\" = /dev/null ] || { \"$0\" \"${cli%/*}/buildinfo.py\" \"$data\" <\"$said\" >/dev/null 2>&1; rm -f \"$said\"; }; }; ";
#else
bool installed() { return false; }
#endif

#ifdef _WIN32
// A watcher runs while watch.lock's first byte is locked (launcher/cinder.py single_instance, msvcrt).
bool watcher_running() {
    fs::path h = home();
    if (h.empty()) return false;
    HANDLE f = CreateFileW((h / "watch.lock").wstring().c_str(), GENERIC_READ | GENERIC_WRITE,
                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return false;
    OVERLAPPED ov{};
    bool held = !LockFileEx(f, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &ov);
    if (!held) UnlockFileEx(f, 0, 1, 0, &ov);
    CloseHandle(f);
    return held;
}

// Discord in a job object that kills everything in it when it closes would take a watcher we
// started with it, unless that watcher left the job (CREATE_BREAKAWAY_FROM_JOB).
bool job_kills_on_close() {
    BOOL in = FALSE;
    if (!IsProcessInJob(GetCurrentProcess(), nullptr, &in) || !in) return false;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
    if (!QueryInformationJobObject(nullptr, JobObjectExtendedLimitInformation, &info, sizeof info, nullptr)) return true;
    return (info.BasicLimitInformation.LimitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) != 0;
}
#endif

// The watcher is there while Discord is open, and reads requests. Cinder starts one with Discord. If it is not running
// (it was ended, or Discord started by itself again), start one: a second watcher exits at once (it holds watch.lock), so
// this is always safe.
void ensure_watcher() {
#ifdef _WIN32
    if (watcher_running()) return;
    std::wstring exe = launcher_exe().wstring();
    std::wstring cmd = L"\"" + exe + L"\" --watch";
    std::wstring dir = launcher_exe().parent_path().wstring();
    STARTUPINFOW si{};
    si.cb = sizeof si;
    PROCESS_INFORMATION pi{};
    DWORD flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    bool ok = CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE, flags | CREATE_BREAKAWAY_FROM_JOB,
                             nullptr, dir.c_str(), &si, &pi);
    if (!ok) {   // a job that allows no breakaway (or none at all on some systems): start it inside
        ok = CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE, flags, nullptr, dir.c_str(), &si, &pi);
        if (ok) {
            BOOL in = FALSE;
            g_watcher_in_our_job = IsProcessInJob(pi.hProcess, nullptr, &in) && in;
        }
    }
    if (ok) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
    } else {
        vp_log("updater ui: could not start the watcher (%lu)", GetLastError());
    }
#elif defined(__linux__)
    // No watcher: one round of linux_update.tick takes the request (it holds update.lock,
    // so a second one started meanwhile exits). Without Cinder's preload (os_spawn).
    json c = linux_conf();
    std::string py = str_of(c, "python"), cli = str_of(c, "cli"), data = home().string();
    std::string line = kRunLogged + "run --update-check";
    const char* argv[] = {"/bin/sh", "-c", line.c_str(), py.c_str(), cli.c_str(), data.c_str(), nullptr};
    if (!os_spawn(argv)) vp_log("updater ui: could not start linux.py --update-check");
#endif
}

std::string utc_now() {
    char buf[32];
    std::time_t t = std::time(nullptr);
    std::tm tm{};
#ifdef _WIN32
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    std::strftime(buf, sizeof buf, "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}
}  // namespace

JSValue cinder_n_update_info(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    try {
        static bool told = false;
        if (!told && !native_page_widgets()) {
            told = true;   // the Updater plugin then uses notices and toasts instead of its page
            vp_log("updater ui: settings pages off on this build");
        }
#ifdef _WIN32
        // (Linux has no watcher: there it would be one more check for updates with every start of Discord)
        static bool watched = false;
        if (!watched && installed()) {   // once for each Discord: the plugin asks soon after its start
            watched = true;
            ensure_watcher();
        }
#endif
        fs::path h = home();
        bool chosen = false, handles_links = false;
        std::string mode = update_mode(&chosen, &handles_links);
        bool requested = path_exists(h.empty() ? h : h / "update-request.json");
        json j = {
            {"supported", kSupported},
#ifdef _WIN32
            {"platform", "windows"},
            {"handlesLinks", handles_links},
#elif defined(__linux__)
            {"platform", "linux"},
#else
            {"platform", "macos"},
#endif
            {"installed", installed()},
            {"build", cinder_build()},
            {"pagesReady", native_page_widgets()},   // the pages need the widgets too
            {"mode", mode},
            {"chosen", chosen},   // (false: the default)
            {"state", read_json(h.empty() ? h : h / "update.json")},
            {"requested", requested},
        };
#ifdef _WIN32
        // only while a request waits: a watcher that is there but busy (patching a new Discord
        // build, a window open) takes it later; the page says so instead of "did not take it"
        if (requested) j["watcher"] = watcher_running();
        json end = read_json(h.empty() ? h : h / "discord-end.json");
        // (one that an earlier Discord left behind says nothing about this one)
        if (!end.empty() && "phoenix-" + str_of(end, "version") == cinder_build()) j["discord"] = std::move(end);
#endif
        std::string s = j.dump(-1, ' ', false, json::error_handler_t::replace);
        return JS_NewStringLen(ctx, s.data(), s.size());
    } catch (const std::exception& e) {
        return JS_ThrowPlainError(ctx, "updateInfo: %s", e.what());
    }
}

JSValue cinder_n_update_request(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) try {
    std::string action = str_arg(ctx, argc, argv, 0);
    if (action != "check" && action != "install" && action != "restart") return JS_FALSE;
    if (!installed()) {
        vp_log("updater ui: %s asked, but Cinder is not installed here (no app\\Cinder.exe)", action.c_str());
        return JS_FALSE;
    }
    // "off": the watcher drops install and restart requests (as updateQuit refuses to close Discord).
    if (action != "check" && update_mode() == "off") {
        vp_log("updater ui: %s refused, updates are off", action.c_str());
        return JS_FALSE;
    }
    json req = {{"action", action}, {"at", utc_now()}};
    // Install and Restart name the release the page or notice showed (version, build): the
    // launcher installs only that one (a check may have found
    // another meanwhile). Version characters only; anything else is left out.
    std::string version = release_arg(ctx, argc, argv, 1), build = release_arg(ctx, argc, argv, 2);
    if (action != "check" && !version.empty() && !build.empty()) {
        req["version"] = version;
        req["build"] = build;
    }
    if (!plat::write_file_atomic(home() / "update-request.json", req.dump())) {
        vp_log("updater ui: could not write update-request.json");
        return JS_FALSE;
    }
    vp_log("updater ui: asked the launcher to %s%s%s", action.c_str(), req.contains("build") ? " Cinder " : "",
           req.contains("build") ? build.c_str() : "");
    ensure_watcher();
    return JS_TRUE;
} catch (const std::exception& e) {
    return JS_ThrowPlainError(ctx, "updateRequest: %s", e.what());
}

JSValue cinder_n_update_set_mode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) try {
    std::string mode = str_arg(ctx, argc, argv, 0);
    if (mode != "auto" && mode != "notify" && mode != "off") return JS_FALSE;
    if (!installed()) return JS_FALSE;
    fs::path p = home() / "launcher.json";
    std::string text;
    json cfg = json::object();
    bool read = plat::read_file(p, text);
    if (!read && path_exists(p)) {   // there but unreadable (locked, no access): writing would drop the rest
        vp_log("updater ui: launcher.json could not be read; updates setting not changed");
        return JS_FALSE;
    }
    if (read) {
        cfg = json_file(text, true);
        if (!cfg.is_object()) {   // never overwrite a file we cannot read with only our key
            vp_log("updater ui: launcher.json is not readable JSON; updates setting not changed");
            return JS_FALSE;
        }
    }
    cfg["updates"] = mode;
    if (!plat::write_file_atomic(p, cfg.dump(2, ' ', false, json::error_handler_t::replace))) return JS_FALSE;
    vp_log("updater ui: updates set to %s", mode.c_str());
    return JS_TRUE;
} catch (const std::exception& e) {
    return JS_ThrowPlainError(ctx, "updateSetMode: %s", e.what());
}

JSValue cinder_n_update_quit(JSContext* ctx, JSValueConst, [[maybe_unused]] int argc, [[maybe_unused]] JSValueConst* argv) try {
#ifdef _WIN32
    fs::path h = home();
    json st = read_json(h.empty() ? h : h / "update.json");
    bool asked = path_exists(h.empty() ? h : h / "update-request.json") || bool_of(st, "restart");
    std::string state = str_of(st, "state", "?");
    // Only with a watcher running (it holds watch.lock) that outlives Discord: without one, Discord
    // would close and nothing would install the update or start Discord again.
    bool watcher = watcher_running();
    bool doomed = watcher && g_watcher_in_our_job && job_kills_on_close();
    // "off": the watcher drops a restart, so Discord would close and not come back.
    bool off = update_mode() == "off";
    if (!installed() || state != "staged" || !asked || !watcher || doomed || off) {
        vp_log("updater ui: restart refused (state %s, request %s, watcher %s%s)", state.c_str(),
               asked ? "in" : "missing", !watcher ? "not running" : doomed ? "in Discord's kill-on-close job" : "running",
               off ? ", updates off" : "");
        return JS_FALSE;
    }
    cinder_js_last_jobs();
    vp_log("updater ui: closing Discord so the launcher installs Cinder %s and starts it again",
           str_of(st, "latest", "?").c_str());
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    TerminateProcess(GetCurrentProcess(), 0);
#elif defined(__linux__)
    fs::path h = home();
    json st = read_json(h.empty() ? h : h / "update.json");
    std::string state = str_of(st, "state", "?");
    bool off = update_mode() == "off";
    // The launcher that started this Discord (patcher/linux.py sets it): started again once the
    // release is in, so Discord comes back with Cinder.
    const char* launcher = getenv("CINDER_LAUNCHER");
    bool can_start = launcher && *launcher && access(launcher, X_OK) == 0;
    // Only for the release on the button. linux.py compares it again under update.lock: a check
    // may still replace the staged one while Discord closes.
    std::string version = release_arg(ctx, argc, argv, 0), build = release_arg(ctx, argc, argv, 1);
    std::string latest = str_of(st, "latest");
    bool shown = !version.empty() && !build.empty() && version == latest && build == str_of(st, "latest_build", latest);
    if (!installed() || state != "staged" || off || !can_start || !shown) {
        vp_log("updater ui: restart refused (state %s%s%s%s)", state.c_str(), off ? ", updates off" : "",
               can_start ? "" : ", no launcher to start Discord again", shown ? "" : ", not the release that was shown");
        return JS_FALSE;
    }
    cinder_js_last_jobs();   // (before the helper starts: one of them may ask for the restart too)
    json c = linux_conf();
    std::string py = str_of(c, "python"), cli = str_of(c, "cli"), data = h.string();
    std::string pid = std::to_string(getpid());
    // Waits for this process to exit, installs the staged release (linux.py --apply-staged waits
    // for the rest of Discord too, and puts the previous release back if the install fails), then
    // runs the launcher: Discord starts again either way.
    std::string line = kRunLogged +
        "while kill -0 \"$3\" 2>/dev/null; do sleep 0.3; done; "
        "run --apply-staged --after-pid \"$3\" --restart-for \"$5\" \"$6\"; "
        "exec \"$4\" </dev/null >/dev/null 2>&1";
    const char* helper[] = {"/bin/sh", "-c", line.c_str(), py.c_str(), cli.c_str(), data.c_str(), pid.c_str(), launcher,
                            version.c_str(), build.c_str(), nullptr};
    if (!os_spawn(helper)) {
        vp_log("updater ui: restart refused (could not start the install helper)");
        return JS_FALSE;
    }
    vp_log("updater ui: closing Discord so Cinder %s is installed and Discord starts again",
           str_of(st, "latest", "?").c_str());
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    _exit(0);
#endif
    return JS_FALSE;
} catch (const std::exception& e) {
    return JS_ThrowPlainError(ctx, "updateQuit: %s", e.what());
}

JSValue cinder_n_discord_request(JSContext* ctx, JSValueConst, [[maybe_unused]] int argc, [[maybe_unused]] JSValueConst* argv) try {
#ifdef _WIN32
    std::string action = str_arg(ctx, argc, argv, 0);
    if ((action != "get" && action != "restart") || !installed()) return JS_FALSE;
    json req = {{"action", action}, {"at", utc_now()}};
    cinder_file_put(home() / "discord-request.json", req.dump());   // (the watcher looks for it every few seconds: nobody waits for the disk here)
    vp_log("updater ui: asked the launcher for a newer Discord (%s)", action.c_str());
    ensure_watcher();
    return JS_TRUE;
#else
    return JS_FALSE;
#endif
} catch (const std::exception& e) {
    return JS_ThrowPlainError(ctx, "discordRequest: %s", e.what());
}

JSValue cinder_n_discord_quit(JSContext* ctx, JSValueConst, int, JSValueConst*) try {
#ifdef _WIN32
    fs::path h = home();
    json end = read_json(h.empty() ? h : h / "discord-end.json");
    auto go = end.find("go");
    long long since = go != end.end() && go->is_number_integer() ? (long long)std::time(nullptr) - go->get<long long>() : -1;
    bool waits = since >= 0 && since < 45;   // (the launcher waits for 60 seconds: RESTART_SECS)
    std::string ready = str_of(end, "ready");
    bool watcher = watcher_running(), doomed = watcher && g_watcher_in_our_job && job_kills_on_close();
    if (!installed() || !waits || ready.empty() || !watcher || doomed) return JS_FALSE;   // (asked again every 2 seconds)
    cinder_js_last_jobs();
    vp_log("updater ui: closing Discord so the launcher opens the newer one");
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    TerminateProcess(GetCurrentProcess(), 0);
#endif
    return JS_FALSE;
} catch (const std::exception& e) {
    return JS_ThrowPlainError(ctx, "discordQuit: %s", e.what());
}
