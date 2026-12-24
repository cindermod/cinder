// JS plugin runtime (QuickJS-ng). Plugins are ES modules written like Vencord's:
//
//   import definePlugin, { OptionType } from "@utils/types";
//   import { definePluginSettings } from "@api/Settings";
//   export default definePlugin({ name, description, authors, settings, flux, contextMenus, start, stop });
//
// Built-in plugins (plugins/<name>/*.js) and the API modules (js/...) are embedded in the DLL;
// user plugins are loaded from %LOCALAPPDATA%\Cinder\userplugins\ (<name>.js or <name>\index.js).
//
// Threads: QuickJS is single-threaded, so every call into it holds g_mu. Gateway events and menu
// clicks are queued to the "cinder-js" thread, which also runs timers and promise jobs; only menu
// building (UI thread, synchronous by nature) calls in directly. Each call has a time budget
// enforced by the interrupt handler, so a looping plugin cannot freeze Phoenix.
#include "core/broken.h"
#include "core/js.h"
#include "core/notice_id.h"
#include "core/rest.h"
#include "core/js_bundle.h"
#include "core/account_check.h"
#include "core/connections.h"
#include "core/context_menu.h"
#include "core/deferred.h"
#include "core/menu_items.h"
#include "core/gateway.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "plugins/messageLogger/logger.h"   // message cache (until core has a message store)
#include "core/notify.h"
#include "core/toast.h"
#include "core/inline_icons.h"
#include "core/notice.h"
#include "core/presence_guard.h"
#include "core/asset_overrides.h"
#include "core/loading_quotes.h"
#include "ui/ui_inject.h"
#include "ui/native_page.h"
#include "ui/themes.h"
bool modal_request_open(const std::string& key);    // ui/modal.cpp
bool cinder_native_helpers_ready();                  // core/plugins.cpp
bool modal_request_close(const std::string& key);   // ui/modal.cpp
void modal_set_closed_listener(void (*fn)(const std::string& key));
void modal_set_drawn_listener(void (*fn)(const std::string& key));   // its content is in a frame for the first time
#include "core/fetch.h"
#include "core/http_url.h"
#include "core/identify_state.h"
#include "core/import_vencord.h"
#include "core/http_guard.h"
#include "core/enter_guard.h"
#include "core/json_get.h"
#include "core/link_schemes.h"
#include "core/token_guard.h"
#include "core/utf8_text.h"
#include "quickjs.h"
// The QuickJS commit this build compiled (tools/qjs_stamp.py header, from the build scripts).
#if __has_include("out/gen/qjs_commit.h")
#include "out/gen/qjs_commit.h"
#endif
#ifndef CINDER_QJS_COMMIT
#define CINDER_QJS_COMMIT "unknown"
#endif
#ifndef CINDER_QJS_SOURCES
#define CINDER_QJS_SOURCES "unknown"
#endif
#include "core/platform.h"
#include "core/js_budget.h"
#include "core/js_lock.h"
#include "core/updater_native.h"
#include "core/dev_log.h"
#include "core/error_log.h"
#include "core/user_modules.h"
#include "core/flux_slices.h"
#include "core/frame_parts.h"
#include "core/gateway_events.h"
#include "core/user_plugins.h"
#include "core/plugin_notes.h"
#include "core/health.h"
#include <cstdlib>
#include <thread>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <functional>
#include <mutex>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <system_error>
#include <vector>
#ifdef __GLIBC__
#include <malloc.h>   // malloc_trim
#endif

#include "core/log.h"
#include "core/log_clean.h"

using json = nlohmann::json;

void native_page_request_redraw();   // ui/native_page.cpp
bool click_actions_last_press(float* x, float* y);                 // ui/click_actions.cpp
void click_actions_run_later(const std::string& res);              // ui/click_actions.cpp
bool click_actions_on();                                           // ui/click_actions.cpp
bool click_actions_drop_key_commands();                            // ui/click_actions.cpp
bool nav_menu_open(const std::string& nav, float x, float y);      // ui/nav_menus.cpp
#ifndef __APPLE__
bool nav_menus_guild_on();                                         // ui/nav_menus.cpp
#endif
void native_tree_set_input_listener(void (*fn)(const std::string& id, const std::string& text));   // ui/native_page.cpp
void native_page_set_expand_listener(void (*fn)(const std::string& plugin, bool open));   // ui/native_page.cpp
void native_page_set_setting_listener(void (*fn)(const std::string& plugin, const std::string& key));   // ui/native_page.cpp
void native_page_set_option_state(const std::string& plugin, const std::vector<std::string>& hidden,
                                  const std::vector<std::string>& disabled);   // ui/native_page.cpp

std::string cinder_vencord_apps();   // core/import_vencord.cpp, Linux only, and the next
bool cinder_read_vencord_settings(const std::string& app, std::string& text);
bool ui_open_deep_link(const std::string& url);   // ui/navigate.cpp; platform/mac/unported_mac.cpp (__native.navigate)

bool spoilers_reveal(const std::vector<uint64_t>& ids);   // ui/spoilers.cpp
// In the binary as text, "CINDER-QUICKJS-COMMIT:<40 hex>[-dirty]": tools/release.py refuses a build
// whose QuickJS isn't the submodule's commit. External, so the whole string is kept.
extern "C" const char cinder_qjs_commit_mark[] = "CINDER-QUICKJS-COMMIT:" CINDER_QJS_COMMIT;

namespace {

// For the log line: "97251ae", "97251ae-dirty" or "unknown".
std::string qjs_commit_short() {
    std::string c = cinder_qjs_commit_mark + (sizeof("CINDER-QUICKJS-COMMIT:") - 1);
    if (c.size() < 40) return c;
    bool dirty = c.size() > 40 && c.compare(40, std::string::npos, "-dirty") == 0;
    return c.substr(0, 7) + (dirty ? "-dirty" : "");
}

JSRuntime* g_rt = nullptr;
JSContext* g_ctx = nullptr;
// The JS lock (core/js_lock.h). Never freed, as jsq(): Phoenix's threads may still wait for it
// when the process exits.
JsLock& g_mu = *new JsLock;
// The plugins' startup sync, which READY's rewrite waits for (core/js_lock.h). Never freed either.
JsStartup& g_startup = *new JsStartup;
uint64_t g_loaded_ms = 0;   // when the plugins were loaded (the startup's log line)
std::filesystem::path g_user_dir;
std::atomic<uint64_t> g_deadline{0};   // interrupt JS after this time of js_clock_ms (0: no limit)
JsSoon g_soon;   // ... or sooner while Discord waits: the JS thread's jobs (core/js_lock.h), under g_mu

// The JS thread's jobs (core/js_lock.h). Never freed: a detached thread still waits on the
// condition variable when the process exits, and on Linux exit() runs static destructors; destroying
// a condition variable that has a waiter blocks forever on newer glibc (pthread_cond_destroy waits
// for its waiters).
JsQueue& jsq() {
    static JsQueue* q = new JsQueue;
    return *q;
}

// UTF-8 text <-> path (std::filesystem::path(std::string) would use the ANSI code page on Windows).
std::filesystem::path upath(const std::string& s) { return std::filesystem::path(std::u8string(s.begin(), s.end())); }
std::string ustr(const std::filesystem::path& p) { auto u = p.generic_u8string(); return std::string(u.begin(), u.end()); }

bool read_file(const std::filesystem::path& path, std::string& out) { return plat::read_file(path, out); }

const EmbeddedJs* embedded(const std::string& path) {
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++)
        if (path == e->path) return e;
    return nullptr;
}

// Development: with CINDER_JS_DIR set to a checkout's runtime/ folder, the embedded JS is read from
// it instead (js/... from js/, plugins/... from out/gen/plugins/, as tools/build_plugins.mjs writes
// them), so a JS change needs a Discord restart rather than a runtime build, and a plugin rebuilt
// with `node tools/build_plugins.mjs --only <folder>` is reloaded in place (dev_reload). Unset (the
// default) nothing here runs.
std::filesystem::path g_dev_dir;
int64_t g_dev_reload_mtime = 0;

// For whoever writes a plugin: with CINDER_PLUGIN_DEV=1 (or CINDER_JS_DIR) the user plugins folder is
// watched while Discord runs (dev_user_plugins), and errors go with their full text to plugin-dev.log
// beside cindercore.log. Never on by itself: the user sets the variable, and a notice says that it is on.
bool g_plugin_dev = false;

bool dev_source(const std::string& path, std::string& out) {
    // plugins/... only from out/gen: runtime/plugins/<name>/index.js is the unbundled source.
    return !g_dev_dir.empty() && read_file((path.rfind("plugins/", 0) == 0 ? g_dev_dir / "out" / "gen" : g_dev_dir) / upath(path), out);
}

bool source_of(const std::string& path, std::string& out) {
    if (dev_source(path, out)) return true;
    const EmbeddedJs* e = embedded(path);
    if (!e) return false;
    out.assign(e->data, e->size);
    return true;
}

// Refused (dropped) when JS is off: see js_off.
void post(std::function<void()> fn) { js_post(jsq(), std::move(fn)); }

// ---- errors -------------------------------------------------------------------------------------
// A call cut off by its time budget: QuickJS's interrupt can't be caught, so the finally blocks
// in cinder.js that put back its state (the owner plugin, the plugins in start()/stop()) did not
// run. Once no JS is on the stack (the cut has unwound to native code), the next JsScope that
// opens or closes has cinder.js reset that state (__cinder.afterInterrupt), before any other JS
// runs: the next plugin in sync_plugins' loop, the closing scope's pending jobs. Under g_mu.
bool g_interrupted = false;

bool is_our_file(const std::string& path) { return embedded(path) != nullptr; }
ErrorLog g_error_log{is_our_file};   // what may be in the log of an error, under g_mu
DevLog g_dev_log;                    // plugin development: plugin-dev.log, with all of it

// A budget of its own for a call that follows one which may have used up its time. Under g_mu.
struct OwnBudget {
    const uint64_t deadline = g_deadline;
    const JsSoon soon = g_soon;
    explicit OwnBudget(uint32_t ms) { g_deadline = js_clock_ms() + ms; g_soon.off(); }
    ~OwnBudget() { g_deadline = deadline; g_soon = soon; }
};

void log_exception(const char* where, bool loading = false) {
    JSValue e = JS_GetException(g_ctx);
    // Never what the error says: it can be a message or a name that a plugin put in it.
    // The call that failed may have used up its time, and reading an error can run a plugin's code.
    const bool interrupted = g_interrupted;
    const OwnBudget own(50);
    const std::string line = g_error_log.line(g_ctx, e, loading);
    if (g_dev_log.on()) g_dev_log.write("error", std::string(where) + ": " + ErrorLog::full(g_ctx, e));
    g_interrupted = interrupted;
    vp_log("js: %s: %s", where, line.c_str());
    JS_FreeValue(g_ctx, e);
}

// Promises rejected with no handler (an async start(), menu action or timer that threw, ...).
// QuickJS reports one the moment it rejects, also when a handler is attached right after (a
// .catch() on the promise a call returned), so they wait here until the jobs have run and only
// those still unhandled are logged. JS thread only.
std::vector<std::pair<JSValue, JSValue>> g_rejected;   // promise, reason (held)

// A queued rejection that is handled after all (or reported by its caller): not logged.
void forget_rejection(JSValueConst promise) {
    for (size_t i = 0; i < g_rejected.size(); i++) {
        if (JS_VALUE_GET_PTR(g_rejected[i].first) != JS_VALUE_GET_PTR(promise)) continue;
        JS_FreeValue(g_ctx, g_rejected[i].first);
        JS_FreeValue(g_ctx, g_rejected[i].second);
        g_rejected.erase(g_rejected.begin() + i);
        return;
    }
}

void on_rejection(JSContext* ctx, JSValueConst promise, JSValueConst reason, bool handled, void*) {
    if (handled) return forget_rejection(promise);
    if (g_rejected.size() < 64) g_rejected.push_back({JS_DupValue(ctx, promise), JS_DupValue(ctx, reason)});
}

void report_rejections() {
    std::vector<std::pair<JSValue, JSValue>> list;
    list.swap(g_rejected);
    for (auto& [promise, reason] : list) {
        JS_Throw(g_ctx, reason);   // log_exception takes (and frees) the pending exception
        log_exception("unhandled promise rejection");
        JS_FreeValue(g_ctx, promise);
    }
}

// report: whether rejections still unhandled are logged after (not inside a JS call that runs the
// jobs itself, __native.runJobs, whose caller may still attach a handler).
void run_jobs(bool report = true) {
    JSContext* c;
    for (int i = 0; i < 10000; i++) {
        int r = JS_ExecutePendingJob(g_rt, &c);
        if (r == 0) break;
        if (r < 0) log_exception("promise job");
    }
    if (report && !g_rejected.empty()) report_rejections();
}

void after_interrupt();
// Whether a JS function is running below this point (a JsScope opened by a native function JS
// called). JS_GetScriptOrModuleName names the function at a stack level, and nothing for a native
// one or past the last frame; the native frames between JS ones are few.
bool js_on_stack() {
    for (int level = 0; level < 16; level++) {
        JSAtom a = JS_GetScriptOrModuleName(g_ctx, level);
        if (a != JS_ATOM_NULL) { JS_FreeAtom(g_ctx, a); return true; }
    }
    return false;
}
void reset_if_interrupted() {
    if (g_interrupted && g_ctx && !js_on_stack()) after_interrupt();
}

// While Discord paints: a call does its lookup and nothing that other JS left behind. Promise jobs stay for the JS
// thread, and no garbage is collected, which goes through everything there is (a big server's members).
// job: the JS thread's own, which is cut off sooner while Discord waits for it (JsSoon).
enum class JsWork { all, paint, job };

// Enter/leave QuickJS from the current thread with a time budget.
struct JsScope {
    std::lock_guard<JsLock> lk{g_mu};
    uint64_t saved;
    JsSoon saved_soon;
    const bool paint;
    size_t gc_at = 0;
    explicit JsScope(uint32_t budget_ms, JsWork work = JsWork::all) : paint(work == JsWork::paint) {
        saved = 0;
        if (g_mu.dead()) return;   // see cinder_js_after_fault: nothing of QuickJS is touched again
        JS_UpdateStackTop(g_rt);
        if (paint) { gc_at = JS_GetGCThreshold(g_rt); JS_SetGCThreshold(g_rt, SIZE_MAX); }
        saved = g_deadline;
        saved_soon = g_soon;
        const uint64_t now = js_clock_ms();
        g_deadline = now + budget_ms;
        if (work == JsWork::job) g_soon.begin(now, g_mu);
        else g_soon.off();
        reset_if_interrupted();
    }
    ~JsScope() {
        if (g_mu.dead()) return;
        if (g_interrupted) {   // (with a budget of its own: this scope's has run out)
            OwnBudget own(50);
            reset_if_interrupted();
        }
        if (!paint) run_jobs();
        else {
            JS_SetGCThreshold(g_rt, gc_at);
            if (JS_IsJobPending(g_rt)) {
                { std::lock_guard<std::mutex> q(jsq().mu); jsq().wake = true; }
                jsq().cv.notify_one();
            }
        }
        g_deadline = saved;
        g_soon = saved_soon;
    }
};

// Between two slices of a long job on the JS thread (core/flux_slices.h): while another thread waits
// for the JS lock, it takes it now and the job goes on once it has let go (core/js_lock.h yield_held).
// Only with no JS on this thread's stack (a job run inline by __native.waitIO has its caller's), and
// only when the lock is held once, by the job's own JsScope. The job's deadline moves by the time
// away, and QuickJS's stack limit is this thread's again (the other thread's JsScope moved it).
bool js_yield_between() {
    if (!g_mu.waiting() || g_mu.dead() || js_on_stack()) return false;
    uint64_t t0 = js_clock_ms();
    if (!g_mu.yield_held()) return false;
    if (g_mu.dead()) return true;
    JS_UpdateStackTop(g_rt);
    const uint64_t away = js_clock_ms() - t0;
    if (g_deadline) g_deadline = g_deadline + away;
    g_soon.later(away);
    return true;
}

int interrupt_handler(JSRuntime*, void*) {
    uint64_t d = g_deadline;
    if (!d) return 0;
    const uint64_t now = js_clock_ms();
    if (now <= d && !g_soon.due(now, g_mu)) return 0;
    g_interrupted = true;
    return 1;
}

// Calls __cinder.<fn>(args...) with string arguments; returns the result as a string ("" for
// undefined/null or on error).
std::string call_cinder(const char* fn, std::initializer_list<std::string> args, bool* threw = nullptr) {
    if (g_mu.dead()) {   // after a fault: failed, so a caller with a safe default uses that
        if (threw) *threw = true;
        return {};
    }
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue cinder = JS_GetPropertyStr(g_ctx, global, "__cinder");
    JSValue f = JS_GetPropertyStr(g_ctx, cinder, fn);
    std::vector<JSValue> argv;
    for (const std::string& a : args) argv.push_back(JS_NewStringLen(g_ctx, a.data(), a.size()));
    JSValue r = JS_Call(g_ctx, f, cinder, (int)argv.size(), argv.data());
    std::string out;
    if (JS_IsException(r)) {
        log_exception(fn);
        if (threw) *threw = true;
    } else if (!JS_IsUndefined(r) && !JS_IsNull(r)) {
        // (its whole length: a NUL inside doesn't cut it short; one that can't be read counts as
        // failed, not as an empty answer: cinder_js_http then sends its fallback)
        size_t n = 0;
        if (const char* s = JS_ToCStringLen(g_ctx, &n, r)) { out = utf8_from_js(std::string(s, n)); JS_FreeCString(g_ctx, s); }
        else { log_exception(fn); if (threw) *threw = true; }
    }
    for (JSValue& v : argv) JS_FreeValue(g_ctx, v);
    JS_FreeValue(g_ctx, r); JS_FreeValue(g_ctx, f); JS_FreeValue(g_ctx, cinder); JS_FreeValue(g_ctx, global);
    return out;
}

// call_cinder with a binary last argument (an ArrayBuffer).
void call_cinder_bin(const char* fn, std::initializer_list<std::string> args, const std::string& bytes) {
    if (g_mu.dead()) return;
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue cinder = JS_GetPropertyStr(g_ctx, global, "__cinder");
    JSValue f = JS_GetPropertyStr(g_ctx, cinder, fn);
    std::vector<JSValue> argv;
    for (const std::string& a : args) argv.push_back(JS_NewStringLen(g_ctx, a.data(), a.size()));
    argv.push_back(JS_NewArrayBufferCopy(g_ctx, (const uint8_t*)bytes.data(), bytes.size()));
    JSValue r = JS_Call(g_ctx, f, cinder, (int)argv.size(), argv.data());
    if (JS_IsException(r)) log_exception(fn);
    for (JSValue& v : argv) JS_FreeValue(g_ctx, v);
    JS_FreeValue(g_ctx, r); JS_FreeValue(g_ctx, f); JS_FreeValue(g_ctx, cinder); JS_FreeValue(g_ctx, global);
}

// See g_interrupted. A no-op before cinder.js has defined __cinder (its own evaluation cut off).
void after_interrupt() {
    g_interrupted = false;
    if (!g_ctx) return;
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue cinder = JS_GetPropertyStr(g_ctx, global, "__cinder");
    JSValue f = JS_IsObject(cinder) ? JS_GetPropertyStr(g_ctx, cinder, "afterInterrupt") : JS_UNDEFINED;
    if (JS_IsFunction(g_ctx, f)) {
        JSValue r = JS_Call(g_ctx, f, cinder, 0, nullptr);
        std::string who;   // the plugin that ran
        if (JS_IsException(r)) log_exception("afterInterrupt");
        else if (const char* s = JS_IsString(r) ? JS_ToCString(g_ctx, r) : nullptr) { who = s; JS_FreeCString(g_ctx, s); }
        JS_FreeValue(g_ctx, r);
        if (who.empty()) who = "Cinder";
        vp_log("js: a call was cut off by its time budget (%s); the owner and busy plugins are reset", userplugins::log_name(who.c_str()));
    }
    JS_FreeValue(g_ctx, f); JS_FreeValue(g_ctx, cinder); JS_FreeValue(g_ctx, global);
}

