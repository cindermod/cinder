// See updater_native.h. Files (all in plat::data_dir(), written by launcher/updater.py unless said):
//   update.json          the update state, read only here
//   update-request.json  {"action", "at"}: written here, taken (and deleted) by the watcher
//   discord-update.json  an update of Discord itself that Cinder holds back or gets ready (launcher/
//                        cinder.py discord_page), read only here
//   launcher.json        the launcher's settings; "updates" is changed here, everything else kept
//   app\Cinder.exe       the installed launcher (absent in a dev setup: nothing to update)
// Windows only for now: Linux and macOS have no self-update yet (docs/updater.md), so there the
// natives say {supported: false} and do nothing.
#include "core/updater_native.h"
#include "core/platform.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "json.hpp"
#include <ctime>
#include <string>
#ifdef _WIN32
#include <windows.h>
#endif

extern void vp_log(const char* fmt, ...);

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
std::string mode_of(const json& cfg) {
    std::string m = str_of(cfg, "updates", "notify");
    return m == "auto" || m == "off" ? m : "notify";   // as launcher/updater.py's mode_of (notify until releases are signed)
}
bool g_watcher_in_our_job = false;   // the watcher we started could not leave Discord's job object

json read_json(const fs::path& p) {
    std::string s;
    if (p.empty() || !plat::read_file(p, s)) return json::object();
    json j = json::parse(s, nullptr, false, true);
    return j.is_object() ? j : json::object();
}

#ifdef _WIN32
constexpr bool kSupported = true;
#else
constexpr bool kSupported = false;
#endif

fs::path home() { return plat::data_dir(); }
fs::path launcher_exe() { fs::path h = home(); return h.empty() ? h : h / "app" / "Cinder.exe"; }
bool installed() {
    std::error_code ec;
    fs::path exe = launcher_exe();
    return kSupported && !exe.empty() && fs::is_regular_file(exe, ec);
}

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

// The sign-in watcher reads requests. If it is not running (killed, signed in before the install),
// start one: a second watcher exits at once (it holds watch.lock), so this is always safe.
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
        fs::path h = home();
        json cfg = read_json(h.empty() ? h : h / "launcher.json");
        bool requested = path_exists(h.empty() ? h : h / "update-request.json");
        json j = {
            {"supported", kSupported},
            {"installed", installed()},
            {"build", cinder_build()},
            {"pagesReady", native_page_widgets()},   // the pages need the widgets too
            {"mode", mode_of(cfg)},
            {"state", read_json(h.empty() ? h : h / "update.json")},
            {"discord", read_json(h.empty() ? h : h / "discord-update.json")},
            {"requested", requested},
        };
#ifdef _WIN32
        // only while a request waits: a watcher that is there but busy (patching a new Discord
        // build, a window open) takes it later; the page says so instead of "did not take it"
        if (requested) j["watcher"] = watcher_running();
#endif
        std::string s = j.dump(-1, ' ', false, json::error_handler_t::replace);
        return JS_NewStringLen(ctx, s.data(), s.size());
    } catch (const std::exception& e) {
        return JS_ThrowInternalError(ctx, "updateInfo: %s", e.what());
    }
}

