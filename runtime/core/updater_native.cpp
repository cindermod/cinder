// See updater_native.h. Files (all in plat::data_dir(), written by launcher/updater.py unless said):
//   update.json          the update state, read only here
//   update-request.json  {"action", "at"}: written here, taken (and deleted) by the watcher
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

json read_json(const fs::path& p) {
    std::string s;
    if (p.empty() || !plat::read_file(p, s)) return json::object();
    json j = json::parse(s, nullptr, false);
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

// The sign-in watcher reads requests. If it is not running (killed, signed in before the install),
// start one: a second watcher exits at once (it holds watch.lock), so this is always safe.
void ensure_watcher() {
#ifdef _WIN32
    std::wstring exe = launcher_exe().wstring();
    std::wstring cmd = L"\"" + exe + L"\" --watch";
    std::wstring dir = launcher_exe().parent_path().wstring();
    STARTUPINFOW si{};
    si.cb = sizeof si;
    PROCESS_INFORMATION pi{};
    if (CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE, DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
                       nullptr, dir.c_str(), &si, &pi)) {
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
    static bool told = false;
    if (!told && !native_page_ready()) {
        told = true;   // the Updater plugin then uses notices and toasts instead of its page
        vp_log("updater ui: settings pages off on this build");
    }
    fs::path h = home();
    json cfg = read_json(h.empty() ? h : h / "launcher.json");
    json j = {
        {"supported", kSupported},
        {"installed", installed()},
        {"build", cinder_build()},
        {"pagesReady", native_page_ready()},
        {"mode", cfg.value("updates", std::string("auto"))},
        {"state", read_json(h.empty() ? h : h / "update.json")},
        {"requested", !h.empty() && fs::exists(h / "update-request.json")},
    };
    std::string s = j.dump();
    return JS_NewStringLen(ctx, s.data(), s.size());
}

JSValue cinder_n_update_request(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string action = str_arg(ctx, argc, argv, 0);
    if (action != "check" && action != "install" && action != "restart") return JS_FALSE;
    if (!installed()) {
        vp_log("updater ui: %s asked, but Cinder is not installed here (no app\\Cinder.exe)", action.c_str());
        return JS_FALSE;
    }
    json req = {{"action", action}, {"at", utc_now()}};
    if (!plat::write_file_atomic(home() / "update-request.json", req.dump())) {
        vp_log("updater ui: could not write update-request.json");
        return JS_FALSE;
    }
    vp_log("updater ui: asked the launcher to %s", action.c_str());
    ensure_watcher();
    return JS_TRUE;
}

JSValue cinder_n_update_set_mode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string mode = str_arg(ctx, argc, argv, 0);
    if (mode != "auto" && mode != "notify" && mode != "off") return JS_FALSE;
    if (!installed()) return JS_FALSE;
    fs::path p = home() / "launcher.json";
    std::string text;
    json cfg = json::object();
    if (plat::read_file(p, text)) {
        cfg = json::parse(text, nullptr, false);
        if (!cfg.is_object()) {   // never overwrite a file we cannot read with only our key
            vp_log("updater ui: launcher.json is not readable JSON; updates setting not changed");
            return JS_FALSE;
        }
    }
    cfg["updates"] = mode;
    if (!plat::write_file_atomic(p, cfg.dump(2))) return JS_FALSE;
    vp_log("updater ui: updates set to %s", mode.c_str());
    return JS_TRUE;
}

JSValue cinder_n_update_quit(JSContext*, JSValueConst, int, JSValueConst*) {
#ifdef _WIN32
    fs::path h = home();
    json st = read_json(h.empty() ? h : h / "update.json");
    bool asked = !h.empty() && (fs::exists(h / "update-request.json") || st.value("restart", false));
    if (!installed() || st.value("state", std::string()) != "staged" || !asked) {
        vp_log("updater ui: restart refused (state %s, request %s)", st.value("state", std::string("?")).c_str(),
               asked ? "in" : "missing");
        return JS_FALSE;
    }
    vp_log("updater ui: closing Discord so the launcher installs Cinder %s and starts it again",
           st.value("latest", std::string("?")).c_str());
    cinder_settings_flush();
    TerminateProcess(GetCurrentProcess(), 0);
#endif
    return JS_FALSE;
}