// ---- __native -----------------------------------------------------------------------------------
std::string arg_str(JSContext* ctx, JSValueConst v) {
    size_t n = 0;
    const char* s = JS_ToCStringLen(ctx, &n, v);
    std::string out = s ? std::string(s, n) : std::string();
    if (s) JS_FreeCString(ctx, s);
    return utf8_from_js(std::move(out));   // it may go to Phoenix, or into settings.json as a key
}
// An argument made by JSON.stringify: its text, with half a surrogate pair repaired, and parsed.
std::string arg_json_text(JSContext* ctx, JSValueConst v) { return json_from_js(arg_str(ctx, v)); }
json arg_json(JSContext* ctx, JSValueConst v) { return json::parse(arg_json_text(ctx, v), nullptr, false); }

// A big gateway event that `gateway` handlers have before them, in parts (core/frame_parts.h): __native.frameHeld()
// gives js/cinder.js an object for it, and framePart(held, i) a big member's text. The text is Phoenix's own until the
// call is over; if a handler has kept the payload with members it hasn't read, it is copied then.
struct HeldFrame {
    std::string_view text;
    std::vector<std::pair<size_t, size_t>> parts;   // start, end
    std::string own;
};
std::shared_ptr<HeldFrame> g_held;   // during such a call; under g_mu
JSClassID g_held_class = 0;
void held_free(JSRuntime*, JSValueConst v) { delete (std::shared_ptr<HeldFrame>*)JS_GetOpaque(v, g_held_class); }
JSValue n_frame_held(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    if (!g_held) return JS_UNDEFINED;
    JSValue o = JS_NewObjectClass(ctx, g_held_class);
    if (!JS_IsException(o)) JS_SetOpaque(o, new std::shared_ptr<HeldFrame>(g_held));
    return o;
}
JSValue n_frame_part(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    auto* held = argc > 1 ? (std::shared_ptr<HeldFrame>*)JS_GetOpaque(argv[0], g_held_class) : nullptr;
    uint32_t i = 0;
    if (!held || JS_ToUint32(ctx, &i, argv[1]) || i >= (*held)->parts.size()) return JS_UNDEFINED;
    const auto [at, end] = (*held)->parts[i];
    return JS_NewStringLen(ctx, (*held)->text.data() + at, end - at);
}

JSValue n_log(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string level = argc > 0 ? arg_str(ctx, argv[0]) : "log";
    std::string text = argc > 1 ? arg_str(ctx, argv[1]) : "";
    vp_log("js %s: %s", level.c_str(), text.c_str());
    return JS_UNDEFINED;
}
// __native.httpFallback(body): see cinder_js_http. Outside one, nothing. Per thread (JS runs on the
// thread that holds the JS lock): each request's call has its own.
thread_local std::string* g_http_fallback = nullptr;
JSValue n_http_fallback(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (g_http_fallback && argc > 0) *g_http_fallback = arg_str(ctx, argv[0]);
    return JS_UNDEFINED;
}
// __native.httpGuarded(json): the request routes a protecting plugin is on for (js/cinder.js
// noteGuarded; core/http_guard.h). Set from JS and read in cinder_js_http, both with the JS lock held.
std::unordered_map<std::string, std::string> g_http_guarded;
// A copy of g_http_guarded under a lock of its own: for a request that can't get the JS lock while JS
// starts (cinder_js_http), which is then refused or changed as for a fault, never sent as it came.
std::mutex g_http_guarded_copy_mu;
std::unordered_map<std::string, std::string> g_http_guarded_copy;
// The same for sending a message alone (http_guards_messages), for Enter without the JS lock.
std::atomic<bool> g_messages_guarded{false};
JSValue n_http_guarded(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    bool ok = false;
    auto next = http_guard_parse(argc > 0 ? arg_str(ctx, argv[0]) : std::string(), &ok);
    if (ok) {   // (unreadable: kept as it was)
        g_http_guarded = std::move(next);
        g_messages_guarded = http_guards_messages(g_http_guarded);
        std::lock_guard<std::mutex> lk(g_http_guarded_copy_mu);
        g_http_guarded_copy = g_http_guarded;
    }
    return JS_UNDEFINED;
}
// __native.commandNames(json): the names of Cinder's commands (@api/Commands). A text that starts one is
// never sent as a message, also when JavaScript can't run it: Enter asks here then, without the JS lock.
std::mutex g_command_names_mu;
std::vector<std::string> g_command_names;
JSValue n_command_names(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    json j = json::parse(argc > 0 ? arg_str(ctx, argv[0]) : std::string(), nullptr, false);
    if (!j.is_array()) return JS_UNDEFINED;
    std::vector<std::string> next;
    for (const json& n : j)
        if (n.is_string()) next.push_back(n.get<std::string>());
    std::lock_guard<std::mutex> lk(g_command_names_mu);
    g_command_names.swap(next);
    return JS_UNDEFINED;
}
bool names_command(const std::string& text) {
    std::lock_guard<std::mutex> lk(g_command_names_mu);
    return enter_names_command(g_command_names, text);
}
// Settles promises now (a synchronous hook awaiting a plugin's async listener that does no I/O).
JSValue n_run_jobs(JSContext*, JSValueConst, int, JSValueConst*) { run_jobs(false); return JS_UNDEFINED; }
// __native.wholeBudget(): the job that is running isn't cut off sooner because Discord waits (JsSoon).
JSValue n_whole_budget(JSContext*, JSValueConst, int, JSValueConst*) { g_soon.off(); return JS_UNDEFINED; }
// __native.waitIO(ms): from code that must finish before it returns (a pre-send listener runs while
// Phoenix encodes the request), wait up to ms for queued completions (fetch, rest, ...) and run them
// here, then the promise jobs they unlock. The time budget grows by the wait. Other JS (the UI's
// calls included) waits meanwhile, so keep it for short, opt-in waits. Gateway events stay queued
// for the JS thread (js_take_io).
JSValue n_wait_io(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int32_t ms = 50;
    if (argc > 0) JS_ToInt32(ctx, &ms, argv[0]);
    if (ms < 0) ms = 0;
    if (ms > 1000) ms = 1000;
    uint64_t want = js_clock_ms() + ms + 100;
    if (g_deadline < want) g_deadline = want;
    const uint64_t t0 = js_clock_ms();
    std::deque<JsJob> work;
    {
        std::unique_lock<std::mutex> lk(jsq().mu);
        jsq().cv.wait_for(lk, std::chrono::milliseconds(ms), [] { return js_has_io(jsq()); });
        work = js_take_io(jsq());
    }
    g_soon.later(js_clock_ms() - t0);
    for (auto& job : work) job.fn();
    run_jobs(false);   // called from JS (MessageEvents' settle): its caller may still handle a rejection
    return JS_NewBool(ctx, !work.empty());
}
JSValue n_now(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewFloat64(ctx, (double)plat::now_ms()); }
// contextMenuOpen(navId): opens the plugin menu navId (served by navMenu) at the last press on a
// plugin element. False when there was none or menus are off.
JSValue n_context_menu_open(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    float x, y;
    if (argc < 1 || !click_actions_last_press(&x, &y)) return JS_FALSE;
    return JS_NewBool(ctx, nav_menu_open(arg_str(ctx, argv[0]), x, y));
}
// Whether the pointer is over a window of this process (hover: see js/cinder/ui.js watchLeave).
JSValue n_pointer_inside(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    int in = plat::pointer_inside();
    return in < 0 ? JS_UNDEFINED : JS_NewBool(ctx, in == 1);
}
#ifndef __APPLE__
// hoverEnd(): the pointer left the window with no move event: no plugin element is hovered.
JSValue n_hover_end(JSContext*, JSValueConst, int, JSValueConst*) {
    ui_inject_hover_end();
    return JS_UNDEFINED;
}
#endif
JSValue n_wake(JSContext*, JSValueConst, int, JSValueConst*) {
    { std::lock_guard<std::mutex> lk(jsq().mu); jsq().wake = true; }
    jsq().cv.notify_one();
    return JS_UNDEFINED;
}
JSValue n_setting_get(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_UNDEFINED;
    json v = cinder_setting_raw(arg_str(ctx, argv[0]).c_str(), arg_str(ctx, argv[1]).c_str());   // (js/cinder.js checks its type)
    if (v.is_null()) return JS_UNDEFINED;
    std::string s = v.dump();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
// The whole plugins.<name> object as JSON, or undefined (for migratePluginSettings).
JSValue n_plugin_settings(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    json v = cinder_plugin_settings(arg_str(ctx, argv[0]).c_str());
    if (!v.is_object()) return JS_UNDEFINED;
    std::string s = v.dump();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
JSValue n_setting_set(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    json v = arg_json(ctx, argv[2]);
    if (v.is_discarded()) return JS_FALSE;
    return JS_NewBool(ctx, cinder_setting_set(arg_str(ctx, argv[0]).c_str(), arg_str(ctx, argv[1]).c_str(), v));
}
// settingsGen(): changes with every settings change (from JS, the settings page or the file), so
// JS can keep values it read until then (settings.store).
JSValue n_settings_gen(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return JS_NewUint32(ctx, cinder_settings_generation());
}
JSValue n_plugin_enabled(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    return JS_NewBool(ctx, cinder_plugin_enabled(arg_str(ctx, argv[0]).c_str(), argc > 1 && JS_ToBool(ctx, argv[1])));
}
// VencordNative.pluginHelpers: nativeHelpers(plugin) lists a plugin's native.cpp helpers (JSON
// array of names); nativeCall(plugin, name, argsJson) runs one and returns its result as JSON.
JSValue n_native_helpers(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::string s = json(cinder_native_helper_names(arg_str(ctx, argv[0]))).dump();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
JSValue n_native_call(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_UNDEFINED;
    std::string plugin = arg_str(ctx, argv[0]), name = arg_str(ctx, argv[1]);
    const NativeHelper* h = cinder_native_helper(plugin, name);
#if defined(_M_ARM64)
    // Windows ARM64: plugins' native.cpp is written for x64 and not checked on ARM64 yet, so none
    // of it runs there, portable or not (vp_main lists them once).
    if (h) return JS_ThrowInternalError(ctx, "%s.%s: native helpers are not available on Windows ARM64 yet", plugin.c_str(), name.c_str());
#endif
    if (h && !h->portable && !cinder_native_helpers_ready())
        return JS_ThrowInternalError(ctx, "%s.%s: native helpers are not available on this Phoenix build", plugin.c_str(), name.c_str());
    if (!h) return JS_ThrowReferenceError(ctx, "%s has no native helper %s", plugin.c_str(), name.c_str());
    json args = arg_json(ctx, argv[2]);
    if (!args.is_array()) args = json::array();
    std::string s;
    try {
        s = h->fn(args).dump(-1, ' ', false, json::error_handler_t::replace);
    } catch (const std::exception& e) {
        return JS_ThrowInternalError(ctx, "%s.%s: %s", plugin.c_str(), name.c_str(), e.what());
    }
    return JS_NewStringLen(ctx, s.data(), s.size());
}
// toast(text, kind): Phoenix's own toast (0 message, 1 success, 2 failure); false if unavailable.
// themeTokens(): Phoenix's theme token names and default colours, JSON {names, dark, light?,
// current?} (0xRRGGBBAA numbers; current: "dark" | "light" | "midnight" | "darker"), "" before themes
// are ready.
// themePluginColors(plugin, json): the plugin's colours, {dark: {token: 0xRRGGBBAA}, light: {...}}
// (dark for dark, midnight and darker), "{}" to clear; returns how many tokens were known, -1 when
// themes are off (ui/themes.cpp).
JSValue n_theme_tokens(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::string s = themes_defaults_json();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
JSValue n_theme_plugin_colors(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_NewInt32(ctx, -1);
    std::string plugin = arg_str(ctx, argv[0]);
    json j = arg_json(ctx, argv[1]);
    if (plugin.empty() || !j.is_object()) return JS_NewInt32(ctx, -1);
    std::vector<std::pair<std::string, uint32_t>> colours[2];
    const char* keys[2] = {"dark", "light"};
    for (int k = 0; k < 2; k++) {
        auto it = j.find(keys[k]);
        if (it == j.end() || !it->is_object()) continue;
        for (auto& [name, v] : it->items())
            if (v.is_number_unsigned() || v.is_number_integer()) colours[k].emplace_back(name, (uint32_t)v.get<int64_t>());
    }
    return JS_NewInt32(ctx, themes_set_plugin_colors(plugin, colours[0], colours[1]));
}
JSValue n_toast(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !toast_available()) return JS_FALSE;
    int kind = 0;
    if (argc > 1) JS_ToInt32(ctx, &kind, argv[1]);
    toast_show(arg_str(ctx, argv[0]), kind);
    return JS_TRUE;
}
// iconMarker(path, svg, rgba, size, tip): marker text that draws an icon inside text ("" if
// unavailable); tip: the text of the Tooltip around it (shown when the icon is hovered: ui/tooltip.cpp).
// appFocused(): whether one of this process's windows is the foreground window.
// noticeShow(id, text, button, colour, account) / noticeClear(id): Phoenix's notice bar (core/notice.cpp). account: the user id
// (a text, "0" when it isn't known) of the only account that may see it; without it, whichever account is up.
// Clicks come back as __cinder.noticeEvent(id, "button" | "close" | "gone" | "hidden" | "off").
// A notice's id: a whole number from 1 to 2^53-1 (core/notice_id.h). False for anything else, which names no notice.
static bool notice_id_arg(JSContext* ctx, JSValueConst v, uint64_t* id) {
    double d = 0;
    return JS_IsNumber(v) && JS_ToFloat64(ctx, &d, v) == 0 && notice_id(true, d, id);
}
JSValue n_notice_show(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    uint64_t id = 0;
    if (argc < 4 || !notice_available() || !notice_id_arg(ctx, argv[0], &id)) return JS_FALSE;
    static bool listening = false;
    if (!listening) {
        listening = true;
        notice_set_listener([](uint64_t id, const char* what) {
            std::string i = std::to_string(id), w = what;
            post([i, w] {
                if (w == "off") call_cinder("noticeOff", {i});   // the core's own notice, the Notices API doesn't know it
                call_cinder("noticeEvent", {i, w});
            });
        });
    }
    int32_t colour = 0;
    JS_ToInt32(ctx, &colour, argv[3]);
    const bool own = argc > 4 && JS_IsString(argv[4]);
    notice_show(id, arg_str(ctx, argv[1]), arg_str(ctx, argv[2]), colour, own ? NoticeStay::this_account : NoticeStay::any_account,
                own ? strtoull(arg_str(ctx, argv[4]).c_str(), nullptr, 10) : 0);
    return JS_TRUE;
}
// optionState(plugin, '{"hidden":[key...],"disabled":[key...]}'): the plugin's options that a
// Vencord hidden() / disabled() function hides or disables now.
JSValue n_option_state(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_UNDEFINED;
    json st = arg_json(ctx, argv[1]);
    auto keys = [&](const char* name) {
        std::vector<std::string> list;
        if (st.is_object() && st[name].is_array())
            for (const json& k : st[name]) if (k.is_string()) list.push_back(k.get<std::string>());
        return list;
    };
    native_page_set_option_state(arg_str(ctx, argv[0]), keys("hidden"), keys("disabled"));
    return JS_UNDEFINED;
}
JSValue n_ui_set(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_UNDEFINED;
    static bool listening = false;
    if (!listening) {
        listening = true;
        ui_inject_set_click_listener([](uint64_t id, int button) {
            std::string i = std::to_string(id), b = std::to_string(button);
            post([i, b] { call_cinder("uiClick", {i, b}); });
        });
        native_tree_set_input_listener([](const std::string& id, const std::string& text) {
            post([id, text] { call_cinder("uiInput", {id, text}); });
        });
        native_page_set_expand_listener([](const std::string& plugin, bool open) {
            post([plugin, open] { call_cinder("settingsExpanded", {plugin, open ? "1" : ""}); });
        });
    }
    ui_inject_set(arg_str(ctx, argv[0]), arg_json_text(ctx, argv[1]));
    return JS_UNDEFINED;
}
// draftText(): the open message box's text (ui/ui_inject.cpp; Vencord's DraftStore).
JSValue n_draft_text(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    static bool listening = false;
    if (!listening) {
        listening = true;
        ui_inject_set_draft_listener([](bool) { post([] { call_cinder("draftChanged", {}); }); });
    }
    std::string t = ui_inject_draft();
    return JS_NewStringLen(ctx, t.data(), t.size());
}
// modalOpen(key): opens Cinder modal `key` (its tree is the slot "modal:<key>"); false when
// modals are off. Cinder.modalDrawn(key) runs once it is built into a frame, which can be seconds later, and
// Cinder.modalClosed(key) once it is closed, by modalClose or by Phoenix.
JSValue n_modal_open(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    static bool listening = false;
    if (!listening) {
        listening = true;
        modal_set_closed_listener([](const std::string& key) { post([key] { call_cinder("modalClosed", {key}); }); });
        modal_set_drawn_listener([](const std::string& key) { post([key] { call_cinder("modalDrawn", {key}); }); });
    }
    if (argc < 1) return JS_FALSE;
    return modal_request_open(arg_str(ctx, argv[0])) ? JS_TRUE : JS_FALSE;
}
// modalClose(key): closes Cinder modal `key`.
JSValue n_modal_close(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    return modal_request_close(arg_str(ctx, argv[0])) ? JS_TRUE : JS_FALSE;
}
// appendDraftText(text): adds text at the end of the open message box; false when this build can't.
JSValue n_append_draft_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !ui_inject_can_write_draft()) return JS_FALSE;
    ui_inject_append_draft(arg_str(ctx, argv[0]));
    return JS_TRUE;
}
// replaceDraftText(expected, text): replaces the open message box's text with `text`, if it still
// holds `expected` when the next frame applies it; false when this build can't write the box.
JSValue n_replace_draft_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2 || !ui_inject_can_write_draft()) return JS_FALSE;
    ui_inject_replace_draft(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]));
    return JS_TRUE;
}
// accountPanelCards(): the slot "accountpanel-above" is a card in the account panel's column, with the room it needs.
JSValue n_account_panel_cards(JSContext*, JSValueConst, int, JSValueConst*) { return ui_inject_account_cards() ? JS_TRUE : JS_FALSE; }
// messageTopSlot(): elements above a message's text draw on this build (ui/message_top.cpp on
// Windows, platform/mac/message_top_mac.cpp on macOS; set once one has been drawn).
// MessageAccessories puts { top: true } accessories there.
std::atomic<bool> g_message_top{false};
JSValue n_message_top_slot(JSContext*, JSValueConst, int, JSValueConst*) { return g_message_top ? JS_TRUE : JS_FALSE; }
// channelListRows(): the server channel list rows that take plugins' channelListName (ui/channel_list.cpp):
// bit 1 voice rows, bit 2 text rows. 0 where there is no such hook (Linux and macOS for now, a build
// whose finders failed, or after the hook turned itself off).
std::atomic<int> g_channel_list_rows{0};
JSValue n_channel_list_rows(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewInt32(ctx, g_channel_list_rows.load()); }
// assetOverrides(json?): the JS plugins' asset overrides ({"<path>": {"path": ...} | {"data": ...}},
// every one at once; core/asset_overrides.cpp). With no argument only asks. True when the hook is on.
JSValue n_asset_overrides(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || JS_IsUndefined(argv[0])) return JS_NewBool(ctx, asset_overrides_active());
    return JS_NewBool(ctx, asset_overrides_set(arg_json_text(ctx, argv[0])));
}
// assetOverridesPlatform(): whether this platform's Cinder can override assets at all (Windows
// only for now: the patcher finds asset_embedded_get only in the Windows build).
JSValue n_asset_overrides_platform(JSContext*, JSValueConst, int, JSValueConst*) {
#if defined(_WIN32) && !defined(_M_ARM64)   // ARM64: its hook is not ported yet
    return JS_TRUE;
#else
    return JS_FALSE;
#endif
}
// loadingQuotes(json?): sets the connecting screen's quotes ({"<plugin>": {"quotes": [...],
// "discord": bool}}, every source at once; core/loading_quotes.cpp) and saves them for the next
// start. With no argument only asks. True when this build shows them.
JSValue n_loading_quotes(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || JS_IsUndefined(argv[0])) return JS_NewBool(ctx, loading_quotes_active());
    return JS_NewBool(ctx, loading_quotes_set(arg_json_text(ctx, argv[0])));
}
// loadingQuotesPlatform(): whether this platform's Cinder can show them at all (Windows only for
// now: the patcher finds loading_tip_text only in the Windows build).
JSValue n_loading_quotes_platform(JSContext*, JSValueConst, int, JSValueConst*) {
#if defined(_WIN32) && !defined(_M_ARM64)   // ARM64: its hook is not ported yet
    return JS_TRUE;
#else
    return JS_FALSE;
#endif
}
// serverMenus(): whether Cinder can add to the menu of a server on this build (ui/nav_menus.cpp, installed
// before the plugins start; not on macOS).
JSValue n_server_menus(JSContext* ctx, JSValueConst, int, JSValueConst*) {
#ifdef __APPLE__
    return JS_NewBool(ctx, false);
#else
    return JS_NewBool(ctx, nav_menus_guild_on());
#endif
}
JSValue n_notice_clear(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    uint64_t id = 0;
    if (argc > 0 && notice_id_arg(ctx, argv[0], &id)) notice_clear(id);   // (never 0, "the one that is up")
    return JS_UNDEFINED;
}
// notifLogAdd(json, limit) / notifLogGet(): the Notification Log on Cinder's settings tab
// (ui/native_page.cpp keeps it, in notification-log.json).
JSValue n_notif_log_add(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    int limit = 50;
    if (argc > 1) JS_ToInt32(ctx, &limit, argv[1]);
    cinder_notif_log_add(arg_json_text(ctx, argv[0]), limit);
    return JS_UNDEFINED;
}
JSValue n_notif_log_get(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::string s = cinder_notif_log_json();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
JSValue n_app_focused(JSContext*, JSValueConst, int, JSValueConst*) {
    return plat::app_focused() ? JS_TRUE : JS_FALSE;
}
JSValue n_icon_marker(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 4) return JS_NewString(ctx, "");
    uint32_t rgba = 0;
    double size = 0;
    JS_ToUint32(ctx, &rgba, argv[2]);
    JS_ToFloat64(ctx, &size, argv[3]);
#ifdef __APPLE__
    std::string m = inline_icon_marker(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]), rgba, (float)size);