JSValue cinder_n_update_request(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) try {
    std::string action = str_arg(ctx, argc, argv, 0);
    // About Discord's own update (the launcher's discord_request). They have nothing to do with "updates".
    const bool discord = action == "discord-now" || action == "discord-skip" || action == "discord-restart";
    if (action != "check" && action != "install" && action != "restart" && !discord) return JS_FALSE;
    if (!installed()) {
        vp_log("updater ui: %s asked, but Cinder is not installed here (no app\\Cinder.exe)", action.c_str());
        return JS_FALSE;
    }
    // "off": the watcher drops install and restart requests (as updateQuit refuses to close Discord).
    fs::path h = home();
    if (action != "check" && !discord && mode_of(read_json(h.empty() ? h : h / "launcher.json")) == "off") {
        vp_log("updater ui: %s refused, updates are off", action.c_str());
        return JS_FALSE;
    }
    json req = {{"action", action}, {"at", utc_now()}};
    // Install and Restart name the release the page or notice showed (version, build): the
    // launcher installs only that one (the manifest is not signed yet, and a check may have found
    // another meanwhile). Version characters only; anything else is left out.
    auto str_or_none = [&](int i) { return i < argc && JS_IsString(argv[i]) ? str_arg(ctx, argc, argv, i) : std::string(); };
    std::string version = str_or_none(1), build = str_or_none(2);
    auto version_like = [](const std::string& v) {
        return !v.empty() && v.size() <= 64 && v.find_first_not_of(
            "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz.+-") == std::string::npos;
    };
    if (action != "check" && version_like(version) && version_like(build)) {
        req["version"] = version;
        req["build"] = build;
    }
    if (discord && version_like(version)) req["build"] = version;     // the Discord build the page showed
    if (!plat::write_file_atomic(home() / "update-request.json", req.dump())) {
        vp_log("updater ui: could not write update-request.json");
        return JS_FALSE;
    }
    vp_log("updater ui: asked the launcher to %s%s%s", action.c_str(), req.contains("build") ? " Cinder " : "",
           req.contains("build") ? build.c_str() : "");
    ensure_watcher();
    return JS_TRUE;
} catch (const std::exception& e) {
    return JS_ThrowInternalError(ctx, "updateRequest: %s", e.what());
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
        cfg = json::parse(text, nullptr, false, true);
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
    return JS_ThrowInternalError(ctx, "updateSetMode: %s", e.what());
}

// "Restart with Cinder": the watcher has taken the request (it says so in discord-update.json), so it
// opens Discord again once this one is closed, and patches the new build before that.
JSValue cinder_n_update_quit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) try {
#ifdef _WIN32
    fs::path h = home();
    if (str_arg(ctx, argc, argv, 0) == "discord") {
        const bool taken = !h.empty() && bool_of(read_json(h / "discord-update.json"), "restart");
        const bool watcher = watcher_running();
        if (!installed() || !taken || !watcher || (g_watcher_in_our_job && job_kills_on_close())) {
            vp_log("updater ui: restart of discord refused (%s, watcher %s)", taken ? "taken" : "not taken yet", watcher ? "running" : "not running");
            return JS_FALSE;
        }
        vp_log("updater ui: closing Discord so that the launcher opens it again with Cinder");
        cinder_settings_flush();
        TerminateProcess(GetCurrentProcess(), 0);
    }
    json st = read_json(h.empty() ? h : h / "update.json");
    bool asked = path_exists(h.empty() ? h : h / "update-request.json") || bool_of(st, "restart");
    std::string state = str_of(st, "state", "?");
    // Only with a watcher running (it holds watch.lock) that outlives Discord: without one, Discord
    // would close and nothing would install the update or start Discord again.
    bool watcher = watcher_running();
    bool doomed = watcher && g_watcher_in_our_job && job_kills_on_close();
    // "off": the watcher drops a restart, so Discord would close and not come back.
    bool off = mode_of(read_json(h.empty() ? h : h / "launcher.json")) == "off";
    if (!installed() || state != "staged" || !asked || !watcher || doomed || off) {
        vp_log("updater ui: restart refused (state %s, request %s, watcher %s%s)", state.c_str(),
               asked ? "in" : "missing", !watcher ? "not running" : doomed ? "in Discord's kill-on-close job" : "running",
               off ? ", updates off" : "");
        return JS_FALSE;
    }
    vp_log("updater ui: closing Discord so the launcher installs Cinder %s and starts it again",
           str_of(st, "latest", "?").c_str());
    cinder_settings_flush();
    TerminateProcess(GetCurrentProcess(), 0);
#endif
    return JS_FALSE;
} catch (const std::exception& e) {
    return JS_ThrowInternalError(ctx, "updateQuit: %s", e.what());
}