#else
    std::string tip = argc > 4 && JS_IsString(argv[4]) ? arg_str(ctx, argv[4]) : std::string();
    std::string m = inline_icon_marker_tip(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]), rgba, (float)size, tip);
#endif
    return JS_NewStringLen(ctx, m.data(), m.size());
}
// The width, height and radius after an image's address. False when one of them can't be a number.
bool image_size(JSContext* ctx, int argc, JSValueConst* argv, float* size) {
    for (int i = 0; i < 3; i++) {
        double v = 0;
        if (i + 1 < argc && JS_ToFloat64(ctx, &v, argv[i + 1]) < 0) { JS_FreeValue(ctx, JS_GetException(ctx)); return false; }
        if (v != v) return false;
        size[i] = (float)(v > 1e6 ? 1e6 : v < -1e6 ? -1e6 : v);   // both are out of range (inline_icons.cpp), and fit in a float
    }
    return true;
}
// imageMarker(url, w, h, radius): marker text that draws an image (Vencord's <img>) w x h px from
// its top-left ("" if unavailable). See core/inline_icons.cpp.
JSValue n_image_marker(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    float size[3];
    if (argc < 3 || !image_size(ctx, argc, argv, size)) return JS_NewString(ctx, "");
    bool in_text = argc > 4 && JS_ToBool(ctx, argv[4]) > 0;
    std::string m = inline_image_marker(arg_str(ctx, argv[0]), size[0], size[1], size[2], in_text);
    return JS_NewStringLen(ctx, m.data(), m.size());
}
// imageReady(url, w, h, radius): whether the image of that marker is loaded and can be drawn.
JSValue n_image_ready(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    float size[3];
    if (argc < 3 || !image_size(ctx, argc, argv, size)) return JS_FALSE;
    return JS_NewBool(ctx, inline_image_ready(arg_str(ctx, argv[0]), size[0], size[1], size[2]));
}
JSValue n_inject(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !gateway_can_inject()) return JS_FALSE;
    std::string frame = arg_str(ctx, argv[0]);
    if (!token_guard::dispatch_ok(frame)) {
        vp_log("js: an event a plugin made up was refused (no dispatch, or one that starts a connection)");
        return JS_FALSE;
    }
    gateway_inject(std::move(frame));
    return JS_TRUE;
}
JSValue n_copy(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    bool ok = plat::clipboard_set(arg_str(ctx, argv[0]));
    return JS_NewBool(ctx, ok);
}
// DataStore: one JSON file, read once at startup and rewritten (atomically) on change.
JSValue n_data_load(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::string s;
    std::filesystem::path path = g_user_dir.parent_path() / "datastore.json";
    if (!read_file(path, s)) {
        std::error_code ec;
        if (!std::filesystem::exists(path, ec) && !ec) return JS_NULL;   // none yet
        return JS_ThrowInternalError(ctx, "datastore.json exists but cannot be read");
    }
    return JS_NewStringLen(ctx, s.data(), s.size());
}
// dataKeepBad(): datastore.json could not be read or parsed; renames it to
// datastore.json.bad-<unix time> so the next save does not write over it. The new name, or false.
JSValue n_data_keep_bad(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::filesystem::path path = g_user_dir.parent_path() / "datastore.json";
    auto secs = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    std::string name = "datastore.json.bad-" + std::to_string(secs);
    std::error_code ec;
    std::filesystem::rename(path, path.parent_path() / name, ec);
    if (ec) {
        vp_log("js: datastore.json: cannot rename it to %s: %s", name.c_str(), ec.message().c_str());
        return JS_FALSE;
    }
    vp_log("js: datastore.json could not be read, kept as %s", name.c_str());
    return JS_NewStringLen(ctx, name.data(), name.size());
}
// settingsBackup(): the settings as they are now, in a new file next to settings.json, in the form
// Import Settings takes back. The file's path once it was read back whole, else false.
JSValue n_settings_backup(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const std::filesystem::path file = cinder_settings_copy_before_import();
    if (file.empty()) {
        vp_log("settings: no copy made before an import, settings.json could not be saved or read, or the copy not written");
        return JS_FALSE;
    }
    const std::string path = ustr(file);
    vp_log("settings: copied before an import");
    return JS_NewStringLen(ctx, path.data(), path.size());
}
// settingsFlush(): writes the changes made so far into settings.json now. False when that failed.
JSValue n_settings_flush(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return JS_NewBool(ctx, cinder_settings_flush());
}
JSValue n_data_save(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::string s = arg_str(ctx, argv[0]);
    bool ok = plat::write_file_atomic(g_user_dir.parent_path() / "datastore.json", s);
    return JS_NewBool(ctx, ok);
}
// notify(title, body, id): a Windows notification; clicking it calls __cinder.notificationClick(id).
JSValue n_notify(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    std::string title = arg_str(ctx, argv[0]), body = arg_str(ctx, argv[1]);
    std::string id = arg_str(ctx, argv[2]);
    cinder_notify(title, body, [id] { post([id] { call_cinder("notificationClick", {id}); }); });
    return JS_TRUE;
}

// fetch(id, method, url, headersJson, body): runs on a worker thread, then calls
// __cinder.fetchDone(id, status, error, headers, body) on the JS thread.
// Bytes of an ArrayBuffer or typed array (a Uint8Array, a DataView...), else the value as UTF-8 text.
std::string arg_bytes(JSContext* ctx, JSValueConst v) {
    size_t n = 0;
    if (uint8_t* p = JS_GetArrayBuffer(ctx, &n, v)) return std::string((const char*)p, n);
    JS_FreeValue(ctx, JS_GetException(ctx));   // not an ArrayBuffer: clear the TypeError
    size_t off = 0, len = 0, per = 0;
    JSValue buf = JS_GetTypedArrayBuffer(ctx, v, &off, &len, &per);
    if (!JS_IsException(buf)) {
        uint8_t* p = JS_GetArrayBuffer(ctx, &n, buf);
        std::string out = p && off + len <= n ? std::string((const char*)p + off, len) : std::string();
        JS_FreeValue(ctx, buf);
        return out;
    }
    JS_FreeValue(ctx, JS_GetException(ctx));
    return arg_str(ctx, v);
}

JSValue n_fetch(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 5) return JS_FALSE;
    std::string id = arg_str(ctx, argv[0]), method = arg_str(ctx, argv[1]), url = arg_str(ctx, argv[2]);
    std::vector<std::pair<std::string, std::string>> headers;
    bool bad_header = false;
    json h = arg_json(ctx, argv[3]);
    if (h.is_object())
        for (auto& [k, v] : h.items()) {
            if (!v.is_string()) continue;
            if (!header_ok(k, v.get_ref<const std::string&>())) bad_header = true;   // CR/LF: a header (or body) of its own
            headers.emplace_back(k, v.get<std::string>());
        }
    auto done = [id](FetchResult r) {
        post([id, r = std::move(r)] {
            call_cinder_bin("fetchDone", {id, std::to_string(r.status), r.error, r.headers}, r.body);
        });
    };
    if (bad_header) {   // the whole request is refused, as a browser's fetch throws
        FetchResult r;
        r.error = "bad header name or value (CR, LF or NUL)";
        done(std::move(r));
        return JS_TRUE;
    }
    // fetch's redirect: "manual" (6th argument): the 3xx itself, with its Location header.
    if (argc > 5 && arg_str(ctx, argv[5]) == "manual") {
#ifdef __APPLE__
        FetchResult r;
        r.error = "redirect: manual not supported on macOS";
        done(std::move(r));
#else
        cinder_fetch_no_redirect(method, url, std::move(headers), arg_bytes(ctx, argv[4]), done);
#endif
        return JS_TRUE;
    }
    cinder_fetch(method, url, std::move(headers), arg_bytes(ctx, argv[4]), done);
    return JS_TRUE;
}

// Discord's gateway connections, fed by the outgoing hooks (cinder_js_gateway_sent, below). Never destroyed: Phoenix's
// threads still use it at exit.
Connections& g_connections = *new Connections;

// changesHeld(): whether rest() refuses changes, as two accounts are connected, one just left, or one may be
// about to come (core/connections.h). Not while an account signs in: a change waits for that (core/rest.h).
// __cinder.accountsChanged() when that or the accounts change.
JSValue n_changes_held(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, !g_connections.may_ask(plat::now_ms())); }

// accountConnected(id): whether that account is; true as well when a connection's account isn't known.
JSValue n_account_connected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return JS_NewBool(ctx, argc > 0 && g_connections.maybe(strtoull(arg_str(ctx, argv[0]).c_str(), nullptr, 10)));
}

// rest(id, method, path, body[, contentType]): a Discord API request through Phoenix's own client
// (core/rest.cpp), then __cinder.restDone(id, status, body, error) on the JS thread. body is JSON
// text, or bytes (an ArrayBuffer or typed array) with a multipart contentType.
JSValue n_rest(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 4) return JS_FALSE;
    std::string id = arg_str(ctx, argv[0]), method = arg_str(ctx, argv[1]);
    static const std::pair<const char*, int> kTags[] = {{"GET", 1}, {"POST", 2}, {"PUT", 3}, {"DELETE", 4}, {"PATCH", 8}};
    int tag = 0;
    for (auto& [name, t] : kTags) if (method == name) tag = t;
    if (!tag) return JS_FALSE;
    std::string content_type = argc > 4 && !JS_IsUndefined(argv[4]) ? arg_str(ctx, argv[4]) : std::string();
    const std::string path = arg_str(ctx, argv[2]);
    if (token_guard::route_is_private(method, path)) {
        post([id] { call_cinder("restDone", {id, "0", "", "plugins can't use Discord's sign-in routes"}); });
        return JS_TRUE;
    }
    const bool account = token_guard::route_is_account(method, path);
    if (account && !token_guard::account_change_ok(arg_bytes(ctx, argv[3]))) {
        post([id] { call_cinder("restDone", {id, "0", "", "plugins can't change your email address or password"}); });
        return JS_TRUE;
    }
    // A change would go out as whichever account Phoenix's REST client is for, and Cinder can't tell which one is shown.
    // Reading goes on. js/cinder/rest.js says it.
    const uint64_t may_change = method == "GET" ? 0 : g_connections.may_ask(plat::now_ms());
    if (method != "GET" && !may_change) {
        post([id] { call_cinder("restDone", {id, "0", "", kRestHeld}); });
        return JS_TRUE;
    }
    cinder_rest(tag, path, arg_bytes(ctx, argv[3]), [id, account](int status, std::string body, std::string error) {
        if (account) token_guard::hide_answer(&body);
        post([id, status, body = std::move(body), error = std::move(error)] {
            call_cinder("restDone", {id, std::to_string(status), body, error});
        });
    }, content_type, may_change);
    return JS_TRUE;
}

// __native.decodeImage(bytes): decodes a PNG, JPEG, GIF (first frame), BMP or TIFF with Windows
// Imaging Component (Linux: PNG, JPEG, GIF, BMP, and WebP with the system's libwebp; see
// platform/linux/image.cpp) into { width, height, data } (data: ArrayBuffer of RGBA, straight
// alpha), or null. Up to 4096x4096. Synchronous; for small images (avatars, emoji, stickers).
JSValue n_decode_image(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NULL;
    std::string bytes = arg_bytes(ctx, argv[0]);
    if (bytes.empty() || bytes.size() > (64u << 20)) return JS_NULL;
    uint32_t w = 0, h = 0;
    std::string px;
    if (!plat::decode_image(bytes, w, h, px)) return JS_NULL;
    JSValue out = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, out, "width", JS_NewInt32(ctx, (int)w));
    JS_SetPropertyStr(ctx, out, "height", JS_NewInt32(ctx, (int)h));
    JS_SetPropertyStr(ctx, out, "data", JS_NewArrayBufferCopy(ctx, (const uint8_t*)px.data(), px.size()));
    return out;
}

// __native.guildOpen(id): the server that is open now, "" for none, told when it changes (js/cinder/stores.js). For what Discord
// paints while the JS runtime is busy (ui/name_colors.h).
std::atomic<uint64_t> g_open_guild{0};
JSValue n_guild_open(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    g_open_guild = strtoull(argc > 0 ? arg_str(ctx, argv[0]).c_str() : "", nullptr, 10);
    return JS_UNDEFINED;
}

// __native.requestRedraw(): asks Phoenix's windows to draw again (after data plugins show changed).
JSValue n_request_redraw(JSContext*, JSValueConst, int, JSValueConst*) {
    native_page_request_redraw();
    return JS_UNDEFINED;
}

// __native.revealSpoilers(ids): the messages whose text spoilers are open, a JSON list of ids that replaces
// the one before ("[]": none). False when this build can't (ui/spoilers.cpp).
JSValue n_reveal_spoilers(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    json j = argc < 1 ? json() : json::parse(arg_str(ctx, argv[0]), nullptr, false);
    if (!j.is_array()) return JS_FALSE;
    std::vector<uint64_t> ids;
    for (const json& v : j)
        if (v.is_string()) ids.push_back(strtoull(v.get_ref<const std::string&>().c_str(), nullptr, 10));
    if (!spoilers_reveal(ids)) return JS_FALSE;
    native_page_request_redraw();
    return JS_TRUE;
}

// __native.decorationsChanged(): what decorators show changed (e.g. a presence, for
// PlatformIndicators). The native caches of decorator answers (message headers, member and DM rows)
// drop what they hold, and Phoenix's windows draw again, so rows update without a hover or click.
// Not when no row has ever asked for a decoration: on a build without those hooks (Linux) presences,
// which come several times a second in a big server, would redraw everything for nothing.
std::atomic<uint32_t> g_deco_gen{1};
std::atomic<bool> g_deco_asked{false};
#ifdef __linux__
}  // namespace
void modal_redraw_request_later();   // ui/modal.cpp
namespace {
#endif
JSValue n_decorations_changed(JSContext*, JSValueConst, int, JSValueConst*) {
    g_deco_gen.fetch_add(1);
#ifdef __linux__
    if (g_deco_asked.load()) modal_redraw_request_later();
#else
    if (g_deco_asked.load()) native_page_request_redraw();
#endif
    return JS_UNDEFINED;
}

// Hands a link to the OS from a thread of its own. The shell can take seconds to answer and may send
// messages to Phoenix's window, whose thread waits for the JS lock when a click or a menu asks plugins:
// opened under the lock, that is a Discord that stands still.
void open_link_later(const std::string& url) {
    plat::start_thread(256 << 10, [url] { cinder_open_url_direct(url); });
}

JSValue n_open_url(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::string url = arg_str(ctx, argv[0]);
    if (!cinder_allowed_link(url)) return JS_FALSE;   // links and the app links in core/link_schemes.h
    open_link_later(url);
    return JS_TRUE;
}

// __native.hostInfo(): what this host is, as JSON. The desktop core gives no
// "features": js/cinder.js then takes a feature as there when its functions are, as for a core from
// before hostInfo. "off": what this version of Discord broke (core/broken.h), only when there is something. "states": what the installs came to (core/health.h cinder_feature), once
// they ran. Nothing about the account or the user is in it.
// __native.composerAtEnter(): whether this core stops a message at Enter (ui/composer.cpp's hook is
// in): js/cinder.js's feature "message.cancel".
std::atomic<bool> g_composer_at_enter{false};
JSValue n_composer_at_enter(JSContext*, JSValueConst, int, JSValueConst*) {
    return g_composer_at_enter.load() ? JS_TRUE : JS_FALSE;
}

JSValue n_host_info(JSContext* ctx, JSValueConst, int, JSValueConst*) {
#if defined(__linux__)
    const char* platform = "linux";
#elif defined(__APPLE__)
    const char* platform = "macos";
#elif defined(_WIN32)
    const char* platform = "windows";
#else
    const char* platform = "unknown";
#endif
#if defined(_M_ARM64) || defined(__aarch64__)
    const char* arch = "arm64";
#elif defined(_M_X64) || defined(__x86_64__)
    const char* arch = "x64";
#else
    const char* arch = "unknown";
#endif
    std::string s = std::string("{\"contract\": 1, \"platform\": \"") + platform + "\", \"client\": \"phoenix\", \"arch\": \"" + arch + "\"";
    const BrokenList& off = cinder_broken();
    if (!off.plugins.empty() || !off.features.empty()) s += ", \"off\": " + json{{"plugins", off.plugins}, {"features", off.features}}.dump();
    if (const std::string states = cinder_features_json(); !states.empty()) s += ", \"states\": " + states;
    s += "}";
    return JS_NewStringLen(ctx, s.data(), s.size());
}

// __native.navigate(path, inClient): opens a channel or message, as Vencord's
// NavigationRouter.transitionTo. Only Discord's channel paths: /channels/@me,
// /channels/<guild or @me>/<channel>[/<message>], ids digits only, so nothing free-form reaches
// Phoenix's link handler. The link discord://-<path> goes to Phoenix's own handler (ui/navigate.cpp)
// or, without it, to the OS; with inClient true (a Discord web link the runtime keeps in the client,
// js/cinder.js openUrl) not to the OS: false, and the runtime opens the web link instead.
bool navigate_path_ok(const std::string& path) {
    static const std::string kPrefix = "/channels/";
    if (path.compare(0, kPrefix.size(), kPrefix) != 0) return false;
    std::vector<std::string> parts;
    for (size_t i = kPrefix.size();;) {
        size_t j = path.find('/', i);
        parts.push_back(path.substr(i, j == std::string::npos ? std::string::npos : j - i));
        if (j == std::string::npos) break;
        i = j + 1;
    }
    auto id = [](const std::string& s) {
        return !s.empty() && s.size() <= 20 && s.find_first_not_of("0123456789") == std::string::npos;
    };
    if (parts.empty() || parts.size() > 3) return false;
    if (parts[0] != "@me" && !id(parts[0])) return false;
    if (parts.size() == 1) return parts[0] == "@me";   // a server without a channel: Phoenix's route needs one
    for (size_t k = 1; k < parts.size(); k++)
        if (!id(parts[k])) return false;
    return true;
}
JSValue n_navigate(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::string path = arg_str(ctx, argv[0]);
    if (!navigate_path_ok(path)) {
        vp_log("navigate: refused a path of %zu bytes (only /channels/... with numeric ids)", path.size());
        return JS_FALSE;
    }
    std::string url = "discord://-" + path;
    if (ui_open_deep_link(url)) return JS_TRUE;
    if (argc >= 2 && JS_ToBool(ctx, argv[1]) > 0) return JS_FALSE;
    open_link_later(url);
    return JS_TRUE;
}

// __native.messageClicksOn(): whether a keybind's reply/edit can run on this build.
JSValue n_message_clicks_on(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, click_actions_on()); }
// __native.dropKeyCommands(): drops a keybind's reply/edit still waiting to run; whether one was.
JSValue n_drop_key_commands(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, click_actions_drop_key_commands()); }

// __native.keyPressedWithin(vk, ms): held now, or pressed in Phoenix within the last ms.
JSValue n_key_pressed_within(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int32_t vk = 0, ms = 0;
    if (argc < 2 || JS_ToInt32(ctx, &vk, argv[0]) || JS_ToInt32(ctx, &ms, argv[1])) return JS_FALSE;
    return JS_NewBool(ctx, cinder_key_pressed_within(vk, (unsigned)ms));
}

// __native.keyWant(vk, mods, on): count a plugin keybind in or out (core/links.cpp or
// platform/linux/keys.cpp swallows it).
JSValue n_key_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int32_t vk = 0, mods = 0;
    if (argc < 3 || JS_ToInt32(ctx, &vk, argv[0]) || JS_ToInt32(ctx, &mods, argv[1])) return JS_FALSE;
    cinder_key_want(vk, mods, JS_ToBool(ctx, argv[2]) > 0);
    return JS_TRUE;
}

JSValue n_flux_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
JSValue n_gateway_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
JSValue n_flux_unwant(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);
JSValue n_gateway_unwant(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv);

// openFile(id, title): the system "Open" dialog on a worker thread, then
// __cinder.fileDone(id, name, error, bytes) on the JS thread (name "" when cancelled).
JSValue n_open_file(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string id = argc > 0 ? arg_str(ctx, argv[0]) : "";
    std::string title = argc > 1 ? arg_str(ctx, argv[1]) : std::string("Choose a file");
    plat::pick_file(title, [id](std::string name, std::string error, std::string bytes) {
        vp_log("openFile: dialog closed (%s, %zu bytes%s%s)", name.empty() ? "no file" : "a file", bytes.size(), error.empty() ? "" : ", ", error.c_str());
        post([id, name = std::move(name), error = std::move(error), bytes = std::move(bytes)] {
            call_cinder_bin("fileDone", {id, name, error}, bytes);
        });
    });
    return JS_UNDEFINED;
}

// devLog(level, text): the whole text for plugin-dev.log (core/dev_log.h). False when that is off: cinder.js then stops asking.
JSValue n_dev_log(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (g_dev_log.on() && argc >= 2) g_dev_log.write(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]));
    return JS_NewBool(ctx, g_dev_log.on());
}

#ifdef __linux__
// vencordApps(): "Vencord", "Vesktop", both on a line each or "": whose settings are on this computer.
// readVencordSettings(app): that file's text, or undefined. Only for a click of the user's (core/import_vencord.cpp).
JSValue n_vencord_apps(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const std::string s = cinder_vencord_apps();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
JSValue n_read_vencord_settings(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string text;
    if (argc < 1 || !cinder_read_vencord_settings(arg_str(ctx, argv[0]), text)) return JS_UNDEFINED;
    return JS_NewStringLen(ctx, text.data(), text.size());
}
#endif

JSValue n_user_plugin_questions(JSContext*, JSValueConst, int, JSValueConst*);   // below, with the plugins
JSValue n_user_plugin_answer(JSContext*, JSValueConst, int, JSValueConst*);
// readyMissed(): the user is signed in, but READY came before Cinder's hooks, so no CONNECTION_OPEN comes.
JSValue n_ready_missed(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, cinder_gateway_ready_missed()); }

void install_native() {
    JS_NewClassID(g_rt, &g_held_class);
    JSClassDef held{};
    held.class_name = "CinderFrame";
    held.finalizer = held_free;
    JS_NewClass(g_rt, g_held_class, &held);
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue n = JS_NewObject(g_ctx);
    struct { const char* name; JSCFunction* fn; int len; } fns[] = {
        {"log", n_log, 2}, {"now", n_now, 0}, {"pointerInside", n_pointer_inside, 0}, {"contextMenuOpen", n_context_menu_open, 1}, {"wake", n_wake, 0},
        {"settingGet", n_setting_get, 2}, {"pluginSettings", n_plugin_settings, 1}, {"settingSet", n_setting_set, 3}, {"pluginEnabled", n_plugin_enabled, 2},
        {"inject", n_inject, 1}, {"copy", n_copy, 1}, {"openUrl", n_open_url, 1}, {"navigate", n_navigate, 2}, {"messageClicksOn", n_message_clicks_on, 0}, {"dropKeyCommands", n_drop_key_commands, 0}, {"requestRedraw", n_request_redraw, 0}, {"revealSpoilers", n_reveal_spoilers, 1}, {"guildOpen", n_guild_open, 1}, {"decorationsChanged", n_decorations_changed, 0}, {"decodeImage", n_decode_image, 1}, {"fluxWant", n_flux_want, 1}, {"gatewayWant", n_gateway_want, 1}, {"frameHeld", n_frame_held, 0}, {"framePart", n_frame_part, 2}, {"fluxUnwant", n_flux_unwant, 1}, {"gatewayUnwant", n_gateway_unwant, 1},
        {"wholeBudget", n_whole_budget, 0}, {"dataLoad", n_data_load, 0}, {"dataSave", n_data_save, 1}, {"notify", n_notify, 3}, {"fetch", n_fetch, 6}, {"rest", n_rest, 5}, {"changesHeld", n_changes_held, 0}, {"accountConnected", n_account_connected, 1}, {"runJobs", n_run_jobs, 0}, {"waitIO", n_wait_io, 1}, {"httpFallback", n_http_fallback, 1}, {"httpGuarded", n_http_guarded, 1}, {"commandNames", n_command_names, 1}, {"keyPressedWithin", n_key_pressed_within, 2}, {"keyWant", n_key_want, 3}, {"openFile", n_open_file, 2},
        {"nativeHelpers", n_native_helpers, 1}, {"nativeCall", n_native_call, 3}, {"toast", n_toast, 2}, {"themeTokens", n_theme_tokens, 0}, {"themePluginColors", n_theme_plugin_colors, 2}, {"iconMarker", n_icon_marker, 5}, {"imageMarker", n_image_marker, 5}, {"imageReady", n_image_ready, 4}, {"appFocused", n_app_focused, 0}, {"notifLogAdd", n_notif_log_add, 2}, {"notifLogGet", n_notif_log_get, 0}, {"noticeShow", n_notice_show, 4}, {"noticeClear", n_notice_clear, 1}, {"uiSet", n_ui_set, 2}, {"optionState", n_option_state, 2}, {"draftText", n_draft_text, 0}, {"appendDraftText", n_append_draft_text, 1}, {"replaceDraftText", n_replace_draft_text, 2}, {"modalOpen", n_modal_open, 1}, {"modalClose", n_modal_close, 1},
        {"messageTopSlot", n_message_top_slot, 0},
        {"accountPanelCards", n_account_panel_cards, 0},
#ifndef __APPLE__   // there js/cinder/ui.js renders a hovered button again (platform/mac/ui_inject_mac.cpp)
        {"hoverEnd", n_hover_end, 0},
#endif
        {"channelListRows", n_channel_list_rows, 0},
        {"serverMenus", n_server_menus, 0},
        {"assetOverrides", n_asset_overrides, 1},
        {"assetOverridesPlatform", n_asset_overrides_platform, 0},
        {"loadingQuotes", n_loading_quotes, 1},
        {"loadingQuotesPlatform", n_loading_quotes_platform, 0},
        {"dataKeepBad", n_data_keep_bad, 0},
        {"settingsBackup", n_settings_backup, 0},
#ifdef __linux__
        {"vencordApps", n_vencord_apps, 0}, {"readVencordSettings", n_read_vencord_settings, 1},
#endif
        {"settingsFlush", n_settings_flush, 0},
        {"settingsGen", n_settings_gen, 0},
        {"userPluginQuestions", n_user_plugin_questions, 0}, {"userPluginAnswer", n_user_plugin_answer, 3}, {"readyMissed", n_ready_missed, 0}, {"devLog", n_dev_log, 2},
        {"hostInfo", n_host_info, 0}, {"composerAtEnter", n_composer_at_enter, 0},
        {"updateInfo", cinder_n_update_info, 0}, {"updateRequest", cinder_n_update_request, 1}, {"updateSetMode", cinder_n_update_set_mode, 1}, {"updateQuit", cinder_n_update_quit, 0},
    };
    for (auto& f : fns) JS_SetPropertyStr(g_ctx, n, f.name, JS_NewCFunction(g_ctx, f.fn, f.name, f.len));
    JS_SetPropertyStr(g_ctx, global, "__native", n);
    JS_FreeValue(g_ctx, global);
}

// ---- modules ------------------------------------------------------------------------------------
// Names: "@utils/types" -> embedded js/@utils/types.js; "./x" relative to the importer;
// "user:<abs path>" for user plugin files. The engine never has that one: it gets the name in core/user_modules.h.
UserModules g_user_modules;
char* module_normalize(JSContext* ctx, const char* base, const char* name, void*) {
    std::string n = name, b = base ? base : "";
    if (const std::string* p = g_user_modules.path(b)) b = "user:" + *p;
    std::string out;
    if (n.rfind("@", 0) == 0 || n.rfind("cinder", 0) == 0) {
        out = "js/" + n;
        if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    } else if (n.rfind("./", 0) == 0 || n.rfind("../", 0) == 0) {
        std::string p = userplugins::with_js(b.substr(0, b.find_last_of('/') + 1) + n);
        bool user = p.rfind("user:", 0) == 0;
        out = user ? "user:" + userplugins::collapse(p.substr(5)) : userplugins::collapse(p);
    } else {
        out = n;
    }
    if (out.rfind("user:", 0) == 0) out = g_user_modules.name(out.substr(5));
    char* r = (char*)js_malloc(ctx, out.size() + 1);
    memcpy(r, out.c_str(), out.size() + 1);
    return r;
}

// The files of the user plugins that may run, as they were when they were compared with what the user
// allowed (core/user_plugins.h). A user module comes from here only, never from the disk.
std::map<std::string, std::string> g_user_files;

// An embedded file as its bytecode (core/js_bundle.h), about 7 times as fast to load as its source. False: from
// the source, as this library has none for it, or made by another engine, or the file comes from CINDER_JS_DIR.
bool read_bytecode(JSContext* ctx, const std::string& name, JSValue* out) {
#ifdef CINDER_JS_BYTECODE
    static const bool ours = js_code_key(CINDER_QJS_SOURCES) == cinder_js_bytecode_key;
    std::string text;
    if (!ours || dev_source(name, text)) return false;
    for (const JsBytecode* b = cinder_js_bytecode; b->path; b++) {
        if (name != b->path) continue;
        *out = JS_ReadObject(ctx, b->data, b->size, JS_READ_OBJ_BYTECODE);
        if (!JS_IsException(*out)) return true;
        JS_FreeValue(ctx, JS_GetException(ctx));
        vp_log("js: the bytecode of a built-in file can't be read, its source is used");
        return false;
    }
#else
    (void)ctx; (void)name; (void)out;
#endif
    return false;
}

JSModuleDef* module_of(JSContext* ctx, JSValue v) {
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}
JSModuleDef* compile_module(JSContext* ctx, const std::string& name, const std::string& src) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    return module_of(ctx, v);
}

JSModuleDef* module_loader(JSContext* ctx, const char* name, void*) {
    std::string n = name, src;
    JSValue code;
    if (const std::string* p = g_user_modules.path(n)) {
        auto it = g_user_files.find(*p);
        if (it == g_user_files.end()) {   // (name: the engine's, without the path)
            JS_ThrowReferenceError(ctx, "cannot read module %s (a user plugin can import files it names in quotes, as \"./x\")", name);
            return nullptr;
        }
        src = it->second;
    } else if (read_bytecode(ctx, n, &code)) {
        return module_of(ctx, code);
    } else if (!source_of(n, src)) {
        JS_ThrowReferenceError(ctx, "Cinder has no module '%s'", name);
        return nullptr;
    }
    return compile_module(ctx, n, src);
}

// An entry module's evaluation (v: what JS_Eval or JS_EvalFunction gave), under its name in the log.
bool entry_done(const std::string& name, JSValue v) {
    if (JS_IsException(v)) { log_exception(name.c_str(), true); return false; }
    run_jobs(false);
    forget_rejection(v);   // a module that failed to load is logged below, under its name
    report_rejections();
    bool ok = true;
    if (JS_PromiseState(g_ctx, v) == JS_PROMISE_REJECTED) {
        JSValue r = JS_PromiseResult(g_ctx, v);
        JS_Throw(g_ctx, r);
        log_exception(name.c_str(), true);
        ok = false;
    }
    JS_FreeValue(g_ctx, v);
    return ok;
}

// Evaluates a plugin's entry module; definePlugin() inside registers it with __cinder. The caller holds
// the JS lock. False too once a fault has stopped JS.
bool eval_entry(const std::string& name, const std::string& src) {
    if (g_mu.dead()) return false;
    return entry_done(name, JS_Eval(g_ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE));
}

// The same for an embedded file, a module or (cinder.js) a script: *out is what it gave. False: there is no such file.
bool eval_embedded(const std::string& name, bool module, JSValue* out) {
    std::string src;
    if (read_bytecode(g_ctx, name, out)) {
        if (module && JS_ResolveModule(g_ctx, *out) < 0) { JS_FreeValue(g_ctx, *out); *out = JS_EXCEPTION; }
        else *out = JS_EvalFunction(g_ctx, *out);
        return true;
    }
    if (!source_of(name, src)) return false;
    *out = JS_Eval(g_ctx, src.c_str(), src.size(), name.c_str(), module ? JS_EVAL_TYPE_MODULE : JS_EVAL_TYPE_GLOBAL);
    return true;
}

// ---- registry glue -------------------------------------------------------------------------------
std::deque<std::string> g_strings;   // backing store for PluginDef's const char* fields
const char* keep(const std::string& s) { g_strings.push_back(s); return g_strings.back().c_str(); }

struct JsPlugin {
    std::string name;
    bool def = false, required = false, protects = false;
    std::vector<std::string> menus, flux, gateway, watches;   // watches: of gateway, those whose handlers only look
    bool loaded = true;   // false: a user plugin whose code has not run (userplugins::Loader); under g_flux_mu
    // What it handles, from its entry in __cinder.describe().
    void handles(const json& p) {
        auto names = [&p](const char* key, std::vector<std::string>& to) {
            to.clear();
            if (p.contains(key)) for (const json& n : p[key]) to.push_back(n.get<std::string>());
        };
        names("menus", menus); names("flux", flux); names("gateway", gateway); names("watches", watches);
    }
    std::string options;  // its settings as they were registered: a reload can't change their editors
};
std::deque<JsPlugin> g_js_plugins;   // in plugin development one is added while Discord runs: under g_flux_mu, on the JS thread
std::atomic<bool> g_plugins_loaded{false};   // cinder_js_init is through: g_js_plugins, g_ctx and the rest may be read

std::atomic<bool> g_flux_any{false};
std::mutex g_flux_mu;
// Event types wanted at run time, each with how many want it: a want (FluxDispatcher.subscribe,
// the stores) counts up, an unwant (unsubscribe) down, and at 0 the type is no longer copied.
using Wants = std::vector<std::pair<std::string, int>>;
Wants g_flux_names;   // under g_flux_mu

std::atomic<bool> g_icpt_any{false};
Wants g_icpt_names;   // types intercepted at run time (addGatewayInterceptor, addHttpInterceptor); under g_flux_mu
// Gateway types the core's stores only watch (gatewayWant(type, true): their handlers never change
// the frame), counted as g_icpt_names. Under g_flux_mu. A type only here waits briefly for the JS
// lock (js_gateway_wait_ms).
Wants g_watch_names;

void want_locked(Wants& w, const std::string& t) {
    for (auto& [f, n] : w) if (f == t) { n++; return; }
    w.push_back({t, 1});
}
void unwant_locked(Wants& w, const std::string& t) {
    for (size_t i = 0; i < w.size(); i++)
        if (w[i].first == t) { if (--w[i].second <= 0) w.erase(w.begin() + i); return; }
}

// Whether a frame of this type has to go to JS: a run-time subscription, or a plugin that declares
// the type (`flux:` / `gateway:` in definePlugin) and is enabled. Disabled plugins cost nothing:
// a gateway interceptor runs on Phoenix's gateway thread and copies the whole frame into JS (megabytes
// for READY), and a flux hand-off copies it too. Under g_flux_mu.
bool wanted_locked(const std::string& type, bool gateway) {
    for (const auto& f : gateway ? g_icpt_names : g_flux_names) if (f.first == type) return true;
    if (gateway) for (const auto& f : g_watch_names) if (f.first == type) return true;
    for (const JsPlugin& p : g_js_plugins) {
        if (!p.loaded) continue;
        const std::vector<std::string>& v = gateway ? p.gateway : p.flux;
        for (const std::string& f : v)
            if (f == type) {
                if (p.required || cinder_plugin_enabled(p.name.c_str(), p.def)) return true;   // as isEnabled in cinder.js
                break;
            }
    }
    return false;
}

// Whether a wanted gateway type may be dropped or rewritten: a plugin declares it (enabled, as in
// wanted_locked) or a run-time interceptor that is not only watching. Under g_flux_mu.
bool rewrites_locked(const std::string& type) {
    for (const auto& f : g_icpt_names) if (f.first == type) return true;
    for (const JsPlugin& p : g_js_plugins)
        for (const std::string& f : p.gateway)
            if (f == type) {
                if (p.loaded && std::find(p.watches.begin(), p.watches.end(), type) == p.watches.end() && (p.required || cinder_plugin_enabled(p.name.c_str(), p.def))) return true;
                break;
            }
    return false;
}

// Whether a wanted key ("res:GET /route") has a handler that only looks (httpWatch). Under g_flux_mu.
bool watched_locked(const std::string& key) {
    for (const auto& f : g_watch_names) if (f.first == key) return true;
    for (const JsPlugin& p : g_js_plugins)
        if (p.loaded && std::find(p.watches.begin(), p.watches.end(), key) != p.watches.end()
            && (p.required || cinder_plugin_enabled(p.name.c_str(), p.def))) return true;
    return false;
}

// The answers to requests that handlers only look at (httpWatch, js/cinder.js httpWatched): Phoenix has its answer
// already, and the JS thread hands them over. Whoever asks JS something meanwhile that an answer may bring (a gateway
// rewrite, a click, a menu) hands over those that wait first: so for all of them it is as if the answer had been
// looked at before Phoenix got it.
struct HttpWatch {
    std::string key, path, status, asked;
    std::shared_ptr<const std::string> body;
};
std::mutex g_http_watch_mu;
std::deque<HttpWatch> g_http_watches;
PaintGate g_paint_gate;
// The JS lock for what Phoenix asks about a message while it draws it. True: taken, the caller lets it go.
bool paint_lock() { return g_paint_gate.open(native_page_request_redraw) && g_mu.try_lock(); }
// With the JS lock held.
void run_http_watches() {
    for (;;) {
        HttpWatch w;
        {
            std::lock_guard<std::mutex> lk(g_http_watch_mu);
            if (g_http_watches.empty()) return;
            w = std::move(g_http_watches.front());
            g_http_watches.pop_front();
        }
        {
            JsScope js(150);
            call_cinder("httpWatched", {w.key, w.path, w.status, *w.body, w.asked});
        }
        g_paint_gate.seen(native_page_request_redraw);
    }
}

// gatewayWant(type, watch): copy frames of this type to JS from now on. watch: the handler only
// reads them (js/@api/Gateway.js watchGatewayDispatch).
JSValue n_gateway_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::string t = arg_str(ctx, argv[0]);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    want_locked(argc > 1 && JS_ToBool(ctx, argv[1]) ? g_watch_names : g_icpt_names, t);
    g_icpt_any = true;
    return JS_UNDEFINED;
}
JSValue n_gateway_unwant(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::string t = arg_str(ctx, argv[0]);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    unwant_locked(argc > 1 && JS_ToBool(ctx, argv[1]) ? g_watch_names : g_icpt_names, t);
    return JS_UNDEFINED;
}

JSValue n_flux_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::string t = arg_str(ctx, argv[0]);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    want_locked(g_flux_names, t);
    g_flux_any = true;
    return JS_UNDEFINED;
}
JSValue n_flux_unwant(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::string t = arg_str(ctx, argv[0]);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    unwant_locked(g_flux_names, t);
    return JS_UNDEFINED;
}

// ---- user plugins (core/user_plugins.h) ------------------------------------------------------------
std::filesystem::path user_record_path() { return g_user_dir.parent_path() / "user-plugins.json"; }

void add_live(json p, bool user);   // below, with register_plugins
void declares(const json& p);

userplugins::Host user_plugin_host() {
    userplugins::Host h;
    h.run = [](const userplugins::Plugin& p, json& about) {
        JsScope one(3000);
        for (const auto& [path, src] : p.files) g_user_files[path] = src;
        g_dev_log.write("load", g_user_modules.name(p.entry) + " is " + p.key);
        call_cinder("beginUser", {});
        bool ok = eval_entry(g_user_modules.name(p.entry), p.files.at(p.entry));
        about = json::parse(json_from_js(call_cinder("endUser", {})), nullptr, false);
        return ok;
    };
    h.loaded = [](const std::string& name) {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        for (JsPlugin& p : g_js_plugins) if (p.name == name) p.loaded = true;
    };
    // (the saved switch, also in safe mode: the record remembers which were on)
    h.on = [](const std::string& name) { return cinder_safe_mode() ? cinder_setting_bool(name.c_str(), "enabled", false) : cinder_plugin_enabled(name.c_str(), false); };
    h.has_switch = [](const std::string& name) { return !cinder_setting(name.c_str(), "enabled").is_null(); };
    h.set_switch = [](const std::string& name, bool on) { return cinder_setting_set_bool(name.c_str(), "enabled", on); };
    h.flush = [] { return cinder_settings_flush(); };
    h.drop = [](const std::string& name) { cinder_plugin_settings_drop(name.c_str()); };
    h.blocked = [](const std::string& name) { return cinder_plugin_blocked(name.c_str()); };
    h.may_be_off = [](const std::string& name) { return cinder_plugin_blocked(name.c_str()) || !cinder_broken().features.empty(); };
    h.why = [](const std::string& name) {
        const auto& off = cinder_broken().plugins;
        auto it = off.find(name);
        return it == off.end() ? std::string() : it->second;
    };
    h.write_record = [](const std::string& s) {
        return !g_dev_dir.empty() || plat::write_file_atomic(user_record_path(), s);   // (nothing is asked there, so nothing is remembered)
    };
    h.changed = [] { call_cinder("userPluginsChanged", {}); };
    h.label = [](const userplugins::Plugin& p) { return g_user_modules.name(p.entry); };
    // Loaded while Discord runs: what it handles is what the code that runs now says.
    h.defined = [](const json& about) {
        if (!g_plugins_loaded) return;   // (register_plugins does it at the start)
        if (g_plugin_dev) add_live(about, true);
        declares(about);
    };
    h.dropped = [](const std::string& name) { call_cinder("dropPlugin", {name}); };
    return h;
}
userplugins::Loader g_user_plugins{user_plugin_host()};   // on the JS thread or, before it starts, at startup

// " (error 1113)", or "". Never what(): that of a file system error has the whole path in it.
std::string error_number(const std::exception& e) {
    auto* s = dynamic_cast<const std::system_error*>(&e);
    return s ? " (error " + std::to_string(s->code().value()) + ")" : std::string();
}

// The plugins in the folder, as keys (userplugins::Plugin). False: the folder is there, but could not be
// read to its end. failed counts what is left out, and says it.
bool list_user_plugins(const std::filesystem::path& dir, std::vector<std::string>& keys, int* failed) {
    std::error_code ec;
    if (!std::filesystem::exists(dir, ec) && !ec) return true;
    ec.clear();
    std::filesystem::directory_iterator it(dir, ec), end;
    // A file whose name is not valid Unicode is one plugin less, not the end of Discord.
    for (; !ec && it != end; it.increment(ec)) try {
        std::error_code ec2;
        const std::filesystem::path& p = it->path();
        const bool folder = it->is_directory(ec2);
        if (folder ? !std::filesystem::exists(p / "index.js", ec2) : p.extension() != ".js") continue;
        const std::string name = ustr(p.filename());
        if (userplugins::good_name(name)) keys.push_back(name + (folder ? "/index.js" : ""));
        else if (failed) { ++*failed; vp_log("js: a user plugin was left out, its file's name has a control character"); }
    } catch (const std::exception& e) { if (failed) { ++*failed; vp_log("js: a user plugin was left out%s", error_number(e).c_str()); } }
    return !ec;
}

bool read_plugin_file(const std::string& p, std::string& out) {
    try { return read_file(upath(p), out); } catch (const std::exception&) { return false; }   // a plugin can write anything as a file's name
}

void load_user_plugins(const std::filesystem::path& dir, int& loaded, int& failed) {
    userplugins::Disk d;
    std::error_code ec;
    d.folder = ustr(dir);
    std::vector<std::string> files;
    d.listed = list_user_plugins(dir, files, &failed);
    for (std::string& f : files) f = d.folder + "/" + f;
    g_user_modules.plugins(std::move(files));   // sorts and numbers them: the log says "user plugin 3" and never a name
    for (const std::string& f : g_user_modules.plugins()) d.keys.push_back(f.substr(d.folder.size() + 1));
    d.record_exists = std::filesystem::exists(user_record_path(), ec) || ec;
    if (d.record_exists) read_file(user_record_path(), d.record);
    d.ask = g_dev_dir.empty();   // whoever works on Cinder's own JavaScript changes files all the time
    d.dev = g_plugin_dev;
    d.read = read_plugin_file;
    g_user_plugins.safe = cinder_safe_mode();
    g_user_plugins.load(d, loaded, failed);
}

// userPluginQuestions(): userplugins::Loader's questions. In plugin development one more row comes first, with the problem
// "dev" (CINDER_PLUGIN_DEV is on, said at each start), and each has dev: a yes also counts for what the file is changed to
// while that is on.
JSValue n_user_plugin_questions(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    json out = g_user_plugins.questions();
    const bool dev = g_plugin_dev && g_dev_dir.empty();
    for (json& q : out) q["dev"] = dev;
    if (dev) out.insert(out.begin(), json{{"key", ""}, {"sha256", ""}, {"file", ""}, {"name", ""}, {"changed", false}, {"count", 0}, {"problem", "dev"}});
    std::string s = out.dump(-1, ' ', false, json::error_handler_t::replace);
    return JS_NewStringLen(ctx, s.data(), s.size());
}

// Plugin development: the user has just said yes, or a file that may run changed before it ever ran.
void run_allowed(userplugins::Loader::Item& u) {
    if (!g_user_plugins.run(u)) return vp_log("js: user plugin %d did not load, Cinder tries again when it changes", u.files.number);
    g_user_plugins.save();
    for (const std::string& name : std::set<std::string>(u.defined)) {   // (its switch may be on already, so no change of a setting starts it)
        JsScope one(3000);
        call_cinder("syncOne", {name});
    }
}

// userPluginAnswer(key, sha256, yes): userplugins::Loader's answer. In plugin development a yes counts at once ("now"),
// and "changed" says that the files are others by now: that is asked again.
JSValue n_user_plugin_answer(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    const std::string key = arg_str(ctx, argv[0]), hash = arg_str(ctx, argv[1]);
    const bool yes = JS_ToBool(ctx, argv[2]) > 0;
    auto& items = g_user_plugins.items;
    auto u = std::find_if(items.begin(), items.end(), [&](const auto& i) { return i.files.key == key; });
    if (g_plugin_dev && u != items.end() && !hash.empty() && u->question.open && u->files.hash != hash) return JS_NewString(ctx, "changed");
    const bool saved = g_user_plugins.answer(key, hash, yes);
    if (saved && yes && !g_plugin_dev && u != items.end())   // the card of a file nobody knows says that it isn't allowed
        if (auto it = g_user_plugins.by_name.find(key); it != g_user_plugins.by_name.end() && it->second == (size_t)(u - items.begin()))
            cinder_plugin_describe(key, userplugins::kAllowed.c_str());
    if (!g_plugin_dev || !saved || !yes) return JS_NewBool(ctx, saved);
    u->allowed_now = false;
    u->what = userplugins::Load::Run;
    // (not when the files change before its turn: user_plugin_changed has run the new ones then)
    post([i = (size_t)(u - items.begin()), hash] { if (g_user_plugins.items[i].files.hash == hash) run_allowed(g_user_plugins.items[i]); });
    return JS_NewString(ctx, "now");
}

// What describe() says about Cinder's own plugins, asked before any file of the user's runs: such a file can change the
// function, or keep it from ending (userplugins::Loader::page).
json g_own_plugins;
void describe_own_plugins() {
    JsScope one(10000);
    g_own_plugins = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
    if (g_own_plugins.is_array()) for (const json& p : g_own_plugins) g_user_plugins.own.insert(json_str(p, "name", ""));
    else vp_log("js: the list of Cinder's own plugins failed, so only the files that ran tell which plugins are the user's");
}

void register_plugin(const json& p, std::deque<JsPlugin>& to);
void register_plugins() {
    // A plugin keybind pressed in Phoenix (already swallowed there): the plugins' onKeyDown in JS.
    cinder_set_key_listener([](int vk, int mods, bool repeat) {
        post([vk, mods, repeat] {
            // Reply / Edit started in onKeyDown come back as {"cmds": [...]}: native runs them.
            std::string res = call_cinder("keyDown", {std::to_string(vk), std::to_string(mods), repeat ? "1" : "0"});
            if (!res.empty()) click_actions_run_later(res);
        });
    });
    // A plugin option changed on the settings page: its onChange and hidden() run in JS.
    native_page_set_setting_listener([](const std::string& plugin, const std::string& key) {
        post([plugin, key] { call_cinder("settingChanged", {plugin, key}); });
    });
    // Asked again only when a file of the user's ran: nothing else adds a plugin after the first time.
    json now;
    const auto& items = g_user_plugins.items;
    if (!g_own_plugins.is_array() || std::any_of(items.begin(), items.end(), [](const auto& u) { return u.ran; })) {
        JsScope one(3000);
        now = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
        if (!now.is_array()) vp_log("js: the list of the user plugins failed, their cards show what is remembered");
    }
    const json list = g_user_plugins.page(g_own_plugins, now);
    g_own_plugins = nullptr;
    // Filled apart and put in place under g_flux_mu: the gateway and REST hooks are in by now, and
    // Phoenix's threads walk the list (wanted_locked, rewrites_locked) while this runs.
    std::deque<JsPlugin> plugins;
    for (const json& p : list) register_plugin(p, plugins);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    g_js_plugins.swap(plugins);   // (the old, empty one is freed once the lock is let go)
}

// One plugin whose description has a type not expected here is left out, the others go on: this
// runs on Cinder's start thread, where an exception nobody catches ends Discord at every start.
void register_plugin(const json& p, std::deque<JsPlugin>& to) {
    try {
        PluginDef d{};
        d.name = keep(p.value("name", "?"));
        d.description = keep(plugin_notes::short_text(p.value("description", ""), 300, 4));   // (Cinder's longest has 265)
        for (const json& a : p["authors"]) d.authors.push_back(keep(a.get<std::string>()));
        plugin_notes::Notes notes = plugin_notes::read(p, p.value("user", true));
        if (notes.unchecked) d.unchecked = plugin_notes::kUnchecked;
        for (const std::string& t : notes.privacy) d.privacy.push_back(keep(t));
        for (const std::string& t : notes.security) d.security.push_back(keep(t));
        d.enabledByDefault = p.value("enabledByDefault", false);
        d.file_name = p.value("fileName", false);
        if (p.contains("off") && p["off"].is_string()) {   // also a plugin that only works through a feature that is off
            d.off = keep(p["off"].get<std::string>());
            cinder_plugin_block(d.name);
        }
        if (cinder_safe_mode() && !p.value("required", false)) d.off = kCinderSafeOff;
        for (const json& o : p["options"]) {
            int t = o.value("type", -1);
            OptionType ot;
            switch (t) {
                case 0: ot = OptionType::String; break;
                case 1: case 5: ot = OptionType::Number; break;
                case 3: ot = OptionType::Boolean; break;
                case 4: ot = OptionType::Select; break;
                case 6: d.components.push_back(keep(o.value("key", ""))); continue;   // drawn by the plugin
                default: continue;   // BIGINT / CUSTOM: no native editor
            }
            PluginOption opt{keep(o.value("key", "")), ot, keep(o.value("description", "")), o.contains("default") ? o["default"] : json()};
            if (o.contains("options") && o["options"].is_array())
                for (const json& c : o["options"]) opt.choices.push_back({keep(c.value("label", "")), c.contains("value") ? c["value"] : json()});
            if (ot == OptionType::String && o.contains("multiline") && o["multiline"].is_boolean()) opt.multiline = o["multiline"].get<bool>();
            if (o.contains("markers") && o["markers"].is_array())
                for (const json& m : o["markers"]) if (m.is_number()) opt.markers.push_back(m.get<double>());
            opt.unavailable = o.value("unavailable", false);
            if (o.contains("ifUnreadable")) opt.unreadable = o["ifUnreadable"];
            d.options.push_back(std::move(opt));
        }
        JsPlugin jp{p.value("name", "?"), d.enabledByDefault, p.value("required", false), p.value("protects", false)};
        jp.handles(p);
        jp.loaded = p.value("loaded", true);
        jp.options = p["options"].dump(-1, ' ', false, json::error_handler_t::replace);
        cinder_settings_know(d);
        if (!p.value("hidden", false)) cinder_register_plugin(d);
        to.push_back(std::move(jp));
    } catch (const json::exception& e) {
        // (never what(): it quotes the text that was read)
        vp_log("js: plugin %s left out, its description is not as expected (JSON error %d)", userplugins::log_name(json_str(p, "name", "?").c_str()), e.id);
    }
}

// Starts/stops the JS plugins to match their settings, one call per plugin with a time budget of
// its own: QuickJS's interrupt (a start() that runs past its budget) cannot be caught in JS, so one
// runaway plugin must not abort the loop for the plugins after it. start() errors are caught in JS.
// Called without the JS lock held: a thread waiting for it goes first, between two plugins.
void sync_plugins() {
    for (size_t i = 0; i < g_js_plugins.size(); i++) {   // (plugin development: loading one can add another)
        const JsPlugin& p = g_js_plugins[i];
        g_mu.yield();
        JsScope js(3000);
        g_user_plugins.sync(p.name);
        bool threw = false;
        call_cinder("syncOne", {p.name}, &threw);
        if (threw) vp_log("js: plugin %s did not start/stop cleanly (see the error above)", userplugins::log_name(p.name.c_str()));
        g_startup.started(p.name);   // (a READY waiting for the startup: had its turn)
    }
}

// Plugin development: a plugin that turns up while Discord runs gets its place among the others, and its
// row on the Plugins page. (The page reads the list while this adds to it, so the list never moves:
// cinder_plugins_reserve. Where there is no room left, it waits for the next start.)
// user: one of the user's (a card of userplugins::Loader's has only some of the fields).
constexpr size_t kLivePlugins = 64;
void add_live(json p, bool user) {
    const std::string name = json_str(p, "name", "?");
    for (const JsPlugin& jp : g_js_plugins) if (jp.name == name) return;
    p["user"] = user;
    if (user) {   // as userplugins::Loader::page
        if (!userplugins::valid_about(p)) return;
        for (const char* k : {"authors", "options", "menus", "flux", "gateway"}) if (!p.contains(k)) p[k] = json::array();
        for (const char* k : {"enabledByDefault", "required", "hidden"}) p[k] = false;
    }
    static size_t added = 0;
    if (added++ >= kLivePlugins) { vp_log("js: too many new plugins, restart Discord to add more"); return; }
    std::deque<JsPlugin> one;
    register_plugin(p, one);
    std::lock_guard<std::mutex> lk(g_flux_mu);
    for (JsPlugin& jp : one) g_js_plugins.push_back(std::move(jp));
}

bool g_hooks_told = false;   // plugins_lack ran

// A plugin's flux / gateway / menu declarations as they are in the code that runs now: native asks for those types.
void declares(const json& p) try {
    const std::string name = json_str(p, "name", "?");
    for (std::lock_guard<std::mutex> lk(g_flux_mu); JsPlugin& jp : g_js_plugins) {
        if (jp.name != name) continue;
        jp.loaded = true;
        jp.protects = p.value("protects", false);
        jp.handles(p);
        if (!jp.flux.empty()) g_flux_any = true;
        if (!jp.gateway.empty()) g_icpt_any = true;
    }
    if (!g_hooks_told || cinder_safe_mode()) return;
    // What it lacks here, as plugins_lack says it of the others at the start.
    const json lacks = json::parse(json_from_js(call_cinder("lacks", {name})), nullptr, false);
    const std::string why = json_str(lacks, "off", ""), note = json_str(lacks, "note", "");
    cinder_plugin_lacks(name, why.empty() ? nullptr : keep(why), note.empty() ? nullptr : keep(note));
    cinder_plugin_block(name, !why.empty());
} catch (const json::exception& e) {
    vp_log("js: a plugin's description is not as expected (JSON error %d)", e.id);
}

// A user plugin that isn't there any more: stopped, and native asks for nothing of it.
void drop_live(const std::string& name) {
    call_cinder("dropPlugin", {name});
    cinder_plugin_block(name, false);   // (what it lacked: it may not when it is back)
    std::lock_guard<std::mutex> lk(g_flux_mu);
    for (JsPlugin& jp : g_js_plugins) if (jp.name == name) { jp.loaded = jp.protects = false; jp.handles({}); }
}

// Evaluates a plugin's module again, or a new one; its definePlugin() replaces the running plugin
// (stopped first, cinder.js), which then starts again if it is enabled. A module that fails to load
// leaves the old plugin running. label: what the log calls it. mine: null for one of Cinder's own, else the
// plugins of this user plugin: it can only replace those, and what it no longer defines is stopped.
// Settings that changed work, but their editors are only made at a start.
bool reload_module(const std::string& label, const std::string& module, const std::string& src, std::vector<std::string>* mine) {
    if (mine) call_cinder("beginReload", {json(*mine).dump()});
    else call_cinder("beginReload", {});
    bool ok;
    {
        JsScope one(3000);
        ok = eval_entry(module, src);
    }
    json names = json::parse(call_cinder("endReload", {ok ? "1" : ""}), nullptr, false);
    if (!ok || !names.is_array() || names.empty()) {
        vp_log("js: reload %s failed, the plugin that was running keeps running", label.c_str());
        g_dev_log.write("failed", label);
        return false;
    }
    std::vector<std::string> now;
    for (const json& n : names) if (n.is_string()) now.push_back(n.get<std::string>());
    bool was_on = false;   // a plugin that got another name stays on
    if (mine) {
        for (const std::string& name : *mine) {
            if (std::find(now.begin(), now.end(), name) != now.end()) continue;
            was_on = was_on || cinder_plugin_enabled(name.c_str(), false);
            drop_live(name);
        }
        *mine = now;
    }
    json described = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
    for (const std::string& name : now) {
        json about;
        if (described.is_array()) for (json& p : described) if (json_str(p, "name", "") == name) about = std::move(p);
        if (!about.is_object()) continue;
        if (was_on && cinder_setting(name.c_str(), "enabled").is_null()) cinder_setting_set_bool(name.c_str(), "enabled", true);
        add_live(about, mine != nullptr);
        declares(about);
        bool editors = false;
        for (const JsPlugin& jp : g_js_plugins)
            editors = editors || (jp.name == name && jp.options != about["options"].dump(-1, ' ', false, json::error_handler_t::replace));
        JsScope one(3000);
        call_cinder("syncOne", {name});
        vp_log("js: reloaded %s%s", userplugins::log_name(name.c_str()), editors ? " (its settings changed: restart Discord to see them on its page)" : "");
        g_dev_log.write("reloaded", name + (editors ? " (its settings changed: restart Discord to see them on its page)" : ""));
    }
    return true;
}

// CINDER_JS_DIR only: plugins built by `node tools/build_plugins.mjs --only <folder>...`, which
// lists their folders in out/gen/.reload once they are written. What only a restart changes: the
// editors of a plugin's settings, and core modules (js/...), which other modules hold on to.
void dev_reload() {
    int64_t m = 0;
    if (!plat::file_mtime(g_dev_dir / "out" / "gen" / ".reload", m) || m == g_dev_reload_mtime) return;
    g_dev_reload_mtime = m;
    std::string list;
    if (!read_file(g_dev_dir / "out" / "gen" / ".reload", list)) return;
    static int gen = 0;
    size_t i = 0;
    while (i < list.size()) {
        size_t j = list.find('\n', i);
        if (j == std::string::npos) j = list.size();
        std::string folder = list.substr(i, j - i);
        i = j + 1;
        while (!folder.empty() && (folder.back() == '\r' || folder.back() == ' ')) folder.pop_back();
        if (folder.empty() || folder.find_first_of("/\\") != std::string::npos || folder == "..") continue;
        std::string path = "plugins/" + folder + "/index.js", src;
        if (!source_of(path, src)) { vp_log("js: reload %s: its index.js was not found", folder.c_str()); continue; }
        reload_module(folder, path + "?reload=" + std::to_string(++gen), src, nullptr);
    }
}

// Plugins in the folder of CINDER_JS_DIR that this build of Cinder doesn't have in it: made with
// tools/new-plugin.mjs since. build_plugins.mjs removes the folders of plugins that are gone.
std::vector<std::string> new_dev_plugins() {
    std::vector<std::string> out;
    std::error_code ec, ec2;
    for (std::filesystem::directory_iterator it(g_dev_dir / "out" / "gen" / "plugins", ec), end; !ec && it != end; it.increment(ec)) try {
        const std::string folder = ustr(it->path().filename()), path = "plugins/" + folder + "/index.js";
        if (!embedded(path) && std::filesystem::exists(it->path() / "index.js", ec2) && std::filesystem::exists(g_dev_dir / "plugins" / it->path().filename(), ec2)) out.push_back(path);
    } catch (const std::exception&) { }
    std::sort(out.begin(), out.end());
    return out;
}

// ---- plugin development: the user plugins folder while Discord runs (g_plugin_dev) ------------------
struct DevSeen { std::string last, done; };   // stamps of a plugin's files: at the last look, and when they were read
std::map<std::string, DevSeen> g_dev_seen;    // by the plugin's key; JS thread only

// A user plugin's files are others now. The user's yes to this plugin counts for them while plugin development is on
// (the question said so); one that has no yes is asked about, as at a start.
void user_plugin_changed(userplugins::Loader::Item& u, userplugins::Plugin&& now) {
    userplugins::Loader& all = g_user_plugins;
    std::vector<std::string> paths;
    for (const auto* files : {&u.files.files, &now.files}) for (const auto& [path, src] : *files) paths.push_back(path);
    g_user_modules.renew(paths);   // the engine keeps a module it has: what this one imports needs new names
    now.number = u.files.number;
    u.files = std::move(now);
    if (u.defined.empty() && !all.held_by(u).empty()) {   // (one that runs may only be off for what it lacked until now)
        u.what = userplugins::Load::Held;
        return vp_log("js: user plugin %d changed, it is off in this version of Discord", u.files.number);
    }
    const json e = userplugins::entry_of(all.record, u.files.key);
    if (u.files.hash.empty() || (g_dev_dir.empty() && !userplugins::flag_of(e, "allowed"))) {
        u.what = userplugins::Load::Ask;
        return all.ask(u);
    }
    u.question.open = false;
    if (!u.defined.empty()) {
        for (const auto& [path, src] : u.files.files) g_user_files[path] = src;
        const std::string label = g_user_modules.name(u.files.entry);
        std::vector<std::string> names(u.defined.begin(), u.defined.end());
        if (!reload_module(label, label, u.files.files[u.files.entry], &names)) return;
        for (const std::string& n : u.defined) all.by_name.erase(n);
        u.defined = {names.begin(), names.end()};
        for (const std::string& n : names) all.by_name[n] = &u - all.items.data();
        return;
    }
    std::vector<std::string> names = userplugins::names_of(e);
    const bool off = !names.empty() && !userplugins::flag_of(e, "fresh") && std::none_of(names.begin(), names.end(), all.host.on);
    u.what = off ? userplugins::Load::Off : userplugins::Load::Run;
    if (off) {   // switched on, the new files run
        u.ran = false;
        return vp_log("js: user plugin %d changed, it is off", u.files.number);
    }
    run_allowed(u);
}

// Its file is gone from the folder. When it comes back, the user's answer about it still counts.
void user_plugin_gone(userplugins::Loader::Item& u) {
    vp_log("js: user plugin %d is gone from the folder", u.files.number);
    for (const std::string& name : u.defined) drop_live(name);
    u.defined.clear();
    u.files.files.clear();
    u.files.hash.clear();
    u.ran = true;   // (there is nothing to run)
    if (std::exchange(u.question.open, false)) call_cinder("userPluginsChanged", {});
}

void dev_user_plugins() {
    std::vector<userplugins::Loader::Item>& items = g_user_plugins.items;
    std::vector<std::string> keys;
    if (list_user_plugins(g_user_dir, keys, nullptr))
        for (userplugins::Loader::Item& u : items) {
            if (u.files.files.empty() || std::find(keys.begin(), keys.end(), u.files.key) != keys.end()) continue;
            // (an editor may take a file away for a moment to write it: the next look decides)
            if (std::exchange(g_dev_seen[u.files.key], {"gone", ""}).last != "gone") continue;
            js_enter(g_mu, [] { return JsScope(10000); }, [&] { user_plugin_gone(u); });
            g_dev_seen.erase(u.files.key);
        }
    std::sort(keys.begin(), keys.end());
    const std::string folder = ustr(g_user_dir);
    for (const std::string& key : keys) {
        auto at = std::find_if(items.begin(), items.end(), [&](const auto& p) { return p.files.key == key; });
        std::vector<std::string> files{folder + "/" + key};
        if (at != items.end()) for (const auto& [path, src] : at->files.files) files.push_back(path);
        std::string stamp;
        std::error_code ec;
        for (const std::string& f : files) {
            int64_t m = 0;
            plat::file_mtime(upath(f), m);
            stamp += std::to_string(m) + ":" + std::to_string((uint64_t)std::filesystem::file_size(upath(f), ec)) + " ";
        }
        DevSeen& seen = g_dev_seen[key];
        if (stamp == seen.done) continue;
        if (stamp != std::exchange(seen.last, stamp)) continue;   // perhaps still being written: the next look decides
        seen.done = stamp;
        userplugins::Plugin now = userplugins::collect(folder, key, read_plugin_file);
        if (!now.files.count(now.entry) || (at != items.end() && now.hash == at->files.hash)) continue;
        js_enter(g_mu, [] { return JsScope(10000); }, [&] {
            if (at == items.end()) {
                g_user_modules.add_plugin(now.entry);
                userplugins::Plugin empty{key, now.entry, {}, ""};
                empty.number = (int)g_user_modules.plugins().size();
                items.push_back({std::move(empty), userplugins::Load::Ask, {}});
                at = items.end() - 1;
            }
            user_plugin_changed(*at, std::move(now));
        });
        seen.done.clear();   // what it imports may be other files now: the next look takes their stamps
        seen.last.clear();
    }
}

// After a fault (cinder_js_after_fault) no JavaScript can tell the user anything: this does, in
// Discord's notice bar, where it stays until it is dismissed. Said again for each message kept back.
void say_js_stopped() {
    std::string text = "Cinder's plugins stopped after an error. Restart Discord to turn them on again.";
    text += g_messages_guarded ? " Until then your messages aren't sent, because a plugin that checks them can't run."
                               : " Until then Cinder's commands don't work.";
    if (notice_available()) return notice_show(UINT64_MAX, text, "", 3, NoticeStay::each_account);
    static std::atomic<bool> said{false};
    if (!said.exchange(true) && !notice_was_notified()) cinder_notify("Cinder", text, [] {});
}

// ---- the JS thread ---------------------------------------------------------------------------------
// Each job, the plugin sync and the tick enter JS on their own (js_run_queued): between them a thread
// of Phoenix's that waits for the JS lock (a gateway rewrite) goes first, so a burst of jobs does not
// hold it for its whole length. A pass runs the jobs queued when it began; those queued meanwhile
// run in the next one, after the plugin sync and the timers.
void js_thread() {
    unsigned seen_gen = cinder_settings_generation();
    uint32_t wait = 1000;
    for (;;) {
        {
            std::unique_lock<std::mutex> lk(jsq().mu);
            // (jobs left by the last pass, queued while it ran, have set wake)
            jsq().cv.wait_for(lk, std::chrono::milliseconds(wait), [] { return jsq().wake || !jsq().jobs.empty(); });
            jsq().wake = false;
        }
        js_run_queued(g_mu, jsq(), [](const auto& job) { JsScope js(5000, JsWork::job); job(); });
        if (g_mu.dead()) {
            vp_log("js: stopped after a fault, plugins are off until Discord is restarted");
            say_js_stopped();
            // Refuse later jobs, and drop what is left. Last, and on this thread: the one that faulted
            // may have held the queue's own lock, and then this waits for good.
            js_queue_close(jsq());
            return;
        }
        unsigned gen = cinder_settings_generation();
        if (gen != seen_gen) { seen_gen = gen; sync_plugins(); }
        if (!g_dev_dir.empty()) js_enter(g_mu, [] { return JsScope(10000); }, dev_reload);
        if (g_plugin_dev && !cinder_safe_mode()) try { dev_user_plugins(); }
        catch (const std::exception& e) { vp_log("js: the user plugins could not be looked at%s", error_number(e).c_str()); }
        g_mu.yield();
        std::string next;
        {
            JsScope js(5000, JsWork::job);
            next = call_cinder("tick", {});
        }
        double ms = next.empty() ? -1 : atof(next.c_str());
        wait = ms < 0 ? 1000 : (uint32_t)(ms < 1000 ? ms : 1000);
        if (g_plugin_dev && wait > 250) wait = 250;   // a saved file is picked up at once
    }
}

} // namespace

#ifdef __APPLE__
// core/loading_quotes.cpp is not in the macOS build (macOS has no loading_tip_text yet).
bool loading_quotes_set(const std::string&) { return false; }   // no loading_tip_text on macOS yet
bool loading_quotes_active() { return false; }
// core/asset_overrides.cpp is not in the macOS build either (no asset_embedded_get there yet).
AssetOverride::AssetOverride(const char*, const char*, const char*) {}
bool asset_overrides_set(const std::string&) { return false; }
bool asset_overrides_active() { return false; }
#endif

// ---- public ------------------------------------------------------------------------------------------

// From ui/message_top.cpp (Windows): elements above messages now draw, or stopped (a fault).
void cinder_message_top_set(bool on) {
    if (g_message_top.exchange(on) != on) post([] { call_cinder("uiSchedule", {}); });
}

// From ui/channel_list.cpp: which channel list rows take plugin names now (see channelListRows).
// Read when a plugin asks; nothing to wake.
void cinder_channel_list_rows_set(int rows) { g_channel_list_rows = rows; }

// cinder.js failed: JS stays off for this session. Every entry point sees g_ctx null; the context is
// freed with what cinder.js made before it failed, and the job queue is closed (a listener installed
// meanwhile, or a native caller such as cinder_message_top_set, posts no more). The runtime itself is
// kept: QuickJS asserts (aborts) in JS_FreeRuntime if any value is still referenced, and what is left
// of it after the GC is small. Runs before the hooks and the JS thread start.
static void js_off() {
    {
        std::lock_guard<JsLock> lk(g_mu);
        JSContext* ctx = g_ctx;
        for (auto& [promise, reason] : g_rejected) { JS_FreeValue(ctx, promise); JS_FreeValue(ctx, reason); }
        g_rejected.clear();   // (normally empty: the scope that ran cinder.js reported them)
        g_ctx = nullptr;
        JS_FreeContext(ctx);
        JS_RunGC(g_rt);
        JSMemoryUsage u{};
        JS_ComputeMemoryUsage(g_rt, &u);
        vp_log("js: cinder.js failed, JS plugins off; context freed (%lld bytes left in the runtime)", (long long)u.memory_used_size);
    }
    js_queue_close(jsq());
}

// From here a READY waits for the JS runtime and then for the plugins (cinder_js_init, cinder_js_start):
// the gateway hooks go in before JS is set up (core/vpcore.cpp gateway_hooks). Ended at once when JS
// fails to start.
void cinder_js_expect() { g_startup.begin(); }
bool cinder_js_starting() { return g_startup.running(); }
bool cinder_js_wait_started(uint32_t ms) {
    return g_startup.wait_until(std::chrono::steady_clock::now() + std::chrono::milliseconds(ms));
}

static bool js_init(const std::filesystem::path& user_dir);
bool cinder_js_init(const std::filesystem::path& user_dir) {
    const uint64_t t0 = plat::now_ms();
    bool ok = js_init(user_dir);
    if (!ok) g_startup.end();   // nothing to wait for: a READY waiting goes on at once
    vp_log("js: runtime %s in %llu ms", ok ? "set up and plugins loaded" : "failed to start",
           (unsigned long long)(plat::now_ms() - t0));
    return ok;
}

static bool js_init(const std::filesystem::path& user_dir) {
    g_user_dir = user_dir;
    g_rt = JS_NewRuntime();
    if (!g_rt) return false;
    JS_SetMaxStackSize(g_rt, 256 * 1024);
    JS_SetMemoryLimit(g_rt, 256u * 1024 * 1024);
    JS_SetInterruptHandler(g_rt, (JSInterruptHandler*)interrupt_handler, nullptr);
    JS_SetHostPromiseRejectionTracker(g_rt, on_rejection, nullptr);
    JS_SetModuleLoaderFunc(g_rt, module_normalize, module_loader, nullptr);
    g_ctx = JS_NewContext(g_rt);
    if (!g_ctx) {
        JS_FreeRuntime(g_rt);   // nothing in it yet
        g_rt = nullptr;
        js_queue_close(jsq());
        return false;
    }

    if (const char* dev = getenv("CINDER_JS_DIR"); dev && *dev) {
        g_dev_dir = upath(dev);
        plat::file_mtime(g_dev_dir / "out" / "gen" / ".reload", g_dev_reload_mtime);
        vp_log("js: development mode, JS from the folder in CINDER_JS_DIR first");
    }
    const char* plugin_dev = getenv("CINDER_PLUGIN_DEV");
    g_plugin_dev = !g_dev_dir.empty() || (plugin_dev && *plugin_dev && strcmp(plugin_dev, "0") != 0);
    if (g_plugin_dev) {
        g_dev_log.open(user_dir.parent_path() / "plugin-dev.log", g_dev_dir);
        vp_log("js: plugin development is on: user plugins load again when they change%s", g_dev_log.on() ? "; errors in full in plugin-dev.log, which is not for sharing" : "");
    } else {
        std::error_code gone;   // the last one's messages and names don't stay on the disk
        std::filesystem::remove(user_dir.parent_path() / "plugin-dev.log", gone);
    }
    // Without cinder.js there is no __cinder to call: g_ctx is cleared again (after the scope, whose
    // promise jobs may still log through it), so every entry point sees JS plugins as off.
    bool core_ok = false;
    {
        JsScope js(10000);
        install_native();
        JSValue r;
        if (!eval_embedded("js/cinder.js", false, &r)) vp_log("js: cinder.js missing from the bundle");
        else {
            if (JS_IsException(r)) log_exception("js/cinder.js");
            else { core_ok = true; g_error_log.core_ran(g_ctx); }
            JS_FreeValue(g_ctx, r);
        }
    }
    if (!core_ok) { js_off(); return false; }
    JsScope js(10000);

    // Core modules that must run even if no plugin imports them (the stores listen to the gateway).
    const char* boot = "import \"cinder/collate\"; import \"cinder/url\"; import \"cinder/stores\"; import \"cinder/ui\"; import \"@api/MessageEvents\"; import \"@api/MessageAccessories\"; import \"@api/ChatButtons\"; import \"cinder/welcome\"; import \"cinder/userplugins\"; import \"cinder/fallbackNames\"; import \"cinder/offNotice\"; import \"cinder/vencordImport\";";
    if (!eval_entry("js/boot.js", boot)) vp_log("js: stores failed to load");

    int loaded = 0, failed = 0;
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++) {
        std::string p = e->path;
        // plugins/<name>/index.js is a plugin's entry; other files are its modules
        if (p.rfind("plugins/", 0) != 0 || p.size() < 9 || p.compare(p.size() - 9, 9, "/index.js") != 0) continue;
        if (p.find('/', 8) != p.size() - 9) continue;
        JsScope one(3000);   // a budget per plugin: a looping module must not use up the others'
        JSValue v;
        (!g_mu.dead() && eval_embedded(p, true, &v) && entry_done(p, v) ? loaded : failed)++;
    }
    if (!g_dev_dir.empty()) for (const std::string& p : new_dev_plugins()) {
        JsScope one(3000);
        std::string src;
        (source_of(p, src) && eval_entry(p, src) ? loaded : failed)++;
    }
    // user plugins: userplugins\<name>.js or userplugins\<name>\index.js
    describe_own_plugins();
    try { load_user_plugins(user_dir, loaded, failed); }
    catch (const std::exception& e) { failed++; vp_log("js: the user plugins were left out%s", error_number(e).c_str()); }
    register_plugins();
    if (g_plugin_dev) cinder_plugins_reserve(kLivePlugins);
    {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        for (const JsPlugin& p : g_js_plugins) {
            if (!p.flux.empty()) g_flux_any = true;
            if (!p.gateway.empty()) g_icpt_any = true;
        }
    }
    vp_log("js: %d plugin(s) loaded, %d failed (QuickJS %s (%s))", loaded, failed, JS_GetVersion(), qjs_commit_short().c_str());
    // From here a READY waits for the plugins that are on to start (cinder_js_start): every
    // platform installs its gateway hooks after this and starts the plugins after those
    // (vpcore.cpp vp_main on Windows and Linux, platform/mac/main_mac.cpp cinder_main).
    {
        std::vector<std::string> on;
        for (const JsPlugin& p : g_js_plugins)
            if (p.loaded && (p.required || cinder_plugin_enabled(p.name.c_str(), p.def))) on.push_back(p.name);
        g_startup.hold(std::move(on));
        g_loaded_ms = plat::now_ms();
    }
    g_plugins_loaded.store(true, std::memory_order_release);
    return true;
}

// A Vencord settings export to show on Cinder's page (js/cinder/vencordImport.js), which imports it
// only when the user says so there. problem: why there is no text ("big", "unreadable"), which the page
// then says; a text that is too large becomes "big" here. False when JS is off: nothing can show or import it.
bool cinder_js_preview_vencord(const std::string& text, bool from_file, const char* problem) {
    if (!g_ctx) return false;
    const std::string why = text.size() > kVencordFileMax ? "big" : problem;
    post([text = why.empty() ? text : std::string(), from_file, why] { call_cinder("previewVencordImport", {text, from_file ? "file" : "page", why}); });
    return true;
}

// The JS lock for the UI thread where it can do without the plugins (core/js_lock.h UiWait). True: taken, the
// caller lets it go.
static bool ui_lock() {
    static thread_local UiWait wait;
    if (!wait.lock(g_mu, js_clock_ms())) return false;
    if (!g_mu.dead()) return true;
    g_mu.unlock();
    return false;
}

// What JavaScript gets of a message: as MessageLogger keeps it, or its id alone.
static std::string message_text(uint64_t message_id) {
    std::string id = std::to_string(message_id), text = msglog_message_json(id);
    return text.empty() ? "{\"id\":\"" + id + "\"}" : text;
}

// The running plugins' part of a message's menu (contextMenus.message or addContextMenuPatch), in one call.
static void message_menu(MessageMenu& m) {
    if (!ui_lock()) { m.busy = !g_mu.dead(); return; }
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    std::string res;
    bool cut = false;
    {
        JsScope js(250);
        run_http_watches();
        res = call_cinder("messageMenus", {message_text(m.message_id)}, &cut);
    }
    if (cut) {   // a plugin was stuck: those after it, in less time, and at least those before it
        cut = false;
        JsScope js(50);
        res = call_cinder("messageMenus", {"", "rest"}, &cut);
    }
    if (cut) {
        JsScope js(50);
        res = call_cinder("messageMenus", {"", "done"});
    }
    if (res.empty()) return;
    json r = json::parse(json_from_js(std::move(res)), nullptr, false);
    if (!r.is_object()) return;
    // A value of the wrong type reads as missing (core/menu_items.h): this runs while Phoenix builds the menu.
    auto hide = r.find("hide"), add = r.find("add");
    if (hide != r.end() && hide->is_array())
        for (const json& id : *hide) if (id.is_string()) m.hide.push_back(id.get<std::string>());
    if (add == r.end() || !add->is_array()) return;
    for (const json& it : *add) {
        if (!it.is_object()) continue;
        MenuJsonItem got = menu_json_item(it);
        MenuItem item;
        item.id = std::move(got.id);
        item.label = std::move(got.label);
        item.icon = std::move(got.icon);
        item.danger = got.danger;
        item.disabled = got.disabled;
        item.after = std::move(got.after);
        item.action = [plugin = std::move(got.plugin), id = item.id](uint64_t) { post([plugin, id] { call_cinder("menuAction", {plugin, id}); }); };
        m.add.push_back(std::move(item));
    }
}

// The hooks have gone in or not, and cinder.js asked before that, when it was loaded: what each plugin lacks here goes on its page, and one that can do nothing is off for
// as long as this Discord runs. Its saved choice stays.
static void plugins_lack() {
    g_hooks_told = true;
    JsScope js(3000);
    const json list = json::parse(json_from_js(call_cinder("hostReady", {})), nullptr, false);
    if (cinder_safe_mode()) return;   // the pages say that they are off for this start
    int off = 0;
    if (list.is_array()) for (const json& p : list) {
        const std::string name = json_str(p, "name", ""), why = json_str(p, "off", ""), note = json_str(p, "note", "");
        cinder_plugin_lacks(name, why.empty() ? nullptr : keep(why), note.empty() ? nullptr : keep(note));
        if (!why.empty()) cinder_plugin_block(name), off++;
    }
    vp_log("js: %d plugin(s) can do nothing on this version of Discord, so they have no switch", off);
}

void cinder_js_start() {
    if (!g_ctx) {   // JS off (no runtime, no data folder, cinder.js failed): no thread runs jobs
        g_startup.end();
        js_queue_close(jsq());
        return;
    }
    // The open chat pane's channel (SelectedChannelStore; js/cinder/stores.js).
    ui_inject_set_channel_listener([](uint64_t id) {
        std::string s = std::to_string(id);
        post([s] { call_cinder("paneChannel", {s}); });
    });
    // The lock is taken per plugin, so clicks, menus and REST bodies are not held up for the whole
    // sync; a READY that arrives meanwhile (or since the plugins were loaded) waits for every plugin
    // to start (g_startup), rather than being rewritten by the few started so far.
    uint64_t t0 = plat::now_ms();
    vp_log("js: starting the plugins, %llu ms after they were loaded (Cinder's hooks went in meanwhile)",
           (unsigned long long)(t0 - g_loaded_ms));
    plugins_lack();
    g_startup.begin();
    sync_plugins();
    g_startup.end();
    vp_log("js: plugins started in %llu ms", (unsigned long long)(plat::now_ms() - t0));
    context_menu_set_js_patch(message_menu);
    plat::start_thread(1 << 20, js_thread);
}

// The items plugins add to a menu Phoenix builds natively (ui/nav_menus.cpp), by Vencord navId:
// JSON [{plugin, id, label, icon, danger, disabled}]. a/b are the menu's target ids (user + guild, channel, guild).
// *busy: no answer because JavaScript is busy: worth asking again when the menu is next built.
std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b, bool* busy) {
    *busy = false;
    if (!g_ctx) return "";
    if (!ui_lock()) { *busy = !g_mu.dead(); return ""; }
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(250);
    run_http_watches();
    return json_from_js(call_cinder("navMenu", {nav, a ? std::to_string(a) : std::string(), b ? std::to_string(b) : std::string()}));
}

// A click on a plugin's item in one of those menus: runs its action on the JS thread.
void cinder_js_menu_action(const std::string& plugin, const std::string& id) {
    post([plugin, id] { call_cinder("menuAction", {plugin, id}); });
}

// The decorator caches' generation: an answer cached under an older one is asked for again.
uint32_t cinder_deco_gen() {
    if (!g_deco_asked.load(std::memory_order_relaxed)) g_deco_asked = true;
    return g_deco_gen.load();
}

// Text plugins add after the time in a message's header (ui/message_header.cpp). Called while
// Phoenix draws, so it never waits: false when the JS runtime is busy (keep the last answer).
bool cinder_js_message_decoration(uint64_t message_id, std::string& out) {
    if (!g_ctx || !paint_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("messageDecoration", {message_text(message_id)});
    return true;
}

// A click on a channel in the channel list, from the UI thread (ui/channel_click.cpp); clicks: 0 for the
// keyboard or a screen reader. True when a plugin's onChannelClick prevented it.
bool cinder_js_channel_click(uint64_t channel_id, int clicks) {
    if (!g_ctx || !ui_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(100);
    return call_cinder("channelClick", {std::to_string(channel_id), std::to_string(clicks)}) == "true";
}

// The JS lock for what Enter asks, waited for at most EnterWait::kLimitMs in all, as Phoenix's UI thread
// stands still meanwhile. True: taken, the caller lets it go. False: no answer can be had, as JavaScript
// is busy or stopped after a fault; then enter_no_answer.
static bool enter_lock() {
    static thread_local EnterWait wait;
    uint64_t t0 = plat::now_ms();
    bool got = g_mu.lock_for(wait.left(t0));
    wait.waited(t0, plat::now_ms());
    if (got && g_mu.dead()) {
        g_mu.unlock();
        got = false;
    }
    return got;
}
// Whether text then stays in the box (the user is told): when a protecting plugin would check it, or it
// starts a command of Cinder's, which would be posted for everybody to read.
static bool enter_no_answer(const std::string& text) {
    bool command = names_command(text);
    if (!command && !g_messages_guarded) return false;
    vp_log("js: no answer at Enter, %s stays in the box", command ? "the command" : "the text");
    if (g_mu.dead()) say_js_stopped();
    else toast_show(command ? "Cinder is busy, so the command wasn't run. Try again."
                            : "Not sent: a plugin that checks your messages took too long. Try again.", 2);
    return true;
}

// A text too long to be run as a command (ui/composer.cpp): true when it starts one
// of Cinder's. It stays in the box, as it would be posted.
bool cinder_js_too_long_command(const std::string& text) {
    if (!g_ctx || !names_command(text)) return false;
    toast_show("The command wasn't run: its text is too long.", 2);
    return true;
}

// Text sent from Phoenix's message box that starts with "/", from the UI thread (ui/composer.cpp).
// 0: not a command of Cinder's; 1: one took it (the text must then not be sent); 2: it is one, but it
// didn't start (JavaScript busy, stopped, or the call failed): the text stays in the box.
int cinder_js_run_command(const std::string& text, uint64_t channel_id) {
    if (!g_ctx) return 0;
    if (!enter_lock()) return enter_no_answer(text) ? 2 : 0;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(250);
    if (call_cinder("runCommand", {text, std::to_string(channel_id)}) == "true") return 1;
    if (!names_command(text)) return 0;
    toast_show("The command couldn't be started. Try again.", 2);
    return 2;
}

// Text sent from Phoenix's message box, any text, from the UI thread (ui/composer.cpp), before
// commands: true when a plugin's refuseSend kept it from being sent.
//
// When JavaScript gives no answer, a message a protecting plugin would check stays in the box, and the
// user is told: after a fault, or while JS stays busy (enter_lock). So does a command of Cinder's.
// Anything else is sent.
bool cinder_js_refuse_send(const std::string& text, uint64_t channel_id) {
    if (!g_ctx) return false;
    if (!enter_lock()) return enter_no_answer(text);
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(100);
    return call_cinder("refuseSend", {text, std::to_string(channel_id)}) == "true";
}

// Enter in the message box (ui/composer.cpp, UI thread): the pre-send listeners that can run on the
// typed text (@api/MessageEvents preSend). True: don't send, keep the box as it is.
// A run cut off (a listener over the time budget) leaves the box as it is when a plugin that
// protects something has a pre-send listener (preSendStuck shows the note); else it is sent, and
// the listeners run on the request as on a core without this hook.
// 0: send; 1: kept in the box (a listener cancelled, or a protecting one failed); 2: kept in the box
// while a protecting listener is still checking (preSend's "HOLD").
int cinder_js_pre_send(const std::string& text, uint64_t channel_id) {
    if (!g_ctx) return 0;
    if (!enter_lock()) return enter_no_answer(text) ? 1 : 0;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    bool threw = false;
    {
        // Phoenix's UI thread: short. A protecting listener's promise gets 50 ms more (waitIO extends
        // the budget), then the run goes on in the background with the message kept in the box.
        JsScope js(100);
        std::string r = call_cinder("preSend", {text, std::to_string(channel_id)}, &threw);
        if (r == "CANCEL") return 1;
        if (r == "HOLD") return 2;
    }
    if (!threw) return 0;
    JsScope js(50);
    return call_cinder("preSendStuck", {}) == "true" ? 1 : 0;
}

// ui/composer.cpp: its submit hook is in (feature "message.cancel").
void cinder_set_composer_at_enter(bool on) { g_composer_at_enter.store(on); }

// A sticker picked in the sticker picker that Phoenix would send at once, from the UI thread
// (ui/composer_sticker.cpp): true when a plugin's stickerToDraft wants it in the message box.
bool cinder_js_sticker_to_draft(uint64_t channel_id) {
    if (!g_ctx) return false;
    // (no answer: into the box, where the user still decides; sent, it could not be taken back)
    if (!enter_lock()) return true;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(100);
    bool threw = false;
    std::string r = call_cinder("stickerToDraft", {std::to_string(channel_id)}, &threw);
    return threw || r == "true";
}

// Whether the message box text names a Cinder command (ui/composer.cpp, before Phoenix's command
// picker takes the Enter). From the UI thread; waits for JS as runCommand does.
bool cinder_js_has_command(const std::string& text) {
    if (!g_ctx) return false;
    // (no answer: by the names kept here; the submit that follows keeps the text in the box)
    if (!enter_lock()) return names_command(text);
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(100);
    return call_cinder("hasCommand", {text}) == "true" || names_command(text);
}

// A name colour for a user (ui/role_colors.cpp), from Phoenix's UI thread while it builds a view:
// plugins' userColor(kind, { guildId, userId }). False when JS is busy (never waits) or a plugin
// doesn't know the colour yet: ask again at the next frame. rgb is
// 0xRRGGBB, or -1 for "keep Phoenix's colour".
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(10, JsWork::paint);
    std::string r = call_cinder("userColor", {kind, std::to_string(guild), std::to_string(user)});
    if (r == "?") return false;
    *rgb = r.empty() ? -1 : (int32_t)strtol(r.c_str(), nullptr, 10);
    return true;
}

uint64_t cinder_js_open_guild() { return g_open_guild; }

// A colour for a name Phoenix draws as text (ui/role_colors.cpp: "@Name" mentions), from the
// paint thread: plugins' userColor(kind, { name }). Never waits for JS (false when busy).
bool cinder_js_name_color(const char* kind, const std::string& name, int32_t* rgb) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(10, JsWork::paint);
    std::string r = call_cinder("userColor", {kind, "", "", name});
    if (r == "?") return false;
    *rgb = r.empty() ? -1 : (int32_t)strtol(r.c_str(), nullptr, 10);
    return true;
}

// Which painted texts plugins may colour (ui/role_colors.cpp; js/cinder.js userColorTexts). Never waits for JS.
// "?": the question failed or was cut off, so the answer before still counts.
bool cinder_js_user_color_texts(std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(10, JsWork::paint);
    bool threw = false;
    out = call_cinder("userColorTexts", {}, &threw);
    if (threw) out = "?";
    return true;
}

// The author name of a message header, from Phoenix's UI thread (ui/message_header.cpp). Like
// cinder_js_message_decoration: never waits for JS; false when it is busy.
bool cinder_js_message_author_name(uint64_t message_id, const std::string& name, std::string& out) {
    if (!g_ctx || !paint_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("messageAuthorName", {message_text(message_id), name});
    return true;
}

// The colour of that name: plugins' userColor("author", { guildId, userId, name, colored }), colored:
// Phoenix has a role colour for it. As above. rgb: 0xRRGGBB, -1 to keep Phoenix's, -2 author not known yet.
bool cinder_js_author_color(uint64_t message_id, const std::string& name, bool colored, int32_t* rgb) {
    if (!g_ctx || !paint_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20, JsWork::paint);
    std::string r = call_cinder("authorColor", {message_text(message_id), name, colored ? "1" : ""});
    if (r == "?") return false;   // (as for the other colours: a plugin that knows it later)
    *rgb = r.empty() ? -1 : r == "\x01" ? -2 : (int32_t)strtol(r.c_str(), nullptr, 10);
    return true;
}

// The name a server's channel list shows for a channel (ui/channel_list.cpp), while Phoenix draws:
// never waits for the JS runtime (false when busy). out: "" keeps Phoenix's name.
bool cinder_js_channel_list_name(uint64_t channel_id, const std::string& name, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("channelListName", {std::to_string(channel_id), name});
    return true;
}

// MemberListDecoratorsAPI: the decorator text for a server member list row ("" = none). Phoenix's
// UI thread: false when the JS thread is busy.
bool cinder_js_member_decoration(unsigned long long guild, unsigned long long user, bool is_owner, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("memberDecoration", {std::to_string(guild), std::to_string(user), is_owner ? "1" : "0"});
    return true;
}

// TypingTweaks: the typing bar's text for more than three people ("" = keep Phoenix's). Phoenix's
// UI thread: false when the JS thread is busy.
bool cinder_js_typing_several(std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("typingSeveral", {});
    return true;
}

// Who the two names in that text are: "length,colour,length,colour" (UTF-8 bytes; -1: no colour), "" when it isn't
// clear. Phoenix's UI thread, while it paints: false when JS is busy.
bool cinder_js_typing_several_names(const std::string& text, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(10, JsWork::paint);
    out = call_cinder("typingSeveralNames", {text});
    return true;
}

// TypingTweaks' avatars: a string Phoenix makes while it builds the typing bar, with an avatar
// marker before each typing user's name ("" = keep it). Phoenix's UI thread: false when JS is busy.
bool cinder_js_typing_decorate(const std::string& text, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("typingDecorate", {text});
    return true;
}

// ShowAllMessageButtons: the hover bar's extra button kinds for the selected channel, as
// "0,1,3,...". Phoenix's UI thread: false when the JS thread is busy.
bool cinder_js_message_extra_kinds(std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("messageExtraKinds", {});
    return true;
}

// MemberListDecoratorsAPI in the DM list (ui/dm_row.cpp): the decorator text for a DM row ("" = none).
// Phoenix's UI thread: false when the JS thread is busy.
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("dmDecoration", {std::to_string(channel), user ? std::to_string(user) : std::string()});
    return true;
}

// ForceOwnerCrown: the owner of guild `id` (0 when not known). Phoenix's UI thread: false when the
// JS thread is busy.
bool cinder_js_guild_owner(unsigned long long id, unsigned long long& owner) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    std::string r = call_cinder("guildOwner", {std::to_string(id)});
    owner = r.empty() ? 0 : std::strtoull(r.c_str(), nullptr, 10);
    return true;
}

// CallTimer: ms since this account joined its voice channel (-1 unknown). Phoenix's UI thread:
// false when the JS thread is busy.
bool cinder_js_voice_elapsed(long long& ms) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    std::string r = call_cinder("voiceElapsed", {});
    ms = r.empty() ? -1 : std::atoll(r.c_str());
    return true;
}

// Favourite emoji (custom ids / unicode, one per line) for FavoriteEmojiFirst. Phoenix's UI thread:
// false when the JS thread is busy (the caller keeps its last answer).
bool cinder_js_favorite_emojis(std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    out = call_cinder("favoriteEmojis", {});
    return true;
}

// A click on a message, from Phoenix's UI thread (ui/click_actions.cpp). Returns the plugins'
// answer: JSON { cmds: [{cmd, id, mention}], prevented, channel } or "" (nothing to do).
std::string cinder_js_message_click(uint64_t message_id, int clicks, const std::string& keys) {
    if (!g_ctx || !ui_lock()) return {};
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(250);
    run_http_watches();
    return call_cinder("messageClick", {message_text(message_id), std::to_string(clicks), keys});
}

// A guarded block on this thread faulted (core/seh.h). If it was inside JS, JS never runs again in
// this session: every entry point answers as if no plugin wanted anything, except that what a
// protecting plugin would check is refused (core/http_guard.h, Enter), and the lock is let go,
// so nobody waits for it for good. Does nothing otherwise. Nothing of QuickJS is freed: it may have
// been left half way through a change.
bool cinder_js_after_fault() { return g_mu.abandon(); }

void cinder_js_gateway_event(const std::string& type, GatewayText& frame) {
    if (!g_flux_any) return;
    {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        bool wanted = false;
        wanted = wanted_locked(type, false);
        if (!wanted) return;
    }
    // READY without a new token in it (core/token_guard.h).
    auto shown = [type](std::shared_ptr<const std::string> text) -> std::shared_ptr<const std::string> {
        if (type != "READY") return text;
        auto own = std::make_shared<std::string>(*text);
        if (std::string secret; token_guard::hide_ready(own.get(), &secret)) return own;
        vp_log("js: READY not handed to plugins, it isn't as expected");
        return nullptr;
    };
    if (frame.len < kFluxSlicedFrameBytes) {
        auto text = shown(frame.kept());
        if (!text) return;
        // Its store update may run early, from a gateway rewrite (js_feed_ahead): id ties it to this
        // job, which then hands the event to the plugins without feeding the stores again.
        static std::atomic<uint64_t> ids{0};
        std::string id = std::to_string(++ids);
        js_post(jsq(), [type, text, id] { call_cinder("flux", {type, *text, id}); }, true,
                [type, text, id] { call_cinder("feedEarly", {id, type, *text}); });
        return;
    }
    // A big one (READY: megabytes) in slices of a few ms, each a call of its own, and a thread that
    // waits for the JS lock (a gateway rewrite, a click) goes first between two (core/flux_slices.h).
    // Each call has the budget the whole job had: a handler that ran before runs now.
    // This runs on Phoenix's gateway thread: the text (megabytes for READY) is shared with MessageLogger, and
    // looked through on the JS thread.
    js_post(jsq(), [type, kept = frame.kept(), shown]() mutable {
        std::shared_ptr<const std::string> text;
        g_mu.without([&] { text = shown(kept); });
        if (!text || g_mu.dead()) return;
        JS_UpdateStackTop(g_rt);
        static std::atomic<unsigned> n_sliced{0};
        const size_t size = text->size();
        uint64_t t0 = plat::now_ms();
        unsigned calls = 0, yields = 0;
        auto call = [&](const char* fn, std::initializer_list<std::string> args) {
            calls++;
            JsScope js(5000, JsWork::job);
            return call_cinder(fn, args);
        };
        auto between = [&] {
            yields += js_yield_between();
            run_http_watches();   // (a page's messages don't wait for all of READY)
        };
        if (!flux_in_slices(type, *text, call, between)) call_cinder("flux", {type, *text});
        unsigned n = ++n_sliced;
        if (n <= 3 || (n & (n - 1)) == 0)   // first few, then powers of two
            vp_log("js: %s (%zu bytes) handed over in %u calls in %llu ms, %u time(s) let a waiting thread in first",
                   type.c_str(), size, calls, (unsigned long long)(plat::now_ms() - t0), yields);
#ifdef __GLIBC__
        // What reading it took is free again, but glibc keeps such memory for itself: given back to the system, on
        // Cinder's background thread, after MessageLogger's own reading of it.
        text.reset();
        kept.reset();
        cinder_defer([] { malloc_trim(0); });
#endif
    }, true);
}

bool cinder_js_wants(const std::string& key) {
    if (msglog_wants_http(key)) return true;
    if (!g_icpt_any || !g_ctx) return false;
    std::lock_guard<std::mutex> lk(g_flux_mu);
    return wanted_locked(key, true);
}

// A link Phoenix is about to open: plugins' onOpenLink. "CANCEL", a replacement URL, or "" (unchanged).
std::string cinder_js_open_link(const std::string& url) {
    if (!g_ctx || !ui_lock()) return {};
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(200);
    return call_cinder("openLink", {url});
}

static std::string http_in_js(const std::string& key, const std::string& path, int status, const std::string& body, const std::string& asked);
// A REST request body ("req:METHOD /route") or response body ("res:METHOD /route") for JS plugins'
// httpRequest / httpResponse handlers. asked: the URL Phoenix built when a "url:" handler replaced
// it (path is what was sent), else "". Returns the replacement body, or "" to keep it.
constexpr uint32_t kHttpStartupWaitMs = 1000;
std::string cinder_js_http(const std::string& key, const std::string& path, int status, const std::string& body,
                           const std::string& asked) {
    if (key.compare(0, 4, "res:") != 0) return http_in_js(key, path, status, body, asked);
    bool changes = false, watched = false;
    if (g_icpt_any && g_ctx) {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        changes = rewrites_locked(key);
        watched = watched_locked(key);
    }
    const bool logged = msglog_wants_http(key);
    std::string out = changes ? http_in_js(key, path, status, body, asked) : std::string();
    if ((!watched && !logged) || token_guard::key_is_private(key, path)) return out;
    // They see what Phoenix gets, and Phoenix doesn't wait for them (run_http_watches). MessageLogger, which handles
    // the edit or delete that may come next on Phoenix's own thread, waits for this there (msglog_on_event).
    auto text = std::make_shared<const std::string>(out.empty() ? body : out);
    if (logged) msglog_on_http(status, text);
    if (!watched) return out;
    {
        g_paint_gate.expect();
        std::lock_guard<std::mutex> lk(g_http_watch_mu);
        g_http_watches.push_back({key, path, std::to_string(status), asked, std::move(text)});
    }
    if (!js_post(jsq(), run_http_watches)) {   // JS is off for good
        std::lock_guard<std::mutex> lk(g_http_watch_mu);
        g_http_watches.clear();
    }
    return out;
}
static std::string http_in_js(const std::string& key, const std::string& path, int status, const std::string& body,
                              const std::string& asked) {
    if (!cinder_js_wants(key)) return {};
    if (!token_guard::key_is_logout(key, path)) {
        if (token_guard::key_is_private(key, path)) return {};
    } else {   // told, nothing more: no body, no answer
        auto tell = [key] { call_cinder("http", {key, "/auth/logout", "0", "{}", ""}); };
        if (!g_mu.lock_for(kHttpStartupWaitMs)) { post(tell); return {}; }   // (JS still starting)
        std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
        JsScope js(150);
        run_http_watches();
        tell();
        return {};
    }
    // While JS starts, the JS lock can be held for seconds (cinder_js_init loads every plugin under
    // it, a plugin's start may take its 3 s): a request waits at most kHttpStartupWaitMs on Phoenix's
    // REST worker. Then it goes as for a fault: refused or changed where a protecting plugin that is on
    // covers its route (core/http_guard.h, from the list cinder.js gave last), else as it came.
    // Typing has its own hold (core/http.cpp).
    bool held = false;
    if (g_startup.running()) {
        uint32_t us = 0;
        if (!g_mu.lock_for(kHttpStartupWaitMs, &us)) {
            std::string fallback;
            {
                std::lock_guard<std::mutex> lk(g_http_guarded_copy_mu);
                fallback = http_guard_default(g_http_guarded_copy, key, body);
            }
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 3) {
                const std::string route = cinder_log_route(key.substr(key.find(':') + 1));
                vp_log("http %s: JS still starting after %u ms, %s", route.c_str(), kHttpStartupWaitMs,
                       fallback.empty() ? "sent without the plugins" : "sent as the protecting plugins would leave it (or refused)");
            }
            if (fallback == "{}") post([key] { call_cinder("httpCutOff", {key}); });   // (said once JS is free)
            return fallback;
        }
        held = true;
    }
    struct Release { bool on; ~Release() { if (on) g_mu.unlock(); } } release{held};   // (JsScope holds it once more)
    JsScope js(150);   // runs on Phoenix's HTTP task: keep it short
    run_http_watches();
    // Cut off by its time budget, or failed in cinder.js: what cinder.js said holds by then
    // (__native.httpFallback: refused while a protecting plugin is due, else what those left),
    // never the body as it came once a protecting plugin changed it. Under the JS lock.
    std::string fallback = http_guard_default(g_http_guarded, key, body);   // (until cinder.js says one)
    if (fallback.empty() && !g_composer_at_enter.load()) fallback = http_command_default(key, body, names_command);
    std::string* outer = g_http_fallback;
    g_http_fallback = &fallback;
    bool threw = false;
    std::string out = call_cinder("http", {key, path, std::to_string(status), body, asked, "watched later"}, &threw);
    g_http_fallback = outer;
    if (threw && !fallback.empty()) {
        const std::string route = cinder_log_route(key.substr(key.find(':') + 1));
        vp_log("http %s: cut off or failed; sent as the protecting plugins left it (or refused)", route.c_str());
        // (a refused message says why, from the JS thread, once this call is through)
        if (g_mu.dead()) say_js_stopped();   // (cinder.js can't)
        else if (fallback == "{}") post([key] { call_cinder("httpCutOff", {key}); });
        return fallback;
    }
    return out;
}

// Whether a protecting plugin that is on looks at this type (under g_flux_mu).
static bool guarded_locked(const std::string& type) {
    for (const JsPlugin& p : g_js_plugins)
        if (p.loaded && p.protects && std::find(p.gateway.begin(), p.gateway.end(), type) != p.gateway.end()
            && (p.required || cinder_plugin_enabled(p.name.c_str(), p.def))) return true;
    return false;
}
// Every command that leaves, and a websocket that is closed (the outgoing hooks): core/connections.h.
static void accounts_changed() {
    static std::mutex& mu = *new std::mutex;
    static int last_n = 0;
    static Connections::Held last = Connections::Held::no;
    using Held = Connections::Held;
    std::lock_guard<std::mutex> lk(mu);   // asked and said in one: another thread's older answer must not come last
    const Held held = g_connections.held(plat::now_ms());
    const int n = g_connections.accounts();
    if (n == last_n && held == last) return;
    if (held == Held::signs_in) vp_log("gateway: an account signs in, plugins' changes wait until Discord says which");
    else if (held != Held::no || last != Held::no)
        vp_log("gateway: %d accounts connected, plugins %s", n, held == Held::no ? "can change things" : held == Held::two ? "can read but not change anything"
               : held == Held::left ? "can read but not change anything until Discord's next own request"
               : "can read but not change anything for now: Discord's requests go out with another REST client than before");
    last_n = n;
    last = held;
    post([] { call_cinder("accountsChanged", {}); });
}
ChangeTurn cinder_js_change_turn(uint64_t number) {
    const Connections::Turn turn = g_connections.turn(number, plat::now_ms());
    return turn == Connections::Turn::go ? ChangeTurn::go : turn == Connections::Turn::wait ? ChangeTurn::wait : ChangeTurn::refused;
}
uint64_t cinder_js_accounts_epoch() { return g_connections.epoch(); }
void cinder_js_rest_client_seen(uint64_t since, const void* client) {
    g_connections.client_seen(since, client, plat::now_ms());
    accounts_changed();
}
// A connection from before the hooks: whose it is (Connections::nameless). Else the same account looks like a second one
// when it signs in again. Asked once a minute, five times at most.
static void name_connection() {
    static std::atomic<int> asked{0};
    static std::atomic<uint64_t> next{0};
    const uint64_t turn = g_connections.nameless(), now = plat::now_ms();
    uint64_t at = next.load();
    if (!turn || now < at || asked.load() >= 5 || !next.compare_exchange_strong(at, now + 60000)) return;
    asked++;
    cinder_rest(1, "/users/@me", "", [turn](int, std::string body, std::string) {
        const auto j = nlohmann::json::parse(body, nullptr, false);
        const auto id = j.is_object() ? j.find("id") : j.end();
        if (!j.is_object() || id == j.end() || !id->is_string()) return;
        if (g_connections.name(strtoull(id->get<std::string>().c_str(), nullptr, 10), turn))
            vp_log("gateway: a connection from before Cinder's hooks: its account is known now");
    });
}
void cinder_js_gateway_sent(const void* ws, int op, const uint8_t* text, size_t len) {
    g_connections.sent(ws, op, (const char*)text, len, plat::now_ms());
    accounts_changed();
    if (op == 1) name_connection();
}
void cinder_js_gateway_closed(const void* ws) {
    g_connections.closed(ws, plat::now_ms());
    accounts_changed();
}
AccountsUp cinder_js_accounts_up() {
    const Connections::Shown s = g_connections.shown(plat::now_ms());
    return {s.only, s.several, s.unsure, s.any};
}
void cinder_js_notice_scope(uint64_t a, uint64_t b) {
    static const bool on = [] { const char* v = getenv("CINDER_DIAG"); return v && *v == '1'; }();
    if (!on) return;
    static AccountCheck check;   // UI thread only
    const std::string line = check.drawn(a, b, g_connections, plat::now_ms());
    if (!line.empty()) vp_log("%s", line.c_str());
}

// How long an outgoing command waits for the JS lock, and may then take in JS. Phoenix sends its heartbeats from the same
// task, so nothing here waits longer, at a login neither.
constexpr uint32_t kGatewaySendWaitMs = 100, kGatewaySendBudgetMs = 100;

// The hook for what Discord sends is in before the plugins are loaded, and what they are isn't known then: Cinder's own
// that protect a presence, by name (test/outgoing_presence_test.mjs compares). A user plugin counts once it is loaded.
constexpr const char* kPresenceGuards[] = {"GameActivityToggle", "IgnoreActivities"};
// A presence without its activities (core/presence_guard.h): from what the plugins made of it, or, when that can't be read,
// from Phoenix's own. "" when there are none in it.
static std::string presence_bare(int op, const std::string& text, const std::string& changed) {
    std::string to;
    presence_guard::Bare got = presence_guard::bare(op, changed.empty() ? text : changed, to);
    if (got == presence_guard::Bare::unreadable && !changed.empty()) got = presence_guard::bare(op, text, to);
    if (got == presence_guard::Bare::unreadable) cinder_js_presence_unchecked(op, "it can't be read");
    if (got != presence_guard::Bare::made) return {};
    vp_log("js: op %d sent without activities: a plugin that protects them couldn't check it", op);
    post([] { call_cinder("presenceHeld", {}); });
    return to;
}

// A presence went out as it came, and Cinder can't help it: said, if a plugin that protects it is on.
void cinder_js_presence_unchecked(int op, const char* why) {
    vp_log("js: op %d WENT OUT UNCHECKED (%s)", op, why);
    post([] { call_cinder("presenceUnchecked", {}); });
}

// Outgoing gateway command (op) to the main gateway: new frame text, or "" to send it as is.
// As a waiter for the lock it goes before the JS thread's next job (core/js_lock.h). When JS stays busy, or is cut off,
// the command goes on without the plugins; a presence that one of them protects goes without its activities then
// (core/presence_guard.h), also when that plugin isn't loaded or started yet, or failed (cinder.js: "HOLD").
std::string cinder_js_gateway_send(int op, const uint8_t* frame, size_t len) {
    const std::string type = "send:" + std::to_string(op), text((const char*)frame, len);
    if (!g_plugins_loaded.load(std::memory_order_acquire)) {   // still loading, or JS is off
        bool guarded = false;
        if (op == 2 || op == 3) for (const char* name : kPresenceGuards) guarded = guarded || cinder_plugin_enabled(name, false);
        vp_log("js: op %d before the plugins were loaded", op);
        return guarded ? presence_bare(op, text, {}) : std::string();
    }
    if (!g_icpt_any || !g_ctx) return {};
    bool guarded = false;
    {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        bool wanted = false;
        wanted = wanted_locked(type, true);
        if (!wanted) return {};
        guarded = (op == 2 || op == 3) && guarded_locked(type);
    }
    // Without the account's token (core/token_guard.h); what this file makes itself starts from the frame as it came.
    std::string shown = text, secret, res;
    const char* why = nullptr;   // why the plugins' answer doesn't count, or not all of it
    if (!token_guard::hide_command(op, &shown, &secret)) why = "it isn't as expected";
    else if (g_mu.lock_for(kGatewaySendWaitMs)) {
        std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
        bool failed = false;
        JsScope js(kGatewaySendBudgetMs);
        res = call_cinder("intercept", {type, shown}, &failed);
        if (failed) why = "the plugins were busy or failed";
    } else why = "the plugins were busy";
    const bool hold = res.compare(0, 4, "HOLD") == 0;
    if (hold) { why = "a plugin wasn't ready or failed"; res.erase(0, 4); }
    if (res == "DROP") res.clear();   // a command cannot be dropped, only changed
    if (!res.empty() && !token_guard::restore_command(op, &res, secret)) {
        res.clear();
        why = "the plugins' answer can't be sent";
    }
    if (why) vp_log("js: gateway command %d went on without all of the plugins' changes: %s", op, why);
    if (op == 2 && !hold) cinder_health("startup", "IDENTIFY", !why, why ? std::string("went on without the plugins: ") + why : std::string());
    if (!why || !guarded) return res;
    // From Discord's own text, or the plugins' with the sign-in put back: never from shown.
    std::string bare = presence_bare(op, text, res);
    return bare.empty() ? res : bare;
}

// IDENTIFY asks for everything, here and nowhere else: Phoenix identifies with the versions of what it
// has cached, and Discord's READY then leaves that out (most channels, roles, the read states), which
// the plugins' stores expect like on web Discord (identify_full). Done on what goes out, after the
// plugins' rewrite or without it, so it doesn't wait for JS.
std::string cinder_js_gateway_out(int op, const uint8_t* frame, size_t len) {
    std::string res = cinder_js_gateway_send(op, frame, len);
    if (op != 2) return res;
    std::string full = identify_full(res.empty() ? std::string((const char*)frame, len) : res);
    return full.empty() ? res : full;
}

// The JS lock for a rewrite on Phoenix's gateway task, waited for at most wait_ms (js_gateway_wait_ms):
// a timed wait that ends when the lock is let go, and the JS thread lets a waiting rewrite in before
// its next job. False: JS stayed busy (one job ran past the wait) and the frame goes to Phoenix
// unchanged. READY waits for the plugins' startup first, and for the lock, all within
// kReadyStartupWaitMs (js_lock_after_startup; the startup part is not in the reported wait).
// CINDER_DIAG reports the waits; READY's are kept apart.
static std::atomic<uint32_t> g_gw_wait_max_us{0}, g_gw_ready_wait_max_us{0}, g_gw_waits{0}, g_gw_skipped{0};
static bool gateway_lock(const std::string& type, uint32_t wait_ms, bool ready) {
    uint32_t us = 0;
    bool got = g_mu.lock_for(wait_ms, &us);
    if (got && us == 0) return true;   // free at once
    g_gw_waits.fetch_add(1, std::memory_order_relaxed);
    std::atomic<uint32_t>& max = ready ? g_gw_ready_wait_max_us : g_gw_wait_max_us;
    for (uint32_t m = max.load(std::memory_order_relaxed); us > m && !max.compare_exchange_weak(m, us);) {}
    if (!got) {
        uint32_t n = g_gw_skipped.fetch_add(1, std::memory_order_relaxed) + 1;
        if (n <= 3 || (n & (n - 1)) == 0)   // first few, then powers of two
            vp_log("js: plugins busy for %.1f ms, %s went to Phoenix without their rewrite (%u so far)", us / 1000.0,
                   type.c_str(), n);
    }
    return got;
}

// CINDER_DIAG (core/gateway_events.cpp): gateway rewrites that had to wait for the JS lock, the
// longest wait (other events, READY), and how many gave up waiting; all but that reset after each report.
void cinder_js_gateway_wait_stats(unsigned* waits, double* max_ms, double* ready_max_ms, unsigned* skipped) {
    *waits = g_gw_waits.exchange(0, std::memory_order_relaxed);
    *max_ms = g_gw_wait_max_us.exchange(0, std::memory_order_relaxed) / 1000.0;
    *ready_max_ms = g_gw_ready_wait_max_us.exchange(0, std::memory_order_relaxed) / 1000.0;
    *skipped = g_gw_skipped.load(std::memory_order_relaxed);
}

// READY or INITIAL_GUILD that came while the plugins start: whether one wants it is known only once
// they have (a plugin may ask for it in its start: gatewayWant), so it waits first and asks then.
static bool wanted_now(const std::string& type) {
    if (!g_icpt_any) return false;
    std::lock_guard<std::mutex> lk(g_flux_mu);
    return wanted_locked(type, true);
}

std::string cinder_js_gateway_rewrite(const std::string& type, const uint8_t* frame, size_t len, std::string* shown) {
    shown->clear();
    bool ready = js_carries_session(type), held = ready && g_startup.running();
    if (type == "READY") {   // (before anything that waits: changes wait for it)
        if (!g_connections.ready({(const char*)frame, len})) cinder_js_presence_unchecked(2, "its login wasn't seen");
        accounts_changed();
    }
    if (!g_ctx && !held) return {};   // (held: JS is still being set up, READY waits for it below)
    bool rewrites = false;
    if (!held) {
        if (!g_icpt_any) return {};
        std::lock_guard<std::mutex> lk(g_flux_mu);
        bool wanted = false;
        wanted = wanted_locked(type, true);
        if (!wanted) return {};
        rewrites = rewrites_locked(type);
    }
    if (ready) {
        uint64_t t0 = plat::now_ms();
        bool late = false;
        auto take = [&](uint32_t wait_ms) { return gateway_lock(type, wait_ms, true); };
        auto missed = [&](const std::vector<std::string>& names) {
            late = true;
            std::string list;
            for (const std::string& n : names) list += std::string(list.empty() ? "" : ", ") + userplugins::log_name(n.c_str());
            if (list.empty()) list = "(the one starting then)";
            // (told once READY has the JS lock, or gave up on it: no plugin starts meanwhile)
            vp_log("js: %s waited %llu ms for the plugins to start and went on without: %s (they see the next "
                   "one: a reconnect or a restart)", type.c_str(), (unsigned long long)(plat::now_ms() - t0), list.c_str());
            cinder_health("startup", type.c_str(), false, "went on before these plugins had started: " + list);
        };
        if (!js_lock_after_startup(g_startup, g_mu, kReadyStartupWaitMs, take, missed)) return {};
        if (!g_ctx) { g_mu.unlock(); return {}; }   // JS didn't start: nothing to rewrite it
        if (held && !late) {
            vp_log("js: %s waited %llu ms for the plugins to start", type.c_str(), (unsigned long long)(plat::now_ms() - t0));
            cinder_health("startup", type.c_str(), true);
        }
        if (held && !wanted_now(type)) { g_mu.unlock(); return {}; }
    } else if (!gateway_lock(type, js_gateway_wait_ms(false, rewrites), false)) return {};
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    run_http_watches();
    // The stores first take the events queued ahead of this one (bounded; core/js_lock.h js_feed_ahead).
    js_feed_ahead(g_mu, jsq(), [](const std::function<void()>& feed) {
        JsScope js(kGatewayRewriteBudgetMs);
        feed();
    });
    const std::string_view came((const char*)frame, len);
    std::string text, secret, res;
    frame_parts::Cut cut;
    if (const bool parts = frame_parts::cut(came, ready, &cut); parts) {
        g_held = std::make_shared<HeldFrame>(HeldFrame{came, {}, {}});
        for (const auto& m : cut.members) if (m.big) g_held->parts.push_back({m.at, m.end});
        text = frame_parts::small(cut);
        {
            JsScope js(ready ? kGatewayReadyBudgetMs : kGatewayRewriteBudgetMs);
            res = call_cinder("intercept", {type, text, frame_parts::big_names(cut)});
        }
        std::shared_ptr<HeldFrame> held = std::move(g_held);
        if (held.use_count() > 1) { held->own = came; held->text = held->own; }
        if (res.empty()) return {};
        if (res.compare(0, frame_parts::kAnswer.size(), frame_parts::kAnswer) == 0) {
            // (nothing in *shown: cinder_js_gateway_event takes the token out of every READY)
            if (std::string out; frame_parts::splice(cut, std::move(res), &out)) return out;
            vp_log("js: %s goes to Phoenix as it came, the plugins' answer couldn't be put into it", type.c_str());
            return {};
        }
    } else {
        text = came;
        if (ready && !token_guard::hide_ready(&text, &secret)) {
            vp_log("js: READY not handed to plugins, it isn't as expected");
            return {};
        }
        // runs on Phoenix's gateway task: keep it short
        JsScope js(ready ? kGatewayReadyBudgetMs : kGatewayRewriteBudgetMs);
        res = call_cinder("intercept", {type, text});
    }
    if (res.empty()) return {};
    if (res != "DROP") {
        if (token_guard::restore_event(came, &res, shown)) return res;
        shown->clear();
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 3) vp_log("js: %s goes to Phoenix as it came, the plugins' answer is another event or none", type.c_str());
        return {};
    }
    // Phoenix still gets a dispatch with the same sequence number (resume depends on it), under a
    // type it does not know.
    json f = json::parse(text, nullptr, false);
    if (!f.is_object()) return {};
    f["t"] = "CINDER_DROPPED";
    f["d"] = json::object();
    return f.dump();
}
