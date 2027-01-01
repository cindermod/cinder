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
#include "core/arm64_reasons.h"
#include "core/broken.h"
#include "core/js.h"
#include "ui/refresh_gate.h"
#include "core/native_plugins.h"
#include "core/plugin_start_notes.h"
#include "core/notice_id.h"
#include "core/rest.h"
#include "core/js_bundle.h"
#include "core/account_check.h"
#include "core/connections.h"
#include "core/context_menu.h"
#include "core/js_message_menu.h"
#include "core/gateway.h"
#include "core/plugin_authors.h"
#include "core/plugins.h"
#include "core/safe_mode.h"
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
#include "ui/tooltip.h"
#include "ui/native_page.h"
#include "ui/theme_pages.h"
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
#include "core/phoenix_version.h"
#include "core/platform.h"
#include "core/symbols.h"
#include "core/settings_entry.h"
#ifdef __linux__
#include "core/other_client.h"
#include "platform/linux/phoenix_folder.h"
#endif
#include "core/js_budget.h"
#include "core/js_bytes.h"
#include "core/json_parts.h"
#include "core/js_lock.h"
#include "core/js_memory.h"
#ifdef _WIN32
#include "core/js_timezone.h"
#endif
#include "core/updater_native.h"
#include "core/error_log.h"
#include "core/user_modules.h"
#include "core/plugin_report.h"
#include "core/translate.h"
#include "core/flux_slices.h"
#include "core/gateway_events.h"
#include "core/user_plugins.h"
#include "core/user_questions.h"
#include <fstream>
#include "core/user_zips.h"
#include "core/user_remove.h"
#include "core/user_add.h"
#include "core/plugin_sources.h"
#include "core/user_folder.h"
#include "core/user_link.h"
#include "core/dev_files.h"
#include "core/drawn_messages.h"
#include "core/features.h"
#include "core/plugin_data.h"
#include "core/plugin_notes.h"
#include "core/health.h"
#include "core/file_writer.h"
#include <cstdlib>
#include <thread>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <map>
#include <memory>
#include <tuple>
#include <set>
#include <string>
#include <system_error>
#include <vector>

#include "core/log.h"
#include "core/log_clean.h"
#include "core/no_throw.h"
#include "core/thread_name.h"
#include "core/unsaved.h"
#include "core/js_native.h"

using json = nlohmann::json;

void native_page_request_redraw();   // ui/native_page.cpp
void native_page_request_page_redraw();   // ui/native_page.cpp
void role_colors_guild_open();       // ui/role_colors.cpp
#ifdef __linux__
void modal_redraw_later();           // ui/modal.cpp
#elif defined(_WIN32)
bool modal_refresh_views();          // ui/modal.cpp
void member_rows_changed();          // ui/member_row.cpp
bool channel_list_changed();         // ui/channel_list.cpp
void message_popover_want(bool on);  // ui/message_popover.cpp
bool message_popover_on();
#endif
bool click_actions_last_press(float* x, float* y);                 // ui/click_actions.cpp
void click_actions_run_later(const std::string& res);              // ui/click_actions.cpp
bool click_actions_on();                                           // ui/click_actions.cpp
bool click_actions_drop_key_commands();                            // ui/click_actions.cpp
bool nav_menu_open(const std::string& nav, float x, float y);      // ui/nav_menus.cpp
bool nav_menus_has(const char* menu);                              // ui/nav_menus.cpp
void native_tree_set_input_listener(void (*fn)(const std::string& id, const std::string& text));   // ui/native_page.cpp
void native_page_plugin_gone(const std::string& name);   // ui/native_page.cpp
void native_page_set_expand_listener(void (*fn)(const std::string& plugin, bool open));   // ui/native_page.cpp
void native_page_set_setting_listener(void (*fn)(const std::string& plugin, const std::string& key));   // ui/native_page.cpp
std::string native_page_credit_ids();   // ui/native_page.cpp
void native_page_set_credits_listener(void (*fn)());   // ui/native_page.cpp
void native_page_set_option_state(const std::string& plugin, const std::vector<std::string>& hidden,
                                  const std::vector<std::string>& disabled);   // ui/native_page.cpp

bool ui_open_deep_link(const std::string& url);   // ui/navigate.cpp; platform/mac/unported_mac.cpp (__native.navigate)

bool spoilers_reveal(const std::vector<uint64_t>& ids);   // ui/spoilers.cpp
// In the binary as text, "CINDER-QUICKJS-COMMIT:<40 hex>[-dirty]": tools/release.py refuses a build
// whose QuickJS isn't the submodule's commit. External, so the whole string is kept.
extern "C" const char cinder_qjs_commit_mark[] = "CINDER-QUICKJS-COMMIT:" CINDER_QJS_COMMIT;

#if defined(_M_ARM64)
// platform/win_arm64: which of the ported Phoenix hooks really run (n_host_info's hookFeatures).
bool gateway_arm64_events_on();
bool gateway_arm64_send_on();
bool gateway_arm64_inject_on();
bool http_arm64_request_on();
bool http_arm64_response_on();
bool rest_arm64_on();
#endif

static void plugins_lack(bool later);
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
// Set once in js_init. Folder and compiler workers may still read it when the process exits.
std::filesystem::path& g_user_dir = *new std::filesystem::path;
JsDeadline g_deadline;   // when the running JS is cut off (core/js_budget.h), under g_mu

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

bool source_of(const std::string& path, std::string& out) {
    // plugins/... only from out/gen: runtime/plugins/<name>/index.js is the unbundled source.
    if (!g_dev_dir.empty() && read_file((path.rfind("plugins/", 0) == 0 ? g_dev_dir / "out" / "gen" : g_dev_dir) / upath(path), out))
        return true;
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

void log_exception(const char* where, bool loading = false) {
    JSValue e = JS_GetException(g_ctx);
    // Never what the error says: it can be a message or a name that a plugin put in it.
    // The call that failed may have used up its time, and reading an error can run a plugin's code.
    const JsDeadline deadline = g_deadline;
    const bool interrupted = g_interrupted;
    g_deadline = JsDeadline::in(50);
    const std::string line = g_error_log.line(g_ctx, e, loading);
    g_deadline = deadline;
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
        int r = js_inside(g_mu, [&] { return JS_ExecutePendingJob(g_rt, &c); });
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
// task: the call is on one of Discord's background tasks (a request, a gateway frame), so no window waits for its answer. On
// Linux it has its budget as time that it really ran, up to three times as long (core/js_budget.h): cut off, a message is
// refused, or an event goes on without the plugins' changes, only because other programs keep the computer busy. Not for
// READY: its budget is long enough, and what it adds up to with its waits is counted (core/js_lock.h).
enum class JsWork { all, paint, task };
// How often JS ran, those calls left out: what a plugin knows can only have changed when this did (core/js_message_menu.h).
std::atomic<uint64_t> g_js_runs{0};

// Enter/leave QuickJS from the current thread with a time budget.
struct JsScope {
    std::lock_guard<JsLock> lk{g_mu};
    JsDeadline saved;
    const bool paint;
    size_t gc_at = 0;
    explicit JsScope(uint32_t budget_ms, JsWork work = JsWork::all) : paint(work == JsWork::paint) {
        if (g_mu.dead()) return;   // see cinder_js_after_fault: nothing of QuickJS is touched again
        JS_UpdateStackTop(g_rt);
        if (paint) { gc_at = JS_GetGCThreshold(g_rt); JS_SetGCThreshold(g_rt, SIZE_MAX); }
        else g_js_runs.fetch_add(1, std::memory_order_relaxed);
        saved = g_deadline;
        g_deadline = JsDeadline::in(budget_ms, work == JsWork::task ? 0 : kJsLongBudgetMs);
        reset_if_interrupted();
    }
    ~JsScope() {
        if (g_mu.dead()) return;
        if (g_interrupted) {   // (with a budget of its own: this scope's has run out)
            const JsDeadline d = g_deadline;
            g_deadline = JsDeadline::in(50);
            reset_if_interrupted();
            g_deadline = d;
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
    g_deadline.later(js_clock_ms() - t0);
    return true;
}

int interrupt_handler(JSRuntime*, void*) {
    if (g_mu.dead()) return 1;   // a fault below this very call: what is still running ends
    if (!g_deadline.over()) return 0;
    g_interrupted = true;
    return 1;
}

// Calls __cinder.<fn>(args...) with string arguments; returns the result as a string ("" for
// undefined/null or on error).
// own: call this function instead of what __cinder has under that name now.
std::string call_cinder(const char* fn, std::initializer_list<std::string> args, bool* threw = nullptr, JSValueConst own = JS_UNDEFINED) {
    if (g_mu.dead()) {   // after a fault: failed, so a caller with a safe default uses that
        if (threw) *threw = true;
        return {};
    }
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue cinder = JS_GetPropertyStr(g_ctx, global, "__cinder");
    JSValue f = JS_IsUndefined(own) ? JS_GetPropertyStr(g_ctx, cinder, fn) : JS_DupValue(g_ctx, own);
    std::vector<JSValue> argv;
    for (const std::string& a : args) argv.push_back(JS_NewStringLen(g_ctx, a.data(), a.size()));
    JSValue r = js_inside(g_mu, [&] { return JS_Call(g_ctx, f, cinder, (int)argv.size(), argv.data()); });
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
    JSValue r = js_inside(g_mu, [&] { return JS_Call(g_ctx, f, cinder, (int)argv.size(), argv.data()); });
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
        JSValue r = js_inside(g_mu, [&] { return JS_Call(g_ctx, f, cinder, 0, nullptr); });
        if (JS_IsException(r)) log_exception("afterInterrupt");
        JS_FreeValue(g_ctx, r);
        vp_log("js: a call was cut off by its time budget; the owner and busy plugins are reset");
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
// An event or an answer that a plugin made up or changed, as Phoenix gets it. Before anything looks at it (core/token_guard.h):
// "REA\u0000DY" would be a READY afterwards.
std::string json_for_phoenix(std::string s) {
#ifdef __linux__
    return json_without_nul(std::move(s));
#else
    return s;
#endif
}
json arg_json(JSContext* ctx, JSValueConst v) { return json::parse(arg_json_text(ctx, v), nullptr, false); }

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
    g_deadline.wait(ms, 100);
    std::deque<JsJob> work;
    {
        std::unique_lock<std::mutex> lk(jsq().mu);
        jsq().cv.wait_for(lk, std::chrono::milliseconds(ms), [] { return js_has_io(jsq()); });
        work = js_take_io(jsq());
    }
    for (auto& job : work) cinder_no_throw("js: a job", job.fn);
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
// Whether the pointer is over a window of this process: true, false, undefined (not known this time) or null (it can
// never be told here). For a hover: js/cinder/ui.js watchLeave.
JSValue n_pointer_inside(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    int in = plat::pointer_inside();
    return in == -2 ? JS_NULL : in < 0 ? JS_UNDEFINED : JS_NewBool(ctx, in == 1);
}
// largeText(): whether a <textarea> has several lines here (else one, which keeps no line breaks).
JSValue n_large_text(JSContext* ctx, JSValueConst, int, JSValueConst*) { return JS_NewBool(ctx, native_tree_large_text()); }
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
    const std::string text = arg_json_text(ctx, argv[2]);
    json v = json_too_deep(text, kJsonValueDepth) ? json(json::value_t::discarded) : json::parse(text, nullptr, false);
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
// Windows ARM64 lists none: none of them runs there yet (nativeCall refuses them), so a plugin sees
// what it sees where its native side isn't built (macOS), as plugins expect. Listed, CustomIdle's
// timerFound() at load threw "native helpers are not available on Windows ARM64 yet", and the
// plugin did not load.
JSValue n_native_helpers(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
#if defined(_M_ARM64)
    return JS_NewString(ctx, "[]");
#else
    std::string s = json(cinder_native_helper_names(arg_str(ctx, argv[0]))).dump();
    return JS_NewStringLen(ctx, s.data(), s.size());
#endif
}
JSValue n_native_call(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_UNDEFINED;
    std::string plugin = arg_str(ctx, argv[0]), name = arg_str(ctx, argv[1]);
    const NativeHelper* h = cinder_native_helper(plugin, name);
#if defined(_M_ARM64)
    // Windows ARM64: plugins' native.cpp is written for x64 and not checked on ARM64 yet, so none
    // of it runs there, portable or not (vp_main lists them once).
    if (h) return JS_ThrowPlainError(ctx, "%s.%s: native helpers are not available on Windows ARM64 yet", plugin.c_str(), name.c_str());
#endif
    if (h && !h->portable && !cinder_native_helpers_ready())
        return JS_ThrowPlainError(ctx, "%s.%s: native helpers are not available on this Phoenix build", plugin.c_str(), name.c_str());
    if (!h) return JS_ThrowReferenceError(ctx, "%s has no native helper %s", plugin.c_str(), name.c_str());
    json args = arg_json(ctx, argv[2]);
    if (!args.is_array()) args = json::array();
    std::string s;
    try {
        s = h->fn(args).dump(-1, ' ', false, json::error_handler_t::replace);
    } catch (const std::exception& e) {
        return JS_ThrowPlainError(ctx, "%s.%s: %s", plugin.c_str(), name.c_str(), e.what());
    }
    return JS_NewStringLen(ctx, s.data(), s.size());
}
// toast(text, kind): Phoenix's own toast (0 message, 1 success, 2 failure); false if unavailable.
// themeTokens(): Phoenix's theme token names and default colours, JSON {names, dark, light?,
// darker?, current?} (0xRRGGBBAA numbers; current: "dark" | "light" | "midnight" | "darker"), "" before themes
// are ready.
// themePluginColors(plugin, json): the plugin's colours, {dark: {token: 0xRRGGBBAA}, light: {...},
// darker?: {...}} (dark for dark, midnight and, without its own, darker), "{}" to clear; returns how many tokens were known, -1 when
// themes are off (ui/themes.cpp).
JSValue n_theme_tokens(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::string s = themes_defaults_json();
    return JS_NewStringLen(ctx, s.data(), s.size());
}
// themeColor(name): the colour the theme on screen has for a CSS variable's name without "--" (0xRRGGBBAA), or null: no
// such colour, or the theme isn't known. __cinder.themeChanged() follows on the JS thread when they are others.
JSValue n_theme_color(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    static std::atomic<bool> listening{false};
    if (!listening.exchange(true)) themes_on_colours([] { post([] { call_cinder("themeChanged", {}); }); });
    uint32_t rgba = 0;
    if (argc < 1 || !themes_colour(arg_str(ctx, argv[0]), &rgba)) return JS_NULL;
    return JS_NewUint32(ctx, rgba);
}
JSValue n_theme_plugin_colors(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_NewInt32(ctx, -1);
    std::string plugin = arg_str(ctx, argv[0]);
    json j = arg_json(ctx, argv[1]);
    if (plugin.empty() || !j.is_object()) return JS_NewInt32(ctx, -1);
    std::vector<std::pair<std::string, uint32_t>> colours[3];
    const char* keys[3] = {"dark", "light", "darker"};
    for (int k = 0; k < 3; k++) {
        auto it = j.find(keys[k]);
        if (it == j.end() || !it->is_object()) continue;
        for (auto& [name, v] : it->items())
            if (v.is_number_unsigned() || v.is_number_integer()) colours[k].emplace_back(name, (uint32_t)v.get<int64_t>());
    }
    return JS_NewInt32(ctx, themes_set_plugin_colors(plugin, colours[0], colours[1], colours[2]));
}
JSValue n_toast(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !toast_available()) return JS_FALSE;
    int kind = 0;
    if (argc > 1) JS_ToInt32(ctx, &kind, argv[1]);
    toast_show(arg_str(ctx, argv[0]), kind);
    return JS_TRUE;
}
// iconMarker(path, svg, rgba, size, tip, theme): marker text that draws an icon inside text ("" if
// unavailable); tip: the text of the Tooltip around it (shown when the icon is hovered: ui/tooltip.cpp);
// theme: the name of the theme's colour it has instead of rgba (core/inline_icons.h).
// appFocused(): whether one of this process's windows is the foreground window.
// noticeShow(id, text, button, colour, account) / noticeClear(id): Phoenix's notice bar (core/notice.cpp). account: the user id
// (a text, "0" when it isn't known) of the only account that may see it; without it, whichever account is up.
// Clicks come back as __cinder.noticeEvent(id, "button" | "close" | "gone" | "hidden" | "off").
// A notice's id: a whole number from 1 to 2^53-1 (core/notice_id.h). False for anything else, which names no notice.
static bool notice_id_arg(JSContext* ctx, JSValueConst v, uint64_t* id) {
    double d = 0;
    return JS_IsNumber(v) && JS_ToFloat64(ctx, &d, v) == 0 && notice_id(true, d, id);
}
bool ask_notice_first(uint64_t id, const std::function<void()>& show);   // below: Cinder's own notice is up, this one comes after it
void ask_notice_drop(uint64_t id);
JSValue n_notice_show(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    uint64_t id = 0;
    if (argc < 4 || !notice_available() || !notice_id_arg(ctx, argv[0], &id)) return JS_FALSE;
    int32_t colour = 0;
    JS_ToInt32(ctx, &colour, argv[3]);
    const bool own = argc > 4 && JS_IsString(argv[4]);
    std::function<void()> show = [id, text = arg_str(ctx, argv[1]), button = arg_str(ctx, argv[2]), colour, own,
                                  account = own ? strtoull(arg_str(ctx, argv[4]).c_str(), nullptr, 10) : 0] {
        notice_show(id, text, button, colour, own ? NoticeStay::this_account : NoticeStay::any_account, account);
    };
    if (!ask_notice_first(id, show)) show();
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
            const int mods = button == 0 || button == 2 ? ui_inject_held_mods() : 0;   // now: JS runs later
            std::string i = std::to_string(id), b = std::to_string(button), m = std::to_string(mods);
            post([i, b, m] { call_cinder("uiClick", {i, b, m}); });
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
// A stale chat returns null, not the unsupported-build clipboard fallback.
// appendDraftText(text, channel?): adds text at the end of the open message box; false when this build can't.
JSValue n_append_draft_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !ui_inject_can_write_draft()) return JS_FALSE;
    const auto channel = argc > 1 ? arg_str(ctx, argv[1]) : "";
    return ui_inject_append_draft(arg_str(ctx, argv[0]), channel) ? JS_TRUE : JS_NULL;
}
// replaceDraftText(expected, text, channel?): replaces the open message box's text with `text`, if it still
// holds `expected` when the next frame applies it; false when this build can't write the box.
JSValue n_replace_draft_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2 || !ui_inject_can_write_draft()) return JS_FALSE;
    const auto channel = argc > 2 ? arg_str(ctx, argv[2]) : "";
    return ui_inject_replace_draft(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]), channel) ? JS_TRUE : JS_NULL;
}
// messageTopSlot(): elements above a message's text draw on this build (ui/message_top.cpp on
// Windows, platform/mac/message_top_mac.cpp on macOS; set once one has been drawn).
// MessageAccessories puts { top: true } accessories there.
std::atomic<bool> g_message_top{false};
JSValue n_message_top_slot(JSContext*, JSValueConst, int, JSValueConst*) { return g_message_top ? JS_TRUE : JS_FALSE; }
// drawnMessages() -> the ids of the messages that Discord drew last, the newest drawn first (core/drawn_messages.h). From the
// first call on, Cinder.messagesDrawn() says when there are others.
std::atomic<bool> g_drawn_wanted{false};
JSValue n_drawn_messages(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    g_drawn_wanted = true;
    JSValue out = JS_NewArray(ctx);
    uint32_t i = 0;
    for (uint64_t id : g_drawn_messages.last()) JS_SetPropertyUint32(ctx, out, i++, JS_NewString(ctx, std::to_string(id).c_str()));
    return out;
}
#ifdef _WIN32
// messagePopoverWant(on?) -> whether the hover bar of messages takes plugins' buttons on this build
// (ui/message_popover.cpp). on: whether a plugin has one; while it is, Cinder.messagePopoverShown(id) and
// messagePopoverGone(id) say which messages have the bar. Only where there is such a hook (Windows for now).
JSValue n_message_popover_want(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc > 0 && !JS_IsUndefined(argv[0])) message_popover_want(JS_ToBool(ctx, argv[0]) > 0);
    return message_popover_on() ? JS_TRUE : JS_FALSE;
}
#endif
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
// only for now: on Linux the hook is there for a theme's login page, and plugins' overrides aren't tried yet).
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
// serverMenus(): whether plugins can add to the menu of a server here (ui/nav_menus.cpp; not on macOS yet). On Linux
// once its hook is in.
JSValue n_server_menus(JSContext* ctx, JSValueConst, int, JSValueConst*) {
#ifdef _WIN32
    (void)ctx;
    return JS_TRUE;
#elif defined(__linux__)
    return JS_NewBool(ctx, nav_menus_has("guild"));
#else
    (void)ctx;
    return JS_FALSE;
#endif
}
JSValue n_notice_clear(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    uint64_t id = 0;
    if (argc > 0 && notice_id_arg(ctx, argv[0], &id)) ask_notice_drop(id), notice_clear(id);   // (never 0, "the one that is up")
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
    std::string theme = argc > 5 && JS_IsString(argv[5]) ? arg_str(ctx, argv[5]) : std::string();
    std::string m = inline_icon_marker_tip(arg_str(ctx, argv[0]), arg_str(ctx, argv[1]), rgba, (float)size, tip, theme);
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
    std::string frame = json_for_phoenix(arg_str(ctx, argv[0]));
    if (!token_guard::dispatch_ok(frame)) {
        vp_log("js: an event a plugin made up was refused (no dispatch, or one that starts a connection)");
        return JS_FALSE;
    }
    gateway_inject(std::move(frame));
    return JS_TRUE;
}
// copy(text, id): whether text is on the clipboard now, or null where that takes a moment (Linux):
// then __cinder.copyDone(id, "1" or "", why) follows on the JS thread.
JSValue n_copy(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    std::string id = argc > 1 ? arg_str(ctx, argv[1]) : "";
    struct Copy { std::mutex mu; bool returned = false, answered = false, ok = false; };
    auto c = std::make_shared<Copy>();
    plat::clipboard_copy(arg_str(ctx, argv[0]), [c, id](bool ok, std::string why) {
        std::lock_guard<std::mutex> lk(c->mu);
        c->ok = ok;
        c->answered = true;
        if (c->returned) post([id, ok, why = std::move(why)] { call_cinder("copyDone", {id, ok ? "1" : "", why}); });
    });
    std::lock_guard<std::mutex> lk(c->mu);
    c->returned = true;
    return c->answered ? JS_NewBool(ctx, c->ok) : JS_NULL;
}
// DataStore: one JSON file, read once at startup and rewritten (atomically) on change.
JSValue n_data_load(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    std::string s;
    std::filesystem::path path = g_user_dir.parent_path() / "datastore.json";
    if (!cinder_file_pending(path, s) && !read_file(path, s)) {
        std::error_code ec;
        if (!std::filesystem::exists(path, ec) && !ec) return JS_NULL;   // none yet
        return JS_ThrowPlainError(ctx, "datastore.json exists but cannot be read");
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
        unsaved::refuse_data();   // (@api/DataStore.js saves nothing now)
        return JS_FALSE;
    }
    vp_log("js: datastore.json could not be read, kept as %s", name.c_str());
    return JS_NewStringLen(ctx, name.data(), name.size());
}
// Work for the disk that JavaScript waits for: work runs on a thread of its own, without the JS lock (menus, clicks and
// the gateway wait for that one), and then __cinder.settingsDone(id, its answer) on the JS thread. "": it failed.
JSValue settings_job(JSContext* ctx, int argc, JSValueConst* argv, std::function<std::string()> work) {
    if (argc < 1) return JS_FALSE;
    plat::start_thread(512 << 10, [id = arg_str(ctx, argv[0]), work = std::move(work)] {
        std::string answer;
        cinder_no_throw("settings: a copy", [&] { answer = work(); });
        post([id, answer] { call_cinder("settingsDone", {id, answer}); });
    });
    return JS_TRUE;
}
std::string settings_backup() {
    const std::filesystem::path dir = g_user_dir.parent_path();
    json now;
    if (!cinder_settings_export(now)) {
        vp_log("settings: no copy made, settings.json could not be saved or read");
        return "";
    }
    std::string copy;
    const std::string out = now.dump(4);
    const auto secs = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    std::filesystem::path file;
    std::error_code ec;
    for (int i = 0; i < 100; i++) {   // never over a copy made before
        file = dir / ("cinder-settings-before-import-" + std::to_string(secs) + (i ? "-" + std::to_string(i) : "") + ".json");
        if (!std::filesystem::exists(file, ec)) break;
    }
    if (ec || std::filesystem::exists(file, ec) || !plat::write_file_atomic(file, out) || !plat::read_file(file, copy) || copy != out) {
        vp_log("settings: the copy could not be written");
        return "";
    }
    vp_log("settings: copied before an import");
    return ustr(file);
}
// settingsBackup(id): the settings as they are now, in a new file next to settings.json, in the form
// Import Settings takes back. The answer: the file's path once it was read back whole.
JSValue n_settings_backup(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return settings_job(ctx, argc, argv, settings_backup);
}
// settingsFlush(id): writes the changes made so far into settings.json now. The answer: "1".
JSValue n_settings_flush(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return settings_job(ctx, argc, argv, [] { return std::string(cinder_settings_flush() ? "1" : ""); });
}
// settingsImport(id, text): a Cinder backup takes the place of all settings. The answer: "1".
JSValue n_settings_import(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2) return JS_FALSE;
    return settings_job(ctx, argc, argv, [text = arg_str(ctx, argv[1])] {
        const bool ok = cinder_settings_import(json_file(text));
        if (ok) cinder_refresh_decorations();
        vp_log("settings: a backup was %s", ok ? "imported" : "not imported");
        return std::string(ok ? "1" : "");
    });
}
#ifdef __linux__
static std::vector<other_client::Found> other_clients() {
    const char *home = getenv("HOME"), *config = getenv("XDG_CONFIG_HOME");
    return other_client::find(home ? home : "", config ? config : "", kVencordFileMax);
}
#endif
// otherSettings(id): which of Vencord, Vesktop and Equibop have a settings file here, the one changed last first, one name
// on each line. None of the files is opened. Only Linux looks: elsewhere this is false, and nothing answers.
JSValue n_other_settings(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
#ifdef __linux__
    return settings_job(ctx, argc, argv, [] {
        std::string names;
        for (const auto& f : other_clients())
            if (("\n" + names).find("\n" + f.app + "\n") == std::string::npos) names += f.app + "\n";
        return names;
    });
#else
    return JS_FALSE;
#endif
}
// otherSettingsRead(id, app): the text of that one's settings file. After a click only.
JSValue n_other_settings_read(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
#ifdef __linux__
    if (argc < 2) return JS_FALSE;
    return settings_job(ctx, argc, argv, [app = arg_str(ctx, argv[1])] {
        std::string text;
        for (const auto& f : other_clients()) if (f.app == app) {
            if (!other_client::read(f.path, kVencordFileMax, text)) vp_log("import: the settings of %s could not be read", f.app.c_str());
            break;
        }
        return text;
    });
#else
    return JS_FALSE;
#endif
}
// settingsOpen(id, page): Discord's User Settings on one of Cinder's pages ("0" Cinder, "1" Plugins, "2" Themes). The
// answer: "1" once that page is on the screen. Linux only, like the two above.
JSValue n_settings_open(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
#ifdef __linux__
    if (argc < 2) return JS_FALSE;
    const std::string page = arg_str(ctx, argv[1]);
    if (page.size() != 1 || page[0] < '0' || page[0] > '2') return JS_FALSE;
    return settings_job(ctx, argc, argv, [page = page[0] - '0'] { return std::string(settings_entry_open(page) ? "1" : ""); });
#else
    return JS_FALSE;
#endif
}
// Not written here: this runs under the JS lock, which menus, clicks and the gateway wait for. When the file can't be
// written, core/file_writer.cpp says so and goes on trying.
JSValue n_data_save(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_FALSE;
    cinder_file_put(g_user_dir.parent_path() / "datastore.json", arg_str(ctx, argv[0]));
    return JS_TRUE;
}
// notify(title, body, id): a system notification; clicking it calls __cinder.notificationClick(id). An
// empty id: a click does nothing.
JSValue n_notify(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_FALSE;
    std::string title = arg_str(ctx, argv[0]), body = arg_str(ctx, argv[1]);
    std::string id = arg_str(ctx, argv[2]);
    std::function<void()> on_click;
    if (!id.empty()) on_click = [id] { post([id] { call_cinder("notificationClick", {id}); }); };
    cinder_notify(title, body, std::move(on_click));
    return JS_TRUE;
}

// fetch(id, method, url, headersJson, body): runs on a worker thread, then calls
// __cinder.fetchDone(id, status, error, headers, body) on the JS thread.
// Bytes of an ArrayBuffer or typed array (a Uint8Array...), else the value as UTF-8 text.
std::string arg_bytes(JSContext* ctx, JSValueConst v) {
    std::string out;
    return js_with_bytes(ctx, v, [&](const char* p, size_t n) { out.assign(p, n); }) ? out : arg_str(ctx, v);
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
    const uint64_t id = strtoull(argc > 0 ? arg_str(ctx, argv[0]).c_str() : "", nullptr, 10);
    if (g_open_guild.exchange(id) != id) role_colors_guild_open();
    if (theme_pages::server_open(id != 0)) native_page_request_redraw();
    return JS_UNDEFINED;
}

// __native.requestRedraw(): asks Phoenix's windows to draw again (after data plugins show changed).
JSValue n_request_redraw(JSContext*, JSValueConst, int, JSValueConst*) {
    native_page_request_redraw();
    return JS_UNDEFINED;
}

// __native.channelNamesChanged(): what plugins show in the server's channel list changed (channelListName).
JSValue n_channel_names_changed(JSContext*, JSValueConst, int, JSValueConst*) {
#ifdef _WIN32
    if (channel_list_changed()) return JS_UNDEFINED;
#endif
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

// __native.decorationsChanged(canWait): what decorators show changed (e.g. a presence, for
// PlatformIndicators). The native caches of decorator answers (message headers, member and DM rows)
// drop what they hold, and Phoenix's windows draw again, so rows update without a hover or click.
// canWait (presences): an idle Phoenix on Linux isn't woken for each of them, only every few seconds.
// Not when no row has ever asked for a decoration: on a build without those hooks (Linux) presences,
// which come several times a second in a big server, would redraw everything for nothing.
std::atomic<uint32_t> g_deco_gen{1};
std::atomic<bool> g_deco_asked{false};
JSValue n_decorations_changed(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    cinder_refresh_decorations(argc > 0 && JS_ToBool(ctx, argv[0]) > 0);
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
// before hostInfo. "off": what this version of Discord broke (core/broken.h), only when there is something. "safe": plugins and themes are off for this start (core/safe_mode.h), "asked" or "crashed".
// "states": what the installs came to (core/features.h), once they ran.
// "clientVersion": the version of the Phoenix it runs in (core/phoenix_version.h), only when it is known. Nothing about the account or the user is in it.
// __native.composerAtEnter(): whether this core stops a message at Enter (ui/composer.cpp's hook is
// in): js/cinder.js's feature "message.cancel".
std::atomic<bool> g_composer_at_enter{false};
JSValue n_composer_at_enter(JSContext*, JSValueConst, int, JSValueConst*) {
    return g_composer_at_enter.load() ? JS_TRUE : JS_FALSE;
}

std::string host_info() {   // any thread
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
#ifdef __linux__   // there the symbol map's name for the build doesn't say the version
    static const std::string version = phoenix_folder_version();
#else
    const std::string version = phoenix_version(cinder_build(), "");
#endif
    if (!version.empty()) s += ", \"clientVersion\": \"" + version + "\"";
    const BrokenList& off = cinder_broken();
    if (!off.plugins.empty() || !off.features.empty()) s += ", \"off\": " + json{{"plugins", off.plugins}, {"features", off.features}}.dump();
    if (const auto features = cinder_features::states(); !features.empty()) {
        json states = json::object();
        for (const auto& [id, f] : features) states[id] = f.state;
        s += ", \"states\": " + states.dump();
    }
    if (cinder_safe_start()) s += cinder_safe_mode() == SafeMode::Crashed ? ", \"safe\": \"crashed\"" : ", \"safe\": \"asked\"";
#if defined(_M_ARM64)
    // Windows ARM64: Phoenix's hooks come one part at a time (platform/win_arm64, CINDER_ARM64_HOOKS).
    // "hookFeatures" says which of the features that need a hook into Phoenix run here (js/cinder.js
    // takes a false one as "no"), so a plugin that needs one, above all one that protects something,
    // shows as not available instead of looking as if it worked.
    const bool ev = gateway_arm64_events_on(), req = http_arm64_request_on(), res = http_arm64_response_on();
    json hooks = {{"gateway.events", ev}, {"gateway.rewrite", ev}, {"gateway.send", gateway_arm64_send_on()},
                  {"gateway.inject", gateway_arm64_inject_on()}, {"http.request", req}, {"http.response", res},
                  {"http.block", res}, {"http.url", false}, {"message.send", req}, {"message.cancel", false},
                  {"composer.refuse", false}, {"commands", false}, {"rest", rest_arm64_on()}};
    s += ", \"hookFeatures\": " + hooks.dump();
#endif
    return s + "}";
}
JSValue n_host_info(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    const std::string s = host_info();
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

// __native.keyWant(vk, mods, on): count a plugin keybind in or out (core/links.cpp swallows it).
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

// saveFile(id, title, name, bytes): the system's "Save" dialog, then __cinder.fileSaved(id, "1" or "", error).
JSValue n_save_file(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 4) return JS_UNDEFINED;
    std::string name = arg_str(ctx, argv[2]);
    name = name.substr(name.find_last_of("/\\") + 1);   // (npos + 1 is 0)
    plat::save_file(arg_str(ctx, argv[1]), name, arg_bytes(ctx, argv[3]), [id = arg_str(ctx, argv[0])](bool saved, std::string error) {
        vp_log("saveFile: dialog closed (%s%s%s)", saved ? "saved" : "not saved", error.empty() ? "" : ", ", error.c_str());
        post([id, saved, error] { call_cinder("fileSaved", {id, saved ? "1" : "", error}); });
    });
    return JS_UNDEFINED;
}

// pluginData(what, plugin, name, bytes): the files a plugin keeps for itself (core/plugin_data.h).
// "read": an ArrayBuffer or null. "remove": whether. "list": [[name, size]] as JSON.
// "write" (with an id after the bytes): on a thread, it waits for the disk; then __cinder.dataWritten(id, "" or why not).
JSValue n_plugin_data(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 2 || g_user_dir.empty()) return JS_NULL;
    const std::string what = arg_str(ctx, argv[0]), name = argc > 2 ? arg_str(ctx, argv[2]) : "";
    const std::filesystem::path own = plugin_data::folder(g_user_dir.parent_path(), arg_str(ctx, argv[1]));
    if (what == "read") {
        std::string bytes;
        return plugin_data::read(own, name, bytes) ? JS_NewArrayBufferCopy(ctx, (const uint8_t*)bytes.data(), bytes.size()) : JS_NULL;
    }
    if (what == "remove") return JS_NewBool(ctx, plugin_data::remove(own, name));
    if (what == "write") {
        if (argc < 5) return JS_FALSE;
        plat::start_thread(256 << 10, [own, name, bytes = arg_bytes(ctx, argv[3]), id = arg_str(ctx, argv[4])] {
            std::string said = "the file could not be written";
            cinder_no_throw("pluginData", [&] { said = plugin_data::write(own, name, bytes, [](const std::filesystem::path& p, const std::string& s) { return plat::write_file_atomic(p, s); }); });
            post([id, said] { call_cinder("dataWritten", {id, said}); });
        });
        return JS_TRUE;
    }
    const std::string said = json(plugin_data::list(own)).dump();
    return JS_NewStringLen(ctx, said.data(), said.size());
}

JSValue n_user_plugin_questions(JSContext*, JSValueConst, int, JSValueConst*);   // below, with the plugins
JSValue n_user_plugin_answer(JSContext*, JSValueConst, int, JSValueConst*);
JSValue n_user_plugin_cut(JSContext*, JSValueConst, int, JSValueConst*);
JSValue n_user_plugin_fetch(JSContext*, JSValueConst, int, JSValueConst*);
JSValue n_user_plugin_pick(JSContext*, JSValueConst, int, JSValueConst*);
JSValue n_user_plugin_text(JSContext*, JSValueConst, int, JSValueConst*);
JSValue n_user_plugin_review(JSContext*, JSValueConst, int, JSValueConst*);
void install_native() {
    JSValue global = JS_GetGlobalObject(g_ctx);
    JSValue n = JS_NewObject(g_ctx);
    struct { const char* name; JSCFunction* fn; int len; } fns[] = {
        {"log", n_log, 2}, {"now", n_now, 0}, {"pointerInside", n_pointer_inside, 0}, {"largeText", n_large_text, 0}, {"contextMenuOpen", n_context_menu_open, 1}, {"wake", n_wake, 0}, {"utf8Text", n_utf8_text, 1},
        {"settingGet", n_setting_get, 2}, {"pluginSettings", n_plugin_settings, 1}, {"settingSet", n_setting_set, 3}, {"pluginEnabled", n_plugin_enabled, 2},
        {"inject", n_inject, 1}, {"copy", n_copy, 1}, {"openUrl", n_open_url, 1}, {"navigate", n_navigate, 2}, {"messageClicksOn", n_message_clicks_on, 0}, {"dropKeyCommands", n_drop_key_commands, 0}, {"requestRedraw", n_request_redraw, 0}, {"channelNamesChanged", n_channel_names_changed, 0}, {"revealSpoilers", n_reveal_spoilers, 1}, {"guildOpen", n_guild_open, 1}, {"decorationsChanged", n_decorations_changed, 0}, {"decodeImage", n_decode_image, 1}, {"fluxWant", n_flux_want, 1}, {"gatewayWant", n_gateway_want, 1}, {"fluxUnwant", n_flux_unwant, 1}, {"gatewayUnwant", n_gateway_unwant, 1},
        {"dataLoad", n_data_load, 0}, {"dataSave", n_data_save, 1}, {"notify", n_notify, 3}, {"fetch", n_fetch, 6}, {"rest", n_rest, 5}, {"changesHeld", n_changes_held, 0}, {"accountConnected", n_account_connected, 1}, {"runJobs", n_run_jobs, 0}, {"waitIO", n_wait_io, 1}, {"httpFallback", n_http_fallback, 1}, {"httpGuarded", n_http_guarded, 1}, {"commandNames", n_command_names, 1}, {"keyPressedWithin", n_key_pressed_within, 2}, {"keyWant", n_key_want, 3}, {"openFile", n_open_file, 2}, {"saveFile", n_save_file, 4}, {"pluginData", n_plugin_data, 4},
        {"nativeHelpers", n_native_helpers, 1}, {"nativeCall", n_native_call, 3}, {"toast", n_toast, 2}, {"themeTokens", n_theme_tokens, 0}, {"themeColor", n_theme_color, 1}, {"themePluginColors", n_theme_plugin_colors, 2}, {"iconMarker", n_icon_marker, 6}, {"imageMarker", n_image_marker, 5}, {"imageReady", n_image_ready, 4}, {"appFocused", n_app_focused, 0}, {"notifLogAdd", n_notif_log_add, 2}, {"notifLogGet", n_notif_log_get, 0}, {"noticeShow", n_notice_show, 4}, {"noticeClear", n_notice_clear, 1}, {"uiSet", n_ui_set, 2}, {"optionState", n_option_state, 2}, {"draftText", n_draft_text, 0}, {"appendDraftText", n_append_draft_text, 1}, {"replaceDraftText", n_replace_draft_text, 2}, {"modalOpen", n_modal_open, 1}, {"modalClose", n_modal_close, 1},
        {"messageTopSlot", n_message_top_slot, 0},
        {"drawnMessages", n_drawn_messages, 0},
#ifdef _WIN32
        {"messagePopoverWant", n_message_popover_want, 1},
#endif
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
        {"settingsBackup", n_settings_backup, 1},
        {"settingsFlush", n_settings_flush, 1},
        {"settingsImport", n_settings_import, 2},
        {"settingsOpen", n_settings_open, 2},
        {"otherSettings", n_other_settings, 1},
        {"otherSettingsRead", n_other_settings_read, 2},
        {"settingsGen", n_settings_gen, 0},
        {"userPluginCut", n_user_plugin_cut, 2}, {"userPluginFetch", n_user_plugin_fetch, 2}, {"userPluginPick", n_user_plugin_pick, 1}, {"userPluginText", n_user_plugin_text, 2}, {"userPluginReview", n_user_plugin_review, 0},
        {"hostInfo", n_host_info, 0}, {"composerAtEnter", n_composer_at_enter, 0},
        {"updateInfo", cinder_n_update_info, 0}, {"updateRequest", cinder_n_update_request, 1}, {"updateSetMode", cinder_n_update_set_mode, 1}, {"updateQuit", cinder_n_update_quit, 0},
        {"discordRequest", cinder_n_discord_request, 1}, {"discordQuit", cinder_n_discord_quit, 0},
    };
    for (auto& f : fns) JS_SetPropertyStr(g_ctx, n, f.name, js_native(g_ctx, f.fn, f.name, f.len));
    JS_SetPropertyStr(g_ctx, global, "__native", n);
    JS_FreeValue(g_ctx, global);
}

// ---- modules ------------------------------------------------------------------------------------
// Names: "@utils/types" -> embedded js/@utils/types.js; "./x" relative to the importer;
// "user:<abs path>" for user plugin files. The engine never has that one: it gets the name in core/user_modules.h.
UserModules g_user_modules;

// The files of the user plugins that may run, as they were when they were compared with what the user
// allowed (core/user_plugins.h), TypeScript and JSX translated. A user module comes from here only, never from the disk.
std::map<std::string, std::string> g_user_files;

// "cinder/native" is another module for every plugin, one that knows which plugin's files it is for. For a user plugin it has a
// path of its own ("<folder>/<plugin><this>"), so the engine doesn't learn the plugin's name. For Cinder's own: "<this><plugin>".
constexpr const char* kNativeOf = "\x02native";
constexpr const char* kOurNativeOf = "js/cinder/native of ";
constexpr const char* kStyleSheet = "js/cinder/styleSheet.js";   // instead of a plugin's .css file
// The name of the plugin's file or folder: "<root>/pet/ui/a.ts" and "<root>\x01" "3/pet/index.ts" are pet's.
size_t end_of_item(const std::string& path) {
    const size_t at = path.find('/', g_user_modules.root().size());
    return at == std::string::npos ? path.size() : std::min(path.find('/', at + 1), path.size());
}
std::string item_name(const std::string& path) {
    const std::string whole = path.substr(0, end_of_item(path));
    return whole.substr(whole.rfind('/') + 1);
}

char* module_normalize(JSContext* ctx, const char* base, const char* name, void*) {
    std::string n = name, b = base ? base : "";
    if (const std::string* p = g_user_modules.path(b)) b = "user:" + *p;
    std::string out;
    if (n == "cinder/native" && b.rfind("user:", 0) == 0) out = b.substr(0, 5 + end_of_item(b.substr(5))) + kNativeOf;
    else if (n == "cinder/native" && b.rfind("plugins/", 0) == 0) out = kOurNativeOf + b.substr(8, b.find('/', 8) - 8);
    else if (n.rfind("@", 0) == 0 || n.rfind("cinder", 0) == 0) {
        out = "js/" + n;
        if (out.size() < 3 || out.compare(out.size() - 3, 3, ".js") != 0) out += ".js";
    } else if (userplugins::relative(n)) {
        std::string p = b.substr(0, b.find_last_of('/') + 1) + n;
        if (p.rfind("user:", 0) == 0) {
            p = userplugins::neighbour(b.substr(5, b.find_last_of('/') - 4), n);
            const std::string file = userplugins::resolve(p, [](const std::string& f) { return g_user_files.count(f) > 0; });
            out = file.empty() && userplugins::style_sheet(n) ? kStyleSheet : "user:" + (file.empty() ? p : file);
        } else out = userplugins::collapse(userplugins::ending_of(p) == ".js" ? p : p + ".js");
    } else {
        out = n;
    }
    // One of the user's names a library, or something with a name like a module of Cinder's that Cinder doesn't have.
    if (std::string text; b.rfind("user:", 0) == 0 && out.rfind("user:", 0) != 0 && (out == n || !source_of(out, text))) {
        const std::string own = g_user_modules.own_folder(b.substr(5));
        const std::string file = userplugins::library(own, n, [](const std::string& f) { return g_user_files.count(f) > 0; });
        if (file.empty() && n == "electron") out = "js/cinder/electron.js";
        else if (file.empty() && userplugins::style_sheet(n)) out = kStyleSheet;
        else if (file.empty()) {
            if (out != n) JS_ThrowReferenceError(ctx, "Cinder has no module '%s'", name);
            else JS_ThrowReferenceError(ctx, "%s", userplugins::library_missing(own, n).c_str());
            return nullptr;
        } else out = "user:" + file;
    }
    if (out.rfind("user:", 0) == 0) out = g_user_modules.name(out.substr(5));
    char* r = (char*)js_malloc(ctx, out.size() + 1);
    memcpy(r, out.c_str(), out.size() + 1);
    return r;
}

JSModuleDef* compile_module(JSContext* ctx, const std::string& name, const std::string& src) {
    JSValue v = JS_Eval(ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(v)) return nullptr;
    JSModuleDef* m = (JSModuleDef*)JS_VALUE_GET_PTR(v);
    JS_FreeValue(ctx, v);
    return m;
}

JSModuleDef* module_loader(JSContext* ctx, const char* name, void*) {
    std::string n = name, src;
    const std::string* p = g_user_modules.path(n);
    const bool own = p && p->size() > strlen(kNativeOf) && p->compare(p->size() - strlen(kNativeOf), std::string::npos, kNativeOf) == 0;
    if (own || n.rfind(kOurNativeOf, 0) == 0) {
        const std::string key = own ? item_name(p->substr(0, p->size() - strlen(kNativeOf))) : n.substr(strlen(kOurNativeOf));
        const std::string mark = "\"this plugin\"";
        if (!source_of("js/cinder/native.js", src) || src.find(mark) == std::string::npos) {
            JS_ThrowReferenceError(ctx, "Cinder has no module 'cinder/native'");
            return nullptr;
        }
        src.replace(src.find(mark), mark.size(), json(key).dump(-1, ' ', true, json::error_handler_t::replace));
    } else if (p) {
        auto it = g_user_files.find(*p);
        if (it == g_user_files.end()) {   // (name: the engine's, without the path)
            JS_ThrowReferenceError(ctx, "cannot read module %s (a user plugin can import files it names in quotes, as \"./x\")", name);
            return nullptr;
        }
        src = it->second;
    } else if (!source_of(n, src)) {
        JS_ThrowReferenceError(ctx, "Cinder has no module '%s'", name);
        return nullptr;
    }
    return compile_module(ctx, n, src);
}

// What the pending exception says, for the page of the user's own plugin and never for the log: the file, the line and
// the error's own words. The exception stays pending.
std::string user_error() {
    JSValue e = JS_GetException(g_ctx);
    const JsDeadline deadline = g_deadline;   // as log_exception
    const bool interrupted = g_interrupted;
    g_deadline = JsDeadline::in(50);
    auto field = [&](const char* key) {
        JSValue v = JS_IsObject(e) ? JS_GetPropertyStr(g_ctx, e, key) : JS_UNDEFINED;
        std::string out;
        if (JS_IsException(v)) JS_FreeValue(g_ctx, JS_GetException(g_ctx));
        else if (JS_IsString(v)) out = arg_str(g_ctx, v);
        JS_FreeValue(g_ctx, v);
        return out;
    };
    const std::string message = field("message"), stack = field("stack");
    g_deadline = deadline;
    g_interrupted = interrupted;
    JS_Throw(g_ctx, e);
    std::string where;
    for (size_t at = 0; where.empty() && (at = stack.find("user plugin ", at)) != std::string::npos; at++) {
        const size_t colon = stack.find(':', at);
        if (colon == std::string::npos) break;
        const std::string name = stack.substr(at, colon - at);
        if (g_user_modules.path(name)) where = g_user_modules.readable(name) + ", line " + std::to_string(atoi(stack.c_str() + colon + 1)) + ": ";
    }
    return where + (message.empty() ? "it stopped with an error" : g_user_modules.readable(message));
}

// Evaluates a plugin's entry module; definePlugin() inside registers it with __cinder. The caller holds
// the JS lock. False too once a fault has stopped JS. problem: what went wrong with one of the user's.
bool eval_entry(const std::string& name, const std::string& src, std::string* problem = nullptr, bool* pending = nullptr) {
    if (g_mu.dead()) return false;
    JSValue v = js_inside(g_mu, [&] { return JS_Eval(g_ctx, src.c_str(), src.size(), name.c_str(), JS_EVAL_TYPE_MODULE); });
    if (JS_IsException(v)) {
        if (problem) *problem = user_error();
        log_exception(name.c_str(), true);
        return false;
    }
    run_jobs(false);
    forget_rejection(v);   // a module that failed to load is logged below, under its name
    report_rejections();
    bool ok = true;
    if (JS_PromiseState(g_ctx, v) == JS_PROMISE_REJECTED) {
        JSValue r = JS_PromiseResult(g_ctx, v);
        JS_Throw(g_ctx, r);
        if (problem) *problem = user_error();
        log_exception(name.c_str(), true);
        ok = false;
    }
    // A top-level await on something that is not ready yet (a timer, a request) leaves the module
    // pending: what comes after the await has not run. (pending: the caller says what that means.)
    if (ok && pending && JS_PromiseState(g_ctx, v) == JS_PROMISE_PENDING) *pending = true;
    JS_FreeValue(g_ctx, v);
    return ok;
}

// ---- registry glue -------------------------------------------------------------------------------
const char* keep(const std::string& s) { return cinder_plugin_text(s); }

struct JsPlugin {
    std::string name;
    bool def = false, required = false, protects = false;
    std::vector<std::string> menus, flux, gateway;
    bool loaded = true;   // false: a user plugin whose code has not run (userplugins::Loader); under g_flux_mu
};
std::deque<JsPlugin> g_js_plugins;   // only grows (a plugin that is gone is not loaded and wants nothing)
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
                if (p.loaded && (p.required || cinder_plugin_enabled(p.name.c_str(), p.def))) return true;
                break;
            }
    return false;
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

void user_questions_changed();   // below
// ---- user plugins (core/user_plugins.h) ------------------------------------------------------------
std::filesystem::path user_record_path() { return g_user_dir.parent_path() / "user-plugins.json"; }
// Which of them started in the last 30 seconds (userplugins::suspects). Gone when Discord closes as usual, so one that is there
// at the start means that Discord crashed. A fault that the JS lock caught counts as one too.
std::filesystem::path user_running_path() { return g_user_dir.parent_path() / "user-plugins-running.json"; }
std::mutex g_note_mu;
bool g_note_there = false, g_note_over = false;   // over: Discord quits, a plugin that starts now writes no new one
void note_at_exit() {
    std::error_code ec;
    for (int i = 0; !g_note_mu.try_lock(); i++) {   // (never for good: Windows may have ended the thread that has it)
        if (i == 200) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    std::lock_guard<std::mutex> lk(g_note_mu, std::adopt_lock);
    g_note_over = true;
    if (g_note_there && !g_mu.dead()) std::filesystem::remove(user_running_path(), ec);
}
// Written straight into the file: it has to survive a crash of Discord, not of the computer, and a start waits for it.
bool write_running(const std::string& text) {
    std::error_code ec;
    std::lock_guard<std::mutex> lk(g_note_mu);
    if (g_note_over) return false;
    if (text.empty()) {
        std::filesystem::remove(user_running_path(), ec);
        // Keep a last chance at orderly exit when the marker was briefly busy.
        if (!ec) {
            g_note_there = false;
            plugin_start_notes().script(false);
        }
        return !ec;
    }
    static const bool asked = atexit(note_at_exit) == 0;
    if (!asked) return false;   // Discord is quitting at this moment: nothing would take the note away
    plugin_start_notes().script(true);
    g_note_there = true;
    std::ofstream f(user_running_path(), std::ios::binary | std::ios::trunc);
    f << text;
    f.close();
    return !f.fail();
}

// There while plugins load: its engine is started for the first TypeScript file, and gone with it.
std::unique_ptr<translate::Translator> g_translator;
std::unique_ptr<translate::Translator> new_translator() {
    std::string script;
    source_of("translator.js", script);
    return std::make_unique<translate::Translator>(std::move(script), plat::start_thread);
}
// Files translated ahead of their plugin's turn (translate_ahead), by path: the source and what came of it.
std::map<std::string, std::pair<std::string, translate::Result>> g_translated;
// Cinder's own plugins as files, for whoever replaces one of them in whole or in part.
userplugins::PluginSources& plugin_sources() {
    static userplugins::PluginSources& all = *new userplugins::PluginSources(cinder_js_files);
    return all;
}
// The plugin's files into g_user_files. Only what the user allowed gets here (userplugins::Loader).
bool take_user_files(const userplugins::Plugin& p, std::string& problem) {
    std::unique_ptr<translate::Translator> own;
    if (!g_translator) own = new_translator();
    translate::Translator& t = own ? *own : *g_translator;
    std::map<std::string, std::string> files;
    if (p.entry.find('\x01') != std::string::npos) g_user_modules.later(p.entry, p.number);
    for (const auto& [path, src] : p.files) {
        if (g_user_files.count(path)) continue;   // another plugin's too
        if (translate::ending(path).empty()) { files.emplace(path, src); continue; }
        const auto ahead = g_translated.find(path);
        translate::Result r = ahead != g_translated.end() && ahead->second.first == src ? std::move(ahead->second.second) : t.file(src, path);
        const std::string name = g_user_modules.name(path);
        if (r.ok) { files.emplace(path, std::move(r.code)); continue; }
        problem = g_user_modules.readable(name) + (r.line ? ", line " + std::to_string(r.line) : "") + ": " + r.error;
        vp_log("js: %s can't be translated, line %d", name.c_str(), r.line);   // (what is wrong can quote the code)
        return false;
    }
    g_user_files.merge(files);
    return true;
}

// The JS thread has something to do for the plugins folder (user_plugins_turn).
std::atomic<bool> g_user_work{false};
// A stop can arrive while a change is being translated. Defer that step
// until the JS thread has applied the queued decisions in click order.
std::atomic<unsigned> g_live_stops{0};
void user_plugins_work() {
    g_user_work = true;
    { std::lock_guard<std::mutex> lk(jsq().mu); jsq().wake = true; }
    jsq().cv.notify_one();
}

userplugins::Host user_plugin_host() {
    userplugins::Host h;
    h.run = [](const userplugins::Plugin& p, json& about, std::string& problem) {
        if (!take_user_files(p, problem)) return false;
        JsScope one(3000);
        // A module may read its helpers before definePlugin. Identify the literal names it declares.
        json declared = json::array();
        if (!p.native.empty()) {
            for (const auto& file : p.files)
                for (const auto& plugin : userplugins::written_plugins(file.second)) declared.push_back(plugin.name);
        }
        call_cinder("beginUser", {json(p.replaces).dump(-1, ' ', false, json::error_handler_t::replace),
                                   json(p.before).dump(-1, ' ', false, json::error_handler_t::replace),
                                   declared.dump(-1, ' ', false, json::error_handler_t::replace)});
        // native.ts first, so that index.tsx finds its functions.
        const std::string start = p.native.substr(0, p.native.rfind('/') + 1) + "\x02start";
        bool ok = p.native.empty() || eval_entry(g_user_modules.name(start), "import * as native from \"./native\"; __cinder.userNative(native);", &problem);
        bool waiting = false;
        ok = ok && eval_entry(g_user_modules.name(p.entry), g_user_files.at(p.entry), &problem, &waiting);
        about = json::parse(json_from_js(call_cinder("endUser", {ok ? "1" : "", waiting ? "1" : ""})), nullptr, false);
        // endUser discarded a pending load with no definitions, keeping any previously loaded version.
        if (ok && waiting && (!about.is_array() || about.empty())) {
            problem = "a top-level await is still pending before definePlugin. Call definePlugin first and wait in start().";
            return false;
        }
        return ok;
    };
    h.loaded = [](const std::string& name) {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        for (JsPlugin& p : g_js_plugins) if (p.name == name) p.loaded = true;
    };
    h.on = [](const std::string& name) { return cinder_plugin_enabled(name.c_str(), false); };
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
    h.changed = [] { user_questions_changed(); };
    h.unload = [](const std::vector<std::string>& names) {
        JsScope one(3000);
        call_cinder("removeUsers", {json(names).dump(-1, ' ', false, json::error_handler_t::replace)});
    };
    h.work = user_plugins_work;
    h.clock = [] { return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count(); };
    h.write_note = [](const std::string& s) { return !g_dev_dir.empty() || write_running(s); };
    h.now = [] { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); };
    h.dev = cinder_dev_mode;
    h.safe = cinder_safe_start();
    h.saved_on = [](const std::string& name) { return cinder_setting_bool(name.c_str(), "enabled", false); };
    h.ours = [](const std::string& name) { return plugin_sources().named(name); };
    h.helper = [](const std::string& name, const std::string& fn) {
        const auto all = cinder_native_helper_names(name);
        return std::find(all.begin(), all.end(), fn) != all.end();
    };
    return h;
}
userplugins::Loader g_user_plugins{user_plugin_host()};   // on the JS thread or, before it starts, at startup

// A plugin that is switched on while Discord runs: its files are translated without the JS lock, which a click in
// Discord's window waits for. (At the start the plugins are loaded before anything of the window's asks JavaScript.)
std::map<std::string, std::string> to_translate(const userplugins::Plugin* p) {   // under the JS lock
    std::map<std::string, std::string> files;
    if (p)
        for (const auto& [path, src] : p->files)
            if (!g_user_files.count(path) && !translate::ending(path).empty()) files.emplace(path, src);
    return files;
}
template <class Which> void translate_ahead(Which which) {   // which(): the plugin's files, or null
    std::map<std::string, std::string> files;
    {
        JsScope js(1000);
        g_translated.clear();
        files = to_translate(which());
    }
    if (files.empty()) return;
    std::map<std::string, std::pair<std::string, translate::Result>> done;
    const auto t = new_translator();
    for (auto& [path, src] : files) {
        translate::Result r = t->file(src, path);
        const bool ok = r.ok;
        done.emplace(path, std::make_pair(std::move(src), std::move(r)));
        if (!ok) break;   // the plugin won't run: the rest isn't needed
    }
    JsScope js(1000);
    g_translated.swap(done);
}

// What is in the plugins folder now. names: what the engine calls the files, at the start.
userplugins::Disk look_at_folder(const std::filesystem::path& dir, int& failed, UserModules& names) {
    userplugins::Disk d;
    std::error_code ec;
    d.folder = ustr(dir);
    d.ours = [](const std::string& folder) { return plugin_sources().in(folder); };
    userplugins::Folder in = userplugins::look_into(dir, d.folder, d.ours);
    d.parts = std::move(in.parts);
    std::vector<std::string>&files = in.files, &zips = in.zips;
    d.listed = in.listed, d.unseen = std::move(in.unseen), d.away = std::move(in.away), d.broken = std::move(in.shut), failed += in.left_out;
    userplugins::Zips all;
    if (!zips.empty()) {
        std::sort(zips.begin(), zips.end());
        for (const std::string& f : files) d.keys.push_back(f.substr(d.folder.size() + 1));
        for (const std::string& z : zips) {
            std::string bytes;
            const std::filesystem::path p = upath(d.folder + "/" + z);
            const bool ok = std::filesystem::is_regular_file(p, ec) && std::filesystem::file_size(p, ec) <= userplugins::kMaxBytes && !ec && read_file(p, bytes);
            all.add(d, z, ok, std::move(bytes));
        }
        files.clear();
        for (const std::string& key : d.keys) files.push_back(d.folder + "/" + key);
        d.keys.clear();
    }
    names.plugins(std::move(files), d.folder);   // sorts and numbers them: the log says "user plugin 3" and never a name
    for (const std::string& f : names.plugins()) d.keys.push_back(f.substr(d.folder.size() + 1));
    d.record_exists = std::filesystem::exists(user_record_path(), ec) || ec;
    if (d.record_exists) read_file(user_record_path(), d.record);
    if (g_dev_dir.empty()) {
        const auto path = user_running_path();
        const bool present = std::filesystem::exists(path, ec);
        d.note_unreadable = !!ec || (present && (!std::filesystem::is_regular_file(path, ec) || !read_file(path, d.note)));
    }
    d.ask = g_dev_dir.empty();   // whoever works on Cinder's own JavaScript changes files all the time
    d.read = [](const std::string& p, std::string& out) {
        // A plugin can write anything as a file's name. (A pipe somebody made there would hold up the start for good.)
        try { std::error_code kind; return std::filesystem::is_regular_file(upath(p), kind) && read_file(upath(p), out); } catch (const std::exception&) { return false; }
    };
    if (!all.empty()) all.into(d);
    return d;
}
void load_user_plugins(const std::filesystem::path& dir, int& loaded, int& failed) {
    const userplugins::Disk d = look_at_folder(dir, failed, g_user_modules);
    g_translator = new_translator();
    g_user_plugins.load(d, loaded, failed);
    g_translator.reset();
}

// ---- the question before a file of the user's runs (core/user_questions.h, drawn by ui/native_page.cpp) ----
userplugins::Questions g_user_questions;
std::map<std::string, std::string> g_own_protects;   // what Cinder's own plugins protect, read before any file of the user's runs
// What the plugin pages show changed on this thread, after the click that asked for it was drawn. An open modal's view is
// cached on Windows, so a new frame alone would keep showing the old state.
void refresh_plugin_pages() {
#ifdef _WIN32
    modal_refresh_change_soon();
#endif
    native_page_request_redraw();
}
void user_questions_changed() {
    if (g_user_questions.set(g_user_plugins.questions(), [](const std::string& name) {
            const auto it = g_own_protects.find(name);
            return it == g_own_protects.end() ? std::string() : it->second;
        })) refresh_plugin_pages();
}
// An update of Cinder's changed a plugin that the user changed too. Said once, and there is nothing to answer.
void updated_notice() {
    const auto names = std::exchange(g_user_plugins.updated, {});
    if (names.empty()) return;
    std::string title;
    for (size_t i = 0; i < names.size() && i < 3; i++) title += (i ? ", " : "") + plugin_notes::short_name(names[i]);
    if (names.size() > 3) title += " and " + std::to_string(names.size() - 3) + " more";
    cinder_notify(title, names.size() == 1 ? "A plugin you changed was updated. Yours is still used." : "Plugins you changed were updated. Yours are still used.", nullptr);
}
// What a plugin of the folder needs that this Cinder doesn't have (core/plugin_report.h): read when somebody asks for it, from a
// copy of the files, on a thread that ends with it. Neither the start nor the JS lock waits for that.
plugin_report::Reports& g_reports = *new plugin_report::Reports;   // (never destroyed: that thread can outlive this file's variables)
void read_reports() {
    std::string script, reader;
    source_of("translator.js", script);
    source_of("plugin_report.js", reader);   // (not in the engine that a start uses)
    script += reader;
    plat::start_thread(256 << 10, [script = std::move(script), host = host_info()] {
        // An engine for each plugin: what one does to it is no other's business.
        g_reports.work([&](const plugin_report::Plugin& p) {
            translate::Translator t(script, plat::start_thread);
            return plugin_report::read(t, p, host);
        }, [] { post(refresh_plugin_pages); });
    });
}
// The user is told that a question waits, in Discord's notice bar. One notice at a time, over none of a plugin's: those wait
// for it, and none of them takes its place.
constexpr uint64_t kAskNotice = UINT64_MAX - 1;   // (a plugin's ids end at 2^53-1)
std::mutex g_ask_mu;
bool g_ask_up = false;
std::function<void()> g_ask_next;   // the plugins' notice that waits
uint64_t g_ask_next_id = 0;
void ask_notice_turn() {
    if (g_ctx && plat::now_ms() - g_loaded_ms < 5000) return;   // (Discord isn't on the screen yet)
    updated_notice();
    bool over = false;
    {
        std::lock_guard<std::mutex> lk(g_ask_mu);
        if (g_ask_up && !(over = g_user_questions.settled())) return;
    }
    const std::string text = g_user_questions.news();
    if (text.empty()) {
        if (!over) return;
        notice_clear(kAskNotice);   // each question has its answer, or its file is gone
        std::function<void()> next;
        {
            std::lock_guard<std::mutex> lk(g_ask_mu);
            g_ask_up = false;
            next = std::exchange(g_ask_next, nullptr);
        }
        if (next) next();
        return;
    }
    if (!notice_available()) return cinder_notify("Cinder", text, nullptr);
    { std::lock_guard<std::mutex> lk(g_ask_mu); g_ask_up = true; }
    notice_show(kAskNotice, text, "", 2, NoticeStay::each_account);
}
bool ask_notice_first(uint64_t id, const std::function<void()>& show) {
    std::lock_guard<std::mutex> lk(g_ask_mu);
    if (!g_ask_up) return false;
    g_ask_next = show, g_ask_next_id = id;
    return true;
}
void ask_notice_drop(uint64_t id) {
    std::lock_guard<std::mutex> lk(g_ask_mu);
    if (g_ask_next_id == id) g_ask_next = nullptr;
}
// UI thread: the user closed it, or the bar can't be used after all.
bool ask_notice_event(uint64_t id, const std::string& what) {
    if (id != kAskNotice) return false;
    if (what == "hidden") return true;
    std::function<void()> next;
    {
        std::lock_guard<std::mutex> lk(g_ask_mu);
        g_ask_up = false;
        next = std::exchange(g_ask_next, nullptr);
    }
    if (what == "off") cinder_notify("Cinder", "A plugin in your plugins folder waits for your answer. Decide under Plugins in Cinder's settings.", nullptr);
    if (next) next();
    return true;
}

// userPluginCut(name, error): cinder.js counted too many errors of this plugin. False when it is none of the user's.
JSValue n_user_plugin_cut(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return JS_NewBool(ctx, argc >= 2 && g_user_plugins.cut(arg_str(ctx, argv[0]), arg_str(ctx, argv[1])));
}

std::atomic<uint64_t> g_folder_changed{0};   // when it last did, 0: nothing new

// ---- their C++ (core/native_plugins.h) ----
std::vector<native_plugins::Plugin> native_wants(bool ran) {
    std::vector<native_plugins::Plugin> all;
    for (const auto& u : g_user_plugins.items) {
        if (u.gone || (ran && !u.ran) || u.files.item.empty()) continue;
        native_plugins::Plugin p{u.files.item, {u.defined.begin(), u.defined.end()}, false};
        const auto same = std::find_if(all.begin(), all.end(), [&](const auto& a) { return a.key == p.key; });
        if (same == all.end()) all.push_back(std::move(p));
        else same->names.insert(same->names.end(), p.names.begin(), p.names.end());
    }
    // A folder has one shared native library. Leave it off when any of
    // the plugins sharing it is disabled, without changing their switches.
    for (auto& p : all) p.on = p.all_enabled([](const auto& name) { return cinder_plugin_enabled(name.c_str(), false); });
    return all;
}

#if defined(_M_ARM64)
// A plugin of describe() that can't run here (unusable): why, from its notes; else nullptr.
const char* arm64_off_of(const json& p) {
    std::string why;
    return arm64_reasons::off(p, why) ? keep(why) : nullptr;
}
#endif

// What describe() says about Cinder's own plugins, asked before any file of the user's runs: such a file can change the
// function, or keep it from ending (userplugins::Loader::page).
json g_own_plugins;
JSValue g_host_ready = JS_UNDEFINED;   // Cinder's own hostReady, for plugins_lack (kept for as long as Discord runs)
void describe_own_plugins() {
    JsScope one(10000);
    JSValue global = JS_GetGlobalObject(g_ctx), cinder = JS_GetPropertyStr(g_ctx, global, "__cinder");
    g_host_ready = JS_GetPropertyStr(g_ctx, cinder, "hostReady");
    JS_FreeValue(g_ctx, cinder);
    JS_FreeValue(g_ctx, global);
    g_own_plugins = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
    if (g_own_plugins.is_array()) for (const json& p : g_own_plugins) {
        const std::string name = json_str(p, "name", "");
        g_user_plugins.own.insert(name);
        g_user_plugins.own_versions[name] = json_str(p, "version", "");
        if (p.contains("protected") && p["protected"].is_string()) g_own_protects[name] = p["protected"].get<std::string>();
        if (json_bool(p, "required")) g_user_plugins.fixed.insert(name);
    }
    else vp_log("js: the list of Cinder's own plugins failed, so only the files that ran tell which plugins are the user's");
}

// The lines for the card and the page of one of the user's: why it can't start, or what of it does nothing here.
std::map<std::string, std::string> g_user_notes;
std::string user_note_text(const std::string& name) {
    const bool dev = cinder_dev_mode();   // (an error with the lines around it)
    return plugin_notes::short_text(g_user_plugins.page_note(name), dev ? 4000 : 400, dev ? 40 : 0);
}
std::pair<const char*, const char*> user_plugin_note(const std::string& name) {
    const std::string note = user_note_text(name);
    g_user_notes[name] = note;
    if (note.empty()) return {nullptr, nullptr};
    return {note.find(" can't start: ") != std::string::npos ? "Can't start" :
            note.find(" is switched off: ") != std::string::npos ? "Switched off by Cinder" : nullptr, keep(note)};
}

// What this Discord lacks for one of them (plugins_lack): its badge and its lines, under the plugin's own on its page.
std::map<std::string, std::pair<std::string, std::string>> g_user_lacks;
struct Lacks { const char *off, *part, *note; };
std::map<std::string, Lacks> g_own_lacks;   // ... and one of Cinder's own: it can come back in the place of the user's
void show_user_note(const std::string& name) {
    const auto [part, note] = user_plugin_note(name);
    const auto it = g_user_lacks.find(name);
    if (it == g_user_lacks.end()) return cinder_plugin_lacks(name, nullptr, part, note);
    const std::string all = note ? std::string(note) + "\n" + it->second.second : it->second.second;
    cinder_plugin_lacks(name, nullptr, part || it->second.first.empty() ? part : keep(it->second.first), all.empty() ? nullptr : keep(all));
}

// The plugins on the page and for the hooks, from describe(): all of them at the start, later those that are other ones now.
std::map<std::string, std::string> g_listed;   // name -> what it was described as
bool g_page_dev = false;
bool g_page_cpp = false;
void list_plugins(bool start);
void register_plugins() {
    notice_set_listener([](uint64_t id, const char* what) {
        std::string i = std::to_string(id), w = what;
        if (ask_notice_event(id, w)) return;
        post([i, w] {
            if (w == "off") call_cinder("noticeOff", {i});   // the core's own notice, the Notices API doesn't know it
            call_cinder("noticeEvent", {i, w});
        });
    });
    // A plugin keybind pressed in Phoenix (already swallowed there): the plugins' onKeyDown in JS.
    cinder_set_key_listener([](int vk, int mods, bool repeat) {
        post([vk, mods, repeat] {
            // Reply / Edit started in onKeyDown come back as {"cmds": [...]}: native runs them.
            std::string res = call_cinder("keyDown", {std::to_string(vk), std::to_string(mods), repeat ? "1" : "0"});
            if (!res.empty()) click_actions_run_later(res);
        });
    });
    // Prepare all the cards on the JS queue, before a click can open a modal.
    post([] { call_cinder("prepareCredits", {native_page_credit_ids()}); });
    // Somebody sees the credits: only now is Discord asked for those who aren't known yet.
    native_page_set_credits_listener([] { post([] { call_cinder("creditsShown", {}); }); });
    // A plugin option changed on the settings page: its onChange and hidden() run in JS.
    native_page_set_setting_listener([](const std::string& plugin, const std::string& key) {
        post([plugin, key] { call_cinder("settingChanged", {plugin, key}); });
    });
    list_plugins(true);
}
void list_plugins(bool start) {
    // Asked again only when a file of the user's ran: nothing else adds a plugin after the first time.
    json now;
    const auto& items = g_user_plugins.items;
    if (!g_own_plugins.is_array() || std::any_of(items.begin(), items.end(), [](const auto& u) { return u.ran; })) {
        JsScope one(3000);
        now = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
        if (!now.is_array()) vp_log("js: the list of the user plugins failed, their cards show what is remembered");
    }
    const json list = g_user_plugins.page(g_own_plugins, now);
    g_user_plugins.refreshed = false;
    g_page_dev = cinder_dev_mode();
    g_page_cpp = native_plugins::on();
    // One plugin whose description has a type not expected here is left out, the others go on: this
    // runs on Cinder's start thread, where an exception nobody catches ends Discord at every start.
    // Filled apart and put in place under g_flux_mu: the gateway and REST hooks are in by now, and
    // Phoenix's threads walk the list (wanted_locked, rewrites_locked) while this runs.
    std::deque<JsPlugin> plugins;
    std::set<std::string> there;
    json saved_options = json::array();
    for (const json& p : list) try {
        PluginDef d{};
        const std::string name = p.value("name", "?");
        there.insert(name);
        // Keep a saved card open until the first enable, even without a built-in.
        // A placeholder for a file that never defined a plugin is not a plugin name.
        if (p.value("user", false) && !p.value("loaded", true) && !p.value("fileName", false)) saved_options.push_back(name);
        const int live = !p.value("user", true) || !g_user_plugins.can_live(name) ? -1 : g_user_plugins.live(name);
        const userplugins::Loader::Swap swap = g_user_plugins.swap_of(name);   // (also Cinder's own, while it is used and the user's is there)
        const std::string file = p.value("user", true) || !swap.says.empty() ? g_user_plugins.item_of(name) : "";
        const std::string link = file.empty() ? "" : g_user_plugins.link_of(name);
        std::string from = link.empty() ? "" : plugin_notes::short_text(user_address::from(link), 200, 0);
        if (user_address::on_github(link)) {
            const std::string commit = user_address::commit(g_user_plugins.commit_of(name));
            from += commit.empty() ? ", commit not known" : ", commit " + commit;
        }
        const native_plugins::View cpp = file.empty() || !p.value("user", true) ? native_plugins::View{} : native_plugins::view(file);
        std::string all = p.dump(-1, ' ', false, json::error_handler_t::replace) + std::to_string(live) + file + "\n" + from + "\n" + cpp.text + "\n" + cpp.button;
        const std::string removal = file.empty() ? "" : g_user_plugins.removal_key(name);
        all += char(10) + removal + "\n" + swap.says + "\n" + swap.button + "\n" + swap.details;
        if (auto it = g_listed.find(name); it != g_listed.end() && it->second == all) continue;
        g_listed[name] = std::move(all);
        d.name = keep(name);
        d.live = live;
        if (!from.empty()) d.link = keep(from);
        if (!removal.empty()) {
            d.file = keep(plugin_notes::short_name(file));
            d.removal = std::make_shared<const std::string>(removal);
            std::string siblings;
            for (const auto& other : g_user_plugins.beside(name)) {
                if (!siblings.empty()) siblings += ", ";
                siblings += plugin_notes::short_name(other);
            }
            if (!siblings.empty()) d.siblings = keep(siblings);
        }
        if (!swap.says.empty()) d.swap = keep(swap.says), d.swap_details = keep(plugin_notes::short_text(swap.details, 4000, 40)), d.swap_mine = swap.mine;
        if (!swap.button.empty()) d.swap_button = keep(swap.button);
        if (!cpp.text.empty()) d.cpp = keep(plugin_notes::short_text(cpp.text, 4000, 24)), d.cpp_bad = cpp.bad, d.cpp_ask = cpp.asking;
        if (!cpp.button.empty()) d.cpp_button = keep(cpp.button);
        d.description = keep(plugin_notes::short_text(p.value("description", ""), 300, 4));   // (Cinder's longest has 265)
        const bool user = p.value("user", true);
        ShownAuthors authors = read_authors(p, user);
        for (const std::string& name : authors.names) d.authors.push_back(keep(name));
        d.author_ids = std::move(authors.ids);
        d.more_authors = authors.more;
        plugin_notes::Notes notes = plugin_notes::read(p, user);
        if (notes.unchecked) d.unchecked = plugin_notes::kUnchecked;
        for (const std::string& t : notes.privacy) d.privacy.push_back(keep(t));
        for (const std::string& t : notes.security) d.security.push_back(keep(t));
        d.enabledByDefault = p.value("enabledByDefault", false);
        d.required = !user && p.value("required", false);
        d.file_name = p.value("fileName", false);
        if (p.contains("off") && p["off"].is_string()) {   // also a plugin that only works through a feature that is off
            d.off = keep(p["off"].get<std::string>());
            // (A name stays blocked until Discord is closed. A file can be put right before that.)
            if (!user || !d.file_name) cinder_plugin_block(d.name);
        }
        if (user) std::tie(d.part, d.note) = user_plugin_note(p.value("name", ""));
        for (const json& o : p["options"]) {
            int t = o.value("type", -1);
            OptionType ot;
            switch (t) {
                case 0: ot = OptionType::String; break;
                case 1: case 5: ot = OptionType::Number; break;
                case 3: ot = OptionType::Boolean; break;
                case 4: ot = OptionType::Select; break;
                case 6:   // Only a loaded definition can render a settings component.
                    if (p.value("loaded", true)) d.components.push_back(keep(o.value("key", "")));
                    continue;
                default: continue;   // BIGINT / CUSTOM: no native editor
            }
            PluginOption opt{keep(o.value("key", "")), ot, keep(o.value("description", "")), o.contains("default") ? o["default"] : json()};
            if (o.contains("options") && o["options"].is_array())
                for (const json& c : o["options"]) opt.choices.push_back({keep(c.value("label", "")), c.contains("value") ? c["value"] : json()});
            if (ot == OptionType::String && o.contains("multiline") && o["multiline"].is_boolean()) opt.multiline = o["multiline"].get<bool>();
            if (o.contains("markers") && o["markers"].is_array())
                for (const json& m : o["markers"]) if (m.is_number()) opt.markers.push_back(m.get<double>());
            if (t == 1) {
                if (o.contains("min") && o["min"].is_number()) opt.minimum = o["min"].get<double>();
                if (o.contains("max") && o["max"].is_number()) opt.maximum = o["max"].get<double>();
            } else if (t == 5 && o.value("fineInput", false) && opt.markers.size() > 1
                    && opt.markers.front() < opt.markers.back()) {
                opt.minimum = opt.markers.front();
                opt.maximum = opt.markers.back();
            }
            opt.unavailable = o.value("unavailable", false);
            if (o.contains("title") && o["title"].is_string()) opt.title = keep(o["title"].get<std::string>());
            if (o.contains("placeholder") && o["placeholder"].is_string()) opt.placeholder = keep(o["placeholder"].get<std::string>());
            if (o.contains("ifUnreadable")) opt.unreadable = o["ifUnreadable"];
            d.options.push_back(std::move(opt));
        }
#if defined(_M_ARM64)
        d.arm64_off = arm64_off_of(p);
#endif
        JsPlugin jp{p.value("name", "?"), d.enabledByDefault, d.required, p.value("protects", false)};
        for (const json& m : p["menus"]) jp.menus.push_back(m.get<std::string>());
        for (const json& f : p["flux"]) jp.flux.push_back(f.get<std::string>());
        for (const json& f : p["gateway"]) jp.gateway.push_back(f.get<std::string>());
        cinder_settings_know(d);
        jp.loaded = p.value("loaded", true);
        if (start) {
            if (!p.value("hidden", false)) cinder_register_plugin(d);
            plugins.push_back(std::move(jp));
            continue;
        }
        if (!user) if (auto it = g_own_lacks.find(name); it != g_own_lacks.end()) d.off = it->second.off ? it->second.off : d.off, d.part = it->second.part, d.note = it->second.note;
        if (!p.value("hidden", false)) cinder_plugin_put(d);
        std::lock_guard<std::mutex> lk(g_flux_mu);
        if (!jp.flux.empty()) g_flux_any = true;
        if (!jp.gateway.empty()) g_icpt_any = true;
        const auto it = std::find_if(g_js_plugins.begin(), g_js_plugins.end(), [&](const JsPlugin& j) { return j.name == name; });
        if (it == g_js_plugins.end()) g_js_plugins.push_back(std::move(jp));
        else *it = std::move(jp);
    } catch (const json::exception& e) {
        // (never what(): it quotes the text that was read)
        vp_log("js: plugin left out, its description is not as expected (JSON error %d)", e.id);
    }
    {
        JsScope one(3000);
        call_cinder("optionStubs", {saved_options.dump()});
    }
    if (!start) {
        for (auto it = g_listed.begin(); it != g_listed.end();) {
            if (there.count(it->first)) { ++it; continue; }
            PluginDef d{};
            d.name = keep(it->first);
            d.description = "";
            d.gone = true;
            cinder_plugin_put(d);
            native_page_plugin_gone(it->first);
            g_user_notes.erase(it->first);
            std::lock_guard<std::mutex> lk(g_flux_mu);
            for (JsPlugin& j : g_js_plugins) if (j.name == it->first) j = JsPlugin{it->first, false, false, false, {}, {}, {}, false};
            it = g_listed.erase(it);
        }
        refresh_plugin_pages();
        return;
    }
    std::lock_guard<std::mutex> lk(g_flux_mu);
    g_js_plugins.swap(plugins);   // (the old, empty one is freed once the lock is let go)
}

// Starts/stops the JS plugins to match their settings, one call per plugin with a time budget of
// its own: QuickJS's interrupt (a start() that runs past its budget) cannot be caught in JS, so one
// runaway plugin must not abort the loop for the plugins after it. start() errors are caught in JS.
// Called without the JS lock held: a thread waiting for it goes first, between two plugins.
void sync_plugins() {
    for (size_t i = 0; i < g_js_plugins.size(); i++) {   // (this thread is the only one that adds some)
        const JsPlugin& p = g_js_plugins[i];
        const bool users = !g_user_plugins.is_own(p.name);
        for (bool done = false; !done;) {
            g_mu.yield();
            if (users) translate_ahead([&] { return g_user_plugins.runs_next(p.name); });
            JsScope js(3000);
            if (users && g_translated.empty() && !to_translate(g_user_plugins.runs_next(p.name)).empty()) continue;   // switched on since: not under the lock
            done = true;
            g_user_plugins.sync(p.name);
            g_translated.clear();
            // (its file may just have been read for the first time, or Cinder switched it off)
            if (users && g_user_notes[p.name] != user_note_text(p.name)) show_user_note(p.name);
            bool threw = false;
            const bool first = users && g_user_plugins.starting(p.name);
            call_cinder("syncOne", {p.name}, &threw);
            if (first) g_user_plugins.idle();
            if (threw) vp_log("js: plugin %s did not start/stop cleanly (see the error above)", p.loaded ? p.name.c_str() : "(a user plugin)");
            g_startup.started(p.name);   // (a READY waiting for the startup: had its turn)
        }
    }
}

// CINDER_JS_DIR only: plugins rebuilt by `node tools/build_plugins.mjs --only <folder>...`, which
// lists their folders in out/gen/.reload once they are written. Each is evaluated again as a new
// module; its definePlugin() replaces the running plugin (stopped first, cinder.js), which then
// starts again if it is enabled. A module that fails to load leaves the old plugin running. What
// only a restart changes: its settings page (options are registered at start), new plugins, and
// core modules (js/...), which other modules hold on to.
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
        call_cinder("beginReload", {});
        bool ok;
        {
            JsScope one(3000);
            ok = eval_entry(path + "?reload=" + std::to_string(++gen), src);
        }
        json names = json::parse(call_cinder("endReload", {}), nullptr, false);
        if (!ok || !names.is_array() || names.empty()) {
            vp_log("js: reload %s failed, the plugin that was running keeps running", folder.c_str());
            continue;
        }
        // Its flux / gateway / menu declarations may have changed: native asks for those types.
        json described = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
        for (const json& n : names) {
            std::string name = n.is_string() ? n.get<std::string>() : std::string();
            bool known = false;
            if (described.is_array())
                for (const json& p : described) {
                    if (p.value("name", "") != name) continue;
                    std::lock_guard<std::mutex> lk(g_flux_mu);
                    for (JsPlugin& jp : g_js_plugins) {
                        if (jp.name != name) continue;
                        known = true;
                        jp.protects = p.value("protects", false);
                        jp.menus.clear(); jp.flux.clear(); jp.gateway.clear();
                        for (const json& x : p["menus"]) jp.menus.push_back(x.get<std::string>());
                        for (const json& x : p["flux"]) jp.flux.push_back(x.get<std::string>());
                        for (const json& x : p["gateway"]) jp.gateway.push_back(x.get<std::string>());
                        if (!jp.flux.empty()) g_flux_any = true;
                        if (!jp.gateway.empty()) g_icpt_any = true;
                    }
                }
            if (!known) { vp_log("js: reload %s: %s is a new plugin, restart Discord to add it", folder.c_str(), name.c_str()); continue; }
            JsScope one(3000);
            call_cinder("syncOne", {name});
            vp_log("js: reloaded %s", name.c_str());
        }
    }
}

// ---- the plugins folder changes while Discord runs ---------------------------------------------------
std::atomic<bool> g_folder_watched{false};
constexpr uint64_t kFolderQuietMs = 500;     // whoever saves, copies or unpacks something is done then

// A toast for what live reload did, and for what an answer led to only when that went wrong.
void tell_step(const userplugins::Loader::Step& s) {
    if (s.name.empty() || (s.ok && !s.live) || !toast_available()) return;
    if (s.ok) return toast_show(s.name + " code loaded. Check the Plugins page for startup errors.", 1);
    toast_show(s.name + " has an error: " + plugin_notes::short_text(s.problem, 200, 0) + (s.kept ? " The version from before keeps running." : ""), 2);
}

// How long until it wants to be asked again, in ms, or more than that.
uint32_t user_plugins_turn() {
    if (native_plugins::removal_warning())
        tell_user("Cinder couldn't save a C++ removal. Leave the folder out until you fix free space or permissions. Its old approval may return after restart.");
    if (!g_user_plugins.retry_revocation())
        tell_user("Live reload is off for now. Cinder couldn't save that choice. Check free space and folder permissions before restarting.");
    if (!cinder_dev_mode() && g_page_dev) g_user_plugins.revoke_live();
    if (cinder_dev_mode() != g_page_dev) g_user_work = true;   // (the page has another switch now)
    if (native_plugins::on() != g_page_cpp) { g_user_work = true; native_plugins::look(native_wants(false)); }
    const uint64_t at = g_folder_changed;
    const uint64_t since = plat::now_ms() - at;
    if (at && since < kFolderQuietMs) return (uint32_t)(kFolderQuietMs - since);
    bool news = false;
    if (at) {
        uint64_t same = at;
        g_folder_changed.compare_exchange_strong(same, 0);
        // The files are read before anything waits for it.
        int unused = 0;
        UserModules names;
        const userplugins::Disk d = look_at_folder(g_user_dir, unused, names);
        userplugins::Start s = userplugins::begin(d, [](const std::string&) { return false; });
        JsScope js(5000);
        news = g_user_plugins.refresh(std::move(s), d);
        native_plugins::look(native_wants(false));
    }
    bool fresh = !g_user_plugins.loaded_late.empty();
    for (const auto& name : g_user_plugins.loaded_late) g_user_lacks.erase(name);
    g_user_plugins.loaded_late.clear();
    if (g_user_work.exchange(false) || fresh) news = true;
    for (int i = 0; i < 1000; i++) {   // (each has its turn once)
        translate_ahead([] { return g_user_plugins.waits(); });
        userplugins::Loader::Step s;
        {
            JsScope js(5000);
            if (g_mu.dead() || g_live_stops.load() || !g_user_plugins.waits()) break;
            s = g_user_plugins.step();
            g_translated.clear();
        }
        news = true;
        for (const std::string& name : s.names) g_user_lacks.erase(name);
        fresh |= s.ok;
        tell_step(s);
    }
    if (!news || g_mu.dead()) return 1000;
    {
        JsScope js(5000);
        for (auto it = g_user_files.begin(); it != g_user_files.end();)
            it = it->first.find('\x01') != std::string::npos && !g_user_plugins.uses(it->first) ? g_user_files.erase(it) : std::next(it);
        list_plugins(false);
        if (fresh) plugins_lack(true);
        for (const userplugins::Loader::Item& u : g_user_plugins.items) if (!u.gone)
            for (const auto& [name, i] : g_user_plugins.by_name) if (&g_user_plugins.items[i] == &u && g_user_notes[name] != user_note_text(name)) show_user_note(name);
    }
    sync_plugins();
    return 0;
}

// After a fault (cinder_js_after_fault) no JavaScript can tell the user anything: this does, in
// Discord's notice bar, where it stays until it is dismissed. Said again for each message kept back.
void say_js_stopped() {
    std::string text = "Cinder's plugins stopped after an error. Restart Discord to turn them on again.";
    text += g_messages_guarded ? " Until then your messages aren't sent, because a plugin that checks them can't run."
                               : " Until then Cinder's commands don't work.";
    if (notice_available()) return notice_show(UINT64_MAX, text, "", 3, NoticeStay::each_account);
    static std::atomic<bool> said{false};
    if (!said.exchange(true) && !notice_was_notified()) cinder_notify("Cinder", text, nullptr);
}

void look_at_memory() {
    static JsMemory memory;
    static const bool diag = [] { const char* v = getenv("CINDER_DIAG"); return v && *v == '1'; }();
    size_t left = 0;
    if (!memory.look(g_rt, plat::now_ms(), &left)) return;
    if (left) vp_log("js: the plugins hold %zu of the %zu MB of memory JavaScript can have; at the limit they fail until Discord is restarted",
                     left >> 20, JsMemory::kLimit >> 20);
    if (!diag) return;
    JSMemoryUsage u{};
    JS_ComputeMemoryUsage(g_rt, &u);
    const std::string counts = call_cinder("storeSizes", {});
    vp_log("diag: js memory: %.1f MB, %lld objects; %s", (double)u.malloc_size / 1e6, (long long)u.obj_count, counts.c_str());
}

// ---- the JS thread ---------------------------------------------------------------------------------
// Each job, the plugin sync and the tick enter JS on their own (js_run_queued): between them a thread
// of Phoenix's that waits for the JS lock (a gateway rewrite) goes first, so a burst of jobs does not
// hold it for its whole length. A pass runs the jobs queued when it began; those queued meanwhile
// run in the next one, after the plugin sync and the timers.
void js_thread() {
    cinder_thread_name("cinder-js");
    unsigned seen_gen = cinder_settings_generation();
    cinder_sync_dev_files();   // the setting could have changed before this worker sampled the generation
    uint32_t wait = 1000;
    for (;;) {
        {
            std::unique_lock<std::mutex> lk(jsq().mu);
            // (jobs left by the last pass, queued while it ran, have set wake)
            jsq().cv.wait_for(lk, std::chrono::milliseconds(wait), [] { return jsq().wake || !jsq().jobs.empty(); });
            jsq().wake = false;
        }
        js_run_queued(g_mu, jsq(), [](const auto& job) { JsScope js(5000); cinder_no_throw("js: a job", job); });
        if (g_mu.dead()) {
            vp_log("js: stopped after a fault, plugins are off until Discord is restarted");
            say_js_stopped();
            // Refuse later jobs, and drop what is left. Last, and on this thread: the one that faulted
            // may have held the queue's own lock, and then this waits for good.
            js_queue_close(jsq());
            return;
        }
        unsigned gen = cinder_settings_generation();
        if (gen != seen_gen) {
            seen_gen = gen;
            cinder_sync_dev_files();   // a settings import or an edit outside Discord
            cinder_no_throw("js: a change of the settings", sync_plugins);
        }
        uint32_t folder = 1000;
        cinder_no_throw("js: the plugins folder", [&] { folder = user_plugins_turn(); });
        if (!g_dev_dir.empty()) js_enter(g_mu, [] { return JsScope(10000); }, dev_reload);
        g_mu.yield();
        cinder_no_throw("js: the notice about a question", ask_notice_turn);
        std::string next;
        {
            JsScope js(5000);
            next = call_cinder("tick", {});
            look_at_memory();
            g_user_plugins.quiet();
        }
        double ms = next.empty() ? -1 : atof(next.c_str());
        wait = std::min(folder, ms < 0 ? 1000 : (uint32_t)(ms < 1000 ? ms : 1000));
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
bool asset_overrides_theme(const std::string&, const std::string&) { return false; }
bool asset_overrides_active() { return false; }
#endif

// ---- public ------------------------------------------------------------------------------------------

// From ui/message_top.cpp (Windows): elements above messages now draw, or stopped (a fault).
void cinder_message_top_set(bool on) {
    if (g_message_top.exchange(on) != on) post([] { call_cinder("uiSchedule", {}); });
}

// From a message row's render (UI thread).
void cinder_message_drawn(uint64_t id) {
    if (g_drawn_wanted.load(std::memory_order_relaxed) && g_drawn_messages.seen(id)) post([] { call_cinder("messagesDrawn", {}); });
}

// From ui/message_popover.cpp (Windows, UI thread): Phoenix draws the bar of another message now, or one's no more.
void cinder_message_popover_shown(uint64_t id, bool shown) {
    post([id, shown] { call_cinder(shown ? "messagePopoverShown" : "messagePopoverGone", {std::to_string(id)}); });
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
// fails to start. Other events are kept meanwhile (EarlyEvents).
void cinder_js_expect() { g_startup.begin(); }
void cinder_js_not_started() {
    if (!g_startup.running()) return;   // (JS runs already: only something after it failed)
    g_startup.end();
    js_queue_close(jsq());   // no thread will run the events that were kept, nor later ones
}
bool cinder_js_starting() { return g_startup.running(); }
bool cinder_js_wait_started(uint32_t ms) {
    return g_startup.wait_until(std::chrono::steady_clock::now() + std::chrono::milliseconds(ms));
}

static bool js_init(const std::filesystem::path& user_dir);
// Shared by the editor workers for the same lifetime as g_user_dir.
static std::mutex& g_dev_files_mu = *new std::mutex;
static bool write_dev_file(const std::filesystem::path& p, const std::string& s) { return plat::write_file_atomic(p, s); }
static std::vector<dev_files::File> plugin_types() {
    std::vector<dev_files::File> types;
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++)
        if (strncmp(e->path, "types/", 6) == 0) types.push_back({e->path + 6, std::string(e->data, e->size)});
    return types;
}
// Runs on the existing folder or compiler worker, also when the first C++ file
// is added after New Plugin. Never replace a header the author already has.
static void prepare_native_editor() {
    std::lock_guard<std::mutex> lk(g_dev_files_mu);
    const auto tool = native_plugins::editor_tool();
    if (tool.empty() || g_user_dir.empty()) return;
    std::vector<dev_files::File> headers;
    for (auto& [path, text] : native_plugins::headers()) headers.push_back({"native/" + path, std::move(text)});
    const auto compiler = dev_files::editor_compiler(tool);
    const dev_files::Write write = [](const std::filesystem::path& p, const std::string& s) {
        return native_plugins::on() && write_dev_file(p, s);
    };
    if (native_plugins::on() && !dev_files::supply_cpp(g_user_dir.parent_path(), headers, write, compiler))
        vp_log("js: not all of the C++ editor files could be written");
}
static bool write_dev_files(bool startup) try {
    std::string tsconfig;
    if (g_user_dir.empty() || !source_of("user/tsconfig.json", tsconfig)) return false;
    auto types = plugin_types();
    for (auto& [path, text] : native_plugins::headers()) types.push_back({"native/" + path, std::move(text)});
    std::lock_guard<std::mutex> lk(g_dev_files_mu);
    if (!cinder_dev_mode()) return true;   // switched off while waiting for another editor task
    const auto compiler = dev_files::editor_compiler(native_plugins::editor_tool());
    const bool ok = dev_files::write_all(g_user_dir.parent_path(), types, tsconfig, write_dev_file, startup, compiler);
    if (!ok) vp_log("js: not all of the files for plugin authors could be written");
    return ok;
} catch (const std::exception&) { return false; }   // (never what(): it has the path)
void cinder_sync_dev_files(bool startup) {
    static dev_files::EditorMode mode;
    if (!g_plugins_loaded || !mode.prepare(cinder_dev_mode())) return;
    plat::start_thread(256 << 10, [startup] {
        if (!cinder_dev_mode()) return;
        const bool ok = write_dev_files(startup);
        if (!cinder_dev_mode()) return;
        cinder_watch_user_plugins();
        if (!ok) tell_user("Some editor files could not be saved. Check folder permissions and free space, then turn Development mode off and on again.");
    });
}
std::string cinder_new_plugin() try {
    std::string tsconfig, source;
    if (g_user_dir.empty() || !source_of("user/tsconfig.json", tsconfig) || !source_of("user/newPlugin.tsx", source)) return "";
    std::lock_guard<std::mutex> lk(g_dev_files_mu);
    // A queued click can outlive Development mode while another editor task runs.
    if (!cinder_dev_mode() || !dev_files::supply_types(g_user_dir.parent_path(), plugin_types(), write_dev_file)) return "";
    if (!cinder_dev_mode()) return "";
    return dev_files::new_plugin(g_user_dir.parent_path(), source, tsconfig, write_dev_file);
} catch (const std::exception&) { return ""; }

static void folder_changed() {
    g_folder_changed = std::max<uint64_t>(plat::now_ms(), 1);
    { std::lock_guard<std::mutex> lk(jsq().mu); jsq().wake = true; }
    jsq().cv.notify_one();
}
void cinder_watch_user_plugins() {
    std::error_code ec;
    if (g_user_dir.empty() || cinder_safe_start() || !g_plugins_loaded || !std::filesystem::is_directory(g_user_dir, ec) || g_folder_watched.exchange(true)) return;
    plat::watch_folder(g_user_dir, [](bool over) {
        if (over) g_folder_watched = false;
        folder_changed();
    });
    folder_changed();   // (what came between the start's look at the folder and now)
}
void cinder_user_plugin_remove(const std::string& name, const std::string& expected) {
    post([name, expected] {
        if (g_folder_changed.load() || expected.empty() || expected != g_user_plugins.removal_key(name))
            return tell_user("The plugin list changed. Check the file and choose Remove again.");
        const auto item = g_user_plugins.item_of(name);
        bool folder = false, saved = true;
        const bool moved = user_remove::move_away(g_user_dir.parent_path(), item, nullptr, [&] {
            folder = true;
            saved = native_plugins::forget(item);
            return saved;
        });
        if (!moved) {
            if (folder) {
                g_user_plugins.refreshed = true;
                user_plugins_work();
                if (!saved) return tell_user("Folder left in place. Cinder couldn't clear C++ approval. Check free space and permissions before retrying.");
                return tell_user(std::string("Folder left in place. Any C++ approval was cleared. ") + user_remove::stuck("Close programs using the folder and try again."));
            }
            return tell_user(std::string("The files couldn't be moved. ") + user_remove::stuck("Close programs using them and try again."));
        }
        folder_changed();
        tell_user("Moved to userplugins-removed. Your settings stay.", 1);
    });
}
// The question and its answer are on Cinder's own page (ui/native_page.cpp).
void cinder_user_plugin_native(const std::string& name, NativeClick what) {
    post([name, what] {
        const std::string item = g_user_plugins.item_of(name);
        if (what == NativeClick::build) native_plugins::ask(item);
        else native_plugins::answer(item, what == NativeClick::yes);
    });
}
void cinder_user_plugin_swap(const std::string& name, bool mine) {
    post([name, mine] {
        if (!g_user_plugins.use(name, mine)) tell_user("Your choice could not be saved. Check if your disk is full.");
        user_plugins_work();
    });
}
void cinder_user_native_start() {
    if (!g_plugins_loaded) return;
    native_plugins::init(g_user_dir, cinder_safe_start(), [] { post([] { g_user_plugins.refreshed = true; user_plugins_work(); }); }, prepare_native_editor);
    native_plugins::start(native_wants(true));
    native_plugins::look(native_wants(false));
}
void cinder_end_live_reload() {
    // Post every off event, even if the user switches it back on immediately.
    ++g_live_stops;
    post([] {
        --g_live_stops;
        g_user_plugins.revoke_live();
        g_user_plugins.refreshed = true;
        user_plugins_work();
    });
}
void cinder_user_plugin_live(const std::string& name, bool on) {
    if (!on) ++g_live_stops;
    post([name, on] {
        if (!on) --g_live_stops;
        if (!g_user_plugins.set_live(name, on) && on) tell_user("Live reload couldn't be switched on.");
        g_user_plugins.refreshed = true;
        user_plugins_work();
    });
}

// What came of it, for the user.
static void tell_added(const user_add::Added& a, const std::string& name) {
    vp_log("js: a plugin was added by the user: %s", !a.ok ? "no" : a.replaced ? "yes, in place of another version" : a.text.empty() ? "yes" : "it was there");
    if (a.ok) cinder_watch_user_plugins();
    if (a.ok) folder_changed();
    const std::string text = !a.replaced ? a.text : plugin_notes::short_name(name) + " was saved. The previous file is in userplugins-removed. Check Plugins for its status.";
    if (text.empty()) return;   // (the question comes by itself)
    tell_user(text, a.ok ? 1 : 2);
}
static void show_picked(user_link::Several found);
void cinder_add_plugin() {
    if (g_user_dir.empty()) return;
    plat::pick_file("Choose a plugin (.tsx, .ts, .jsx, .js or .zip)", [](std::string name, std::string error, std::string bytes) {
        if (name.empty() && error.empty()) return;
        cinder_no_throw("js: a plugin to add", [&] {
            if (user_link::Several found = user_link::picked(name, bytes); !found.all.empty()) return show_picked(std::move(found));
            const auto added = !error.empty() ? user_add::not_opened(name, error) : user_add::add(g_user_dir.parent_path(), name, bytes, write_dev_file);
            post([added, name] {
                if (added.ok && !added.key.empty()) g_user_plugins.clear_link(added.key);
                tell_added(added, name);
            });
        });
    });
}

// ... from a link, or out of a zip with several. Under the JS lock: what was downloaded last and is on the screen now.
static user_link::Got g_link;
static user_link::Several g_several;   // ... and the list it was picked from
static uint64_t g_link_turn = 0;       // (an answer that comes after the window was closed or asked again is dropped)
namespace {
JSValue new_str(JSContext* ctx, const std::string& s) { return JS_NewStringLen(ctx, s.data(), s.size()); }
// What __cinder.linkDone gets: why not, the files that would be saved, or the list to pick from. On a thread of its own.
json link_said(user_link::Got& got, bool update) {
    const std::string& name = got.name;
    if (got.problem.empty() && update) {
        if (!user_add::read_current(g_user_dir / std::filesystem::path(std::u8string(name.begin(), name.end())), user_link::kMost, got.previous) || got.previous.empty())
            got.problem = "The installed plugin could not be read in full or exceeds the 5 MB link limit.";
    } else if (got.problem.empty()) got.problem = user_add::taken(g_user_dir, name);
    user_link::tie(got);
    json said = {{"problem", got.problem}, {"name", plugin_notes::short_name(name)}, {"same", update && got.problem.empty() && got.previous == got.bytes}, {"files", json::array()},
                 {"from", plugin_notes::short_text(got.from, 200, 0)}, {"made", got.made}, {"outside", json::array()}, {"missing", json::array()}};
    for (const auto& [path, source] : got.files)
        said["files"].push_back({{"path", path}, {"shown", plugin_notes::short_text(path, 200, 0)}, {"lines", user_link::part(source, (size_t)-1 / 2).lines}});
    for (const auto& [key, paths] : {std::pair{"outside", &got.outside}, std::pair{"missing", &got.missing}})
        for (const auto& path : *paths) if (said[key].size() < 5) said[key].push_back(plugin_notes::short_text(path, 200, 0));
    return said;
}
json list_said(const user_link::Several& found) {   // (on the JS thread: it knows Cinder's own plugins)
    json list = json::array();
    for (const auto& one : found.all)
        list.push_back({{"name", plugin_notes::short_name(one.name)}, {"at", one.again ? plugin_notes::short_text(one.at(), 200, 0) : ""}, {"ours", g_user_plugins.own.count(one.name) > 0}});
    return {{"problem", ""}, {"list", std::move(list)}, {"from", plugin_notes::short_text(found.from, 200, 0)}};
}
std::string for_js(const json& j) { return j.dump(-1, ' ', false, json::error_handler_t::replace); }
void link_done(uint64_t turn, user_link::Got got, json said) {
    const bool usable = got.problem.empty();
    vp_log("js: a plugin from a link: %s", usable ? "downloaded" : "can't be used");   // (never what is wrong: it can have the address in it)
    post([got = std::move(got), turn, said = std::move(said)] {
        if (turn != g_link_turn) return;
        g_link = got;
        g_link.was = user_address::commit(g_user_plugins.commit_at(got.was_key, got.was_hash));
        json with = said;
        with["commit"] = user_link::commits(g_link);
        call_cinder("linkDone", {for_js(with)});
    });
}
void link_fetch(user_address::Address a, size_t tried, uint64_t turn, std::string installed) {
    const std::string url = a.github() ? a.zip(tried) : a.url;
    cinder_fetch_limited(url, user_link::most(a.github()), [=](FetchResult r) {
        cinder_no_throw("js: a plugin from a link", [&] {
            user_link::Answer said = user_link::answer(a, tried, r, installed);
            if (said.next) return link_fetch(said.address, said.tried, turn, installed);
            if (said.several.all.size() < 2) {
                json files = link_said(said.got, !installed.empty());
                return link_done(turn, std::move(said.got), std::move(files));
            }
            vp_log("js: plugins behind a link: %d", (int)said.several.all.size());
            post([found = std::move(said.several), turn] {
                if (turn != g_link_turn) return;
                g_several = found;
                call_cinder("linkDone", {for_js(list_said(found))});
            });
        });
    });
}
// userPluginFetch(url, name): downloads it, and then __cinder.linkDone(json). name: the plugin whose update it is, or "".
// Why not, or "". url "" forgets what was downloaded.
JSValue n_user_plugin_fetch(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    const std::string plugin = argc > 1 ? arg_str(ctx, argv[1]) : "";
    const std::string url = plugin.empty() ? (argc ? arg_str(ctx, argv[0]) : "") : g_user_plugins.link_of(plugin);
    const uint64_t turn = ++g_link_turn;
    g_link = {};
    g_several = {};
    if (url.empty()) return new_str(ctx, plugin.empty() ? "" : "Cinder doesn't know where this plugin came from.");
    const user_address::Address a = user_address::read(url, !plugin.empty());
    if (a.problem.empty()) link_fetch(a, 0, turn, plugin.empty() ? "" : g_user_plugins.item_of(plugin));
    return new_str(ctx, a.problem);
}
// userPluginPick(n): makes the file of the n-th in the list, and then __cinder.linkDone(json). False: there is no list any more.
JSValue n_user_plugin_pick(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int32_t n = -1;
    if (argc) JS_ToInt32(ctx, &n, argv[0]);
    if (n < 0 || (size_t)n >= g_several.all.size()) return JS_FALSE;
    const uint64_t turn = ++g_link_turn;
    g_link = {};
    plat::start_thread(1 << 20, [found = g_several, n, turn] {
        cinder_no_throw("js: a plugin from a list", [&] {
            user_link::Got got = found.make((size_t)n);
            json said = link_said(got, false);
            link_done(turn, std::move(got), std::move(said));
        });
    });
    return JS_TRUE;
}
// userPluginText(path, from): 200 lines of a downloaded file, {text, more}.
JSValue n_user_plugin_text(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int32_t from = 0;
    if (argc > 1) JS_ToInt32(ctx, &from, argv[1]);
    const auto it = g_link.files.find(argc ? arg_str(ctx, argv[0]) : "");
    if (it == g_link.files.end() || from < 0) return new_str(ctx, "{}");
    const user_link::Part p = user_link::part(it->second, (size_t)from);
    return new_str(ctx, json{{"text", p.text}, {"more", p.more}}.dump(-1, ' ', false, json::error_handler_t::replace));
}
// A script can request review. Only the native Plugins page can save the
// exact download held here. Closing the preview clears the independent g_link.
std::mutex g_download_mu;
PluginDownload g_download;
user_link::Pending g_review_bytes;   // JS thread only
uint32_t g_review_id = 0;
JSValue n_user_plugin_review(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    {
        std::lock_guard<std::mutex> lk(g_download_mu);
        if (g_download.id) return JS_FALSE;
        if (++g_review_id == 0) ++g_review_id;
        user_link::Question asked = user_link::question(g_link);
        PluginDownload notice{g_review_id, std::move(asked.title), std::move(asked.lines), !g_link.previous.empty()};
        if (!g_review_bytes.begin(g_review_id, g_link)) return JS_FALSE;
        g_download = std::move(notice);
    }
    refresh_plugin_pages();
    return JS_TRUE;
}
}  // namespace
PluginDownload cinder_download_review() {
    std::lock_guard<std::mutex> lk(g_download_mu);
    return g_download;
}
void cinder_download_answer(uint32_t id, bool save) {
    post([id, save] {
        {
            std::lock_guard<std::mutex> lk(g_download_mu);
            if (!id || id != g_download.id) return;
            g_download = {};
        }
        const user_link::Got got = g_review_bytes.answer(id, save);
        refresh_plugin_pages();
        if (!save || got.bytes.empty() || !got.problem.empty()) return;
        const auto added = user_add::add(g_user_dir.parent_path(), got.name, got.bytes, write_dev_file,
                                          got.previous.empty() ? nullptr : &got.previous);
        if (added.ok && !added.key.empty()) got.url.empty() ? g_user_plugins.clear_link(added.key) : g_user_plugins.set_link(got.key(), got.url, got.hash, got.commit);
        g_user_plugins.refreshed = true;
        tell_added(added, got.name);
    });
}
// A zip from this computer that has a plugin somewhere in it, or several.
static void show_picked(user_link::Several found) {
    user_link::Got got;
    json said;
    if (found.all.size() == 1) got = found.make(0), said = link_said(got, false);
    vp_log("js: plugins in a zip: %d", (int)found.all.size());
    post([found = std::move(found), got = std::move(got), said = std::move(said)] {
        if (cinder_download_review().id) return tell_user("Review or cancel the pending download at the top of Plugins first.");
        if (call_cinder("askZip", {for_js(said.is_null() ? list_said(found) : said)}) != "true") return tell_user("Close the window about another plugin first, then use Add Plugin again.");
        ++g_link_turn;
        g_link = got;
        g_several = found;
    });
}
void cinder_add_plugin_link(const std::string& name) {
    post([name] {
        if (cinder_download_review().id) return tell_user("Review or cancel the pending download at the top of Plugins first.");
        call_cinder("askLink", {name, name.empty() ? "" : plugin_notes::short_name(name)});
    });
}

bool cinder_js_init(const std::filesystem::path& user_dir) {
    const uint64_t t0 = plat::now_ms();
    bool ok = js_init(user_dir);
    if (!ok) g_startup.end();   // nothing to wait for: a READY waiting goes on at once
    vp_log("js: runtime %s in %llu ms", ok ? "set up and plugins loaded" : "failed to start",
           (unsigned long long)(plat::now_ms() - t0));
    return ok;
}

#ifdef __linux__
int cinder_guard_depth();                       // platform/linux/win32.cpp (its windows.h stays out of this file)
void cinder_guard_on_stop(void (*fn)(int depth));
#endif
static bool js_init(const std::filesystem::path& user_dir) {
    g_user_dir = user_dir;
#ifdef __linux__
    // A fault in any guarded block gives back the JS lock taken inside it (the callers of cinder_js_after_fault
    // are the two blocks known to enter JS; here it is every one).
    js_guard_depth = &cinder_guard_depth;
    cinder_guard_on_stop([](int depth) { g_mu.abandon_inside(depth); });
#endif
#ifdef _WIN32
    JSRuntimeOptions options{};
    options.version = JS_RUNTIME_OPTIONS_VERSION;
    options.timezone_offset = js_timezone::offset;
    g_rt = JS_NewRuntime3(&options);
#else
    g_rt = JS_NewRuntime();
#endif
    if (!g_rt) return false;
    JS_SetMaxStackSize(g_rt, 256 * 1024);
    JS_SetMemoryLimit(g_rt, JsMemory::kLimit);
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
    // Without cinder.js there is no __cinder to call: g_ctx is cleared again (after the scope, whose
    // promise jobs may still log through it), so every entry point sees JS plugins as off.
    bool core_ok = false;
    {
        JsScope js(10000);
        install_native();
        std::string core;
        if (!source_of("js/cinder.js", core)) vp_log("js: cinder.js missing from the bundle");
        else {
            JSValue r = js_inside(g_mu, [&] { return JS_Eval(g_ctx, core.c_str(), core.size(), "js/cinder.js", JS_EVAL_TYPE_GLOBAL); });
            if (JS_IsException(r)) log_exception("js/cinder.js");
            else { core_ok = true; g_error_log.core_ran(g_ctx); }
            JS_FreeValue(g_ctx, r);
        }
    }
    if (!core_ok) { js_off(); return false; }
    JsScope js(10000);

    // Core modules that must run even if no plugin imports them (the stores listen to the gateway).
    const char* boot = "import \"cinder/collate\"; import \"cinder/url\"; import \"cinder/stores\"; import \"cinder/ui\"; import \"@api/MessageEvents\"; import \"@api/MessageAccessories\"; import \"@api/ChatButtons\"; import \"@api/HeaderBar\"; import \"@api/MessagePopover\"; import \"cinder/welcome\"; import \"cinder/userplugins\"; import \"cinder/fallbackNames\"; import \"cinder/offNotice\"; import \"cinder/safeMode\"; import \"cinder/vencordImport\"; import \"cinder/credits\";";
    if (!eval_entry("js/boot.js", boot)) vp_log("js: stores failed to load");

    int loaded = 0, failed = 0;
    for (const EmbeddedJs* e = cinder_js_files; e->path; e++) {
        std::string p = e->path;
        // plugins/<name>/index.js is a plugin's entry; other files are its modules
        if (p.rfind("plugins/", 0) != 0 || p.size() < 9 || p.compare(p.size() - 9, 9, "/index.js") != 0) continue;
        if (p.find('/', 8) != p.size() - 9) continue;
        JsScope one(3000);   // a budget per plugin: a looping module must not use up the others'
        std::string src;
        if (!source_of(p, src)) src.assign(e->data, e->size);
        (eval_entry(p, src) ? loaded : failed)++;
    }
    // user plugins: userplugins\<name>.tsx or userplugins\<name>\index.tsx (or .ts, .jsx, .js)
    describe_own_plugins();
    load_user_plugins(user_dir, loaded, failed);
    register_plugins();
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
    g_startup.loaded();
    cinder_sync_dev_files(true);
    return true;
}

// The questions for Cinder's Plugins page, and the user's click on one of them (ui/native_page.cpp).
std::vector<userplugins::Shown> cinder_user_questions() { return g_user_questions.drawn((int64_t)plat::now_ms()); }
void cinder_user_answer(uint64_t id, bool yes) {
    // Keep the time of the click, but check the question on the loader thread. Its source may change while this waits.
    const auto clicked = (int64_t)plat::now_ms();
    post([id, yes, clicked] {
        userplugins::Shown q;
        using Click = userplugins::Questions::Click;
        const Click c = g_user_questions.answer(id, yes, clicked, q);
        if (c == Click::Soon) return tell_user("That was quick. Read it first, then click again.");
        if (c != Click::Ok) return;
        const bool saved = g_user_plugins.answer(q.key, q.hash, yes);
        user_questions_changed();
        if (!saved) tell_user("Your answer could not be saved, so the plugin stays off. Check if your disk is full.");
        else if (yes && toast_available()) toast_show("Allowed.", 1);
    });
}

std::optional<plugin_report::Report> cinder_plugin_report(const std::string& key, const std::string& hash) {
    if (hash.empty()) return plugin_report::Report{};   // (more files than Cinder looks at)
    const std::string id = key + '\n' + hash;
    bool ask = false;
    auto report = g_reports.get(id, ask);
    if (ask) post([key, hash, id] {
        for (const auto& u : g_user_plugins.items)
            if (!u.gone && u.files.key == key && u.files.hash == hash) {
                if (g_reports.add(id, plugin_report::take(u.files))) read_reports();
                return;
            }
        g_reports.forget(id);   // its files have changed since the page was drawn
    });
    return report;
}

// What can't be saved is said on the screen, once: the page has the rest (ui/native_page.cpp saving_cards). On a thread of
// its own, because the writers call this with their lock held.
static void say_unsaved(unsaved::What what, bool) {
    plat::start_thread(256 << 10, [what] {
        static std::mutex mu;
        static unsaved::Said said[unsaved::kCount];
        native_page_request_page_redraw();
        bool failing;
        {
            std::lock_guard<std::mutex> lk(mu);
            failing = unsaved::failing(what);   // (as it is by now: two of these threads can pass each other)
            if (!said[what].say(failing, plat::now_ms())) return;
        }
        const bool data = what == unsaved::kData;
        const std::string text = failing ? std::string(data ? "Plugins can't save their data." : "Your settings aren't saved.") + " See Cinder's settings page."   // (a toast has two lines)
                                         : data ? "Plugins can save their data again." : "Cinder can save your settings again.";
        if (toast_available()) toast_show(text, failing ? 2 : 1);
        else cinder_notify("Cinder", text, nullptr);
    });
}

// A Vencord settings export or a Cinder backup to show on Cinder's page (js/cinder/vencordImport.js), which imports it
// only when the user says so there. problem: why there is no text ("big", "unreadable"), which the page
// then says; a text over max becomes "big" here. False when JS is off: nothing can show or import it.
bool cinder_js_preview_vencord(const std::string& text, bool from_file, const char* problem, uintmax_t max) {
    if (!g_ctx) return false;
    const std::string why = text.size() > max ? "big" : problem;
    post([text = why.empty() ? text : std::string(), from_file, why] { call_cinder("previewVencordImport", {text, from_file ? "file" : "page", why}); });
    return true;
}

// Gateway events that come before the plugins have started. Which ones the plugins want isn't known yet, so each waits in the
// JS queue (its thread starts after them), in order. READY and INITIAL_GUILD hold up what is behind them (js_lock_after_startup),
// so this gets much only when that wait runs out, or when Discord's session is older than the hooks: then up to 64 MB of text (a
// large account's READY is about 10), and later ones are left out, however small, so that what the plugins get has no gap in it.
struct EarlyEvents {
    static constexpr size_t kMaxBytes = 64u << 20;
    std::mutex mu;
    size_t kept = 0, bytes = 0, left_out = 0;
    bool room(size_t len) {
        std::lock_guard<std::mutex> lk(mu);
        if (left_out || len > kMaxBytes - bytes) { left_out++; return false; }
        kept++;
        bytes += len;
        return true;
    }
    void told() {
        std::lock_guard<std::mutex> lk(mu);
        if (kept) vp_log("js: %zu gateway event(s), %zu bytes, came before the plugins had started; they get them now", kept, bytes);
        if (!left_out) return;
        vp_log("js: %zu gateway event(s) after those had no room: plugins lack them until the next session", left_out);
        cinder_health("startup", "events", false, "more events than Cinder keeps came before the plugins had started");
    }
};
static EarlyEvents g_early_events;

// The hooks have gone in or not: what each plugin lacks here goes on its page, and one that can do nothing is off for
// as long as this Discord runs. Its saved choice stays.
static void plugins_lack(bool later = false) {   // later: for the user's plugins that came or changed since
    const auto features = cinder_features::states();
    if (features.empty()) return;   // (macOS: its installs don't say what they came to yet)
    JsScope js(3000);
    const uint64_t t0 = plat::now_ms();
    const json lacks = json::parse(json_from_js(call_cinder("hostReady", {}, nullptr, g_host_ready)), nullptr, false);
    json report = json::array();
    int off = 0, part = 0;
    auto text = [](const std::string& t) { return t.empty() ? nullptr : keep(t); };
    // Files of the user's ran by now, so what comes back is taken with care: an entry that isn't what is expected is left
    // out (an exception that nobody catches here ends Discord), whose plugin it is comes from the core's own list, and so
    // does which one may lose its switch (cinder_switch_may_go).
    if (lacks.is_array()) for (const json& p : lacks) {
        const std::string name = json_str(p, "name", ""), note = json_str(p, "note", "");
        std::string why = json_str(p, "off", "");
        const auto it = std::find_if(g_js_plugins.begin(), g_js_plugins.end(), [&](const JsPlugin& j) { return j.name == name; });
        if (!cinder_switch_may_go(it != g_js_plugins.end() && it->required, cinder_plugin_blocked(name.c_str()))) why.clear();
        if (name.empty() || (why.empty() && note.empty())) continue;
        if (later && g_user_plugins.is_own(name)) continue;
        const Lacks l{text(why), text(json_str(p, "part", "")), text(note)};
        cinder_plugin_lacks(name, l.off, l.part, l.note);
        if (g_user_plugins.is_own(name)) g_own_lacks[name] = l;
        if (g_user_notes.count(name)) {   // one of the user's keeps what its page says already
            g_user_lacks[name] = {json_str(p, "part", ""), note};
            show_user_note(name);
        }
        if (!why.empty()) cinder_plugin_block(name), off++;
        else part++;
        if (!g_user_plugins.is_own(name)) continue;
        json one = {{"name", name}, {"on", json_bool(p, "on", false)}};
        one[why.empty() ? "lacks" : "off"] = why.empty() ? note : why;
        report.push_back(std::move(one));
    }
    if (lacks.is_array() && !later) cinder_health_plugins(report.dump(-1, ' ', false, json::error_handler_t::replace));
    else if (!lacks.is_array()) vp_log("features: what the plugins lack here is not known, the list failed");   // (never "nothing": cinder --status says it)
    std::string no, missing;
    for (const auto& [id, f] : features)
        if (f.state != "yes") {
            std::string& to = f.state == "no" ? no : missing;
            to += (to.empty() ? "" : ", ") + id;
        }
    if (missing.empty()) vp_log("features: every part that Cinder has for this platform is in");   // (tools/startcheck.py)
    else vp_log("features: not in this version of Discord: %s", missing.c_str());
    vp_log("features: not on this platform yet: %s", no.empty() ? "none" : no.c_str());
    vp_log("features: %d plugin(s) can do nothing here and have no switch, %d work in part (%llu ms)", off, part, (unsigned long long)(plat::now_ms() - t0));
}

// messageMenus' answer for a message, and g_js_runs as it was then. A plugin whose patch takes longer than the budget
// loses its items, the ones behind it are asked with a budget of their own.
static std::string ask_message_menus(const std::string& message, uint64_t& runs) {
    const char* fn = "messageMenus";
    for (int i = 0; i < 4; i++, fn = "messageMenusRest") {
        JsScope js(250);
        runs = g_js_runs.load(std::memory_order_relaxed);
        bool threw = false;
        std::string res = call_cinder(fn, {message}, &threw);
        if (!threw) return json_from_js(std::move(res));
        if (g_mu.dead()) break;
    }
    return {};
}

static void js_message_menu(MessageMenu& m) {
    thread_local JsMenuCache cache;
    std::string message = msglog_message_json(std::to_string(m.message_id));
    if (message.empty()) message = json{{"id", std::to_string(m.message_id)}}.dump();
    for (const JsMenuPlugin& p : cache.get(message, g_js_runs.load(std::memory_order_relaxed), cinder_settings_generation(), plat::now_ms(), ask_message_menus)) {
        if (!cinder_plugin_enabled(p.plugin.c_str(), false)) continue;   // (just switched off: its stop() may still have to run)
        m.hide.insert(m.hide.end(), p.hide.begin(), p.hide.end());
        for (const MenuJsonItem& got : p.add) {
            MenuItem item;
            item.id = got.shown;   // (got.id, for the click, can be a new one each time)
            item.label = got.label;
            item.icon = got.icon;
            item.danger = got.danger;
            item.disabled = got.disabled;
            item.after = got.after;
            item.action = [name = p.plugin, id = got.id](uint64_t) { post([name, id] { call_cinder("menuAction", {name, id}); }); };
            m.add.push_back(std::move(item));
        }
    }
}

void cinder_js_start() {
    unsaved::listen(&say_unsaved);
    if (!g_ctx) {   // JS off (no runtime, no data folder, cinder.js failed): no thread runs jobs
        g_startup.end();
        js_queue_close(jsq());
        return;
    }
    // The open chat pane's channel (SelectedChannelStore; js/cinder/stores.js).
    ui_inject_set_channel_listener([](uint64_t id, bool pointed) {
        std::string s = std::to_string(id);
        post([s, pointed] { call_cinder("paneChannel", {s, pointed ? "1" : ""}); });
    });
#ifdef _WIN32
    // The window's title says what is open also when that has no chat (core/page_title.cpp). After the pane's listener.
    { extern void page_title_listen(void (*)(const std::string&)); page_title_listen([](const std::string& t) {
        post([t] { call_cinder("pageTitle", {t}); });
    }); }
#endif
#ifdef __linux__
    // Where Phoenix says you are, also when that has no chat (platform/linux/open_channel.cpp).
    { extern void open_channel_listen(void (*)(uint64_t)); open_channel_listen([](uint64_t id) {
        std::string s = id ? std::to_string(id) : std::string();
        post([s] { call_cinder("openChannel", {s}); });
    }); }
#endif
    // The lock is taken per plugin, so clicks, menus and REST bodies are not held up for the whole
    // sync; a READY that arrives meanwhile (or since the plugins were loaded) waits for every plugin
    // to start (g_startup), rather than being rewritten by the few started so far. The message menu
    // patches below go in after: READY doesn't wait for them.
#if defined(_M_ARM64)
    // Windows ARM64: hostInfo's hookFeatures were read at load, before the hooks went in. Read them
    // again now, and set the cards' reasons from that, before any plugin starts.
    {
        JsScope js(1000);
        call_cinder("hostReread", {});
        json list = json::parse(json_from_js(call_cinder("describe", {})), nullptr, false);
        // (each entry on its own: a user's plugin file may have changed describe(), core/arm64_reasons.h)
        const size_t left_out = arm64_reasons::each(list, [](const std::string& name, const std::string* why) {
            cinder_plugin_set_arm64_off(name, why ? keep(*why) : nullptr);
        });
        if (left_out) vp_log("js: %zu of describe()'s entries are not plugins as expected, left out of the ARM64 reasons", left_out);
    }
#endif
    uint64_t t0 = plat::now_ms();
    vp_log("js: starting the plugins, %llu ms after they were loaded (Cinder's hooks went in meanwhile)",
           (unsigned long long)(t0 - g_loaded_ms));
    plugins_lack();
    g_startup.begin();
    sync_plugins();
    g_startup.end();
    vp_log("js: plugins started in %llu ms", (unsigned long long)(plat::now_ms() - t0));
    g_early_events.told();
    // Every JS plugin may patch the message menu (contextMenus.message or addContextMenuPatch): one patch for all of them.
    context_menu_add_message_patch("", js_message_menu, "js");
    plat::start_thread(1 << 20, js_thread);
    cinder_watch_user_plugins();
}

// The items plugins add to a menu Phoenix builds natively (ui/nav_menus.cpp), by Vencord navId:
// JSON [{plugin, id, label, icon, danger, disabled}]. a/b are the menu's target ids (user + guild, channel, guild).
std::string cinder_js_nav_menu(const char* nav, uint64_t a, uint64_t b) {
    if (!g_ctx) return "";
    JsScope js(250);
    return json_from_js(call_cinder("navMenu", {nav, a ? std::to_string(a) : std::string(), b ? std::to_string(b) : std::string()}));
}

// A click on a plugin's item in one of those menus: runs its action on the JS thread.
void cinder_js_menu_action(const std::string& plugin, const std::string& id) {
    post([plugin, id] { call_cinder("menuAction", {plugin, id}); });
}

// A profile opens in the UI click itself. Check the same action as menuAction without running
// it or any pending jobs. If JS is busy, leave the profile closed.
bool cinder_js_menu_action_current(const std::string& plugin, const std::string& id) {
    if (!g_ctx || !g_mu.lock_for(20)) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20, JsWork::paint);
    return call_cinder("menuActionCurrent", {plugin, id}) == "true";
}

DecoRetry g_deco_retry;
void cinder_refresh_decorations(bool can_wait) {
    const uint32_t gen = g_deco_gen.fetch_add(1) + 1;
    if (!can_wait) g_deco_retry.changed(gen);
    if (!g_deco_asked.load()) return;
#ifdef __linux__
    if (can_wait) { modal_redraw_later(); return; }
#elif defined(_WIN32)
    // Phoenix draws a row again itself for what can wait (a presence). For the rest its cached lists have to be built again.
    if (!can_wait) {
        member_rows_changed();
        if (modal_refresh_views()) return;
    }
#else
    (void)can_wait;
#endif
    native_page_request_redraw();
}

// A member or DM row got no answer because JS was busy (ui/member_row.cpp, ui/dm_row.cpp).
void cinder_deco_missed(uint32_t had) {
    if (!g_deco_retry.missed(had)) return;
    vp_log("rows: plugins were busy when a row asked what to show, drawing again");
#ifdef _WIN32
    member_rows_changed();
    if (modal_refresh_views()) return;
#endif
    native_page_request_redraw();
}

// The decorator caches' generation: an answer cached under an older one is asked for again.
uint32_t cinder_deco_gen() {
    if (!g_deco_asked.load(std::memory_order_relaxed)) g_deco_asked = true;
    return g_deco_gen.load();
}

// Text plugins add after the time in a message's header (ui/message_header.cpp). Called while
// Phoenix draws, so it never waits. A busy runtime lets the header reuse a compatible answer.
bool cinder_js_message_decoration(uint64_t message_id, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    std::string id = std::to_string(message_id);
    json message = json::parse(msglog_message_json(id), nullptr, false);
    if (!message.is_object()) message = {{"id", id}};
    JsScope js(20);
    out = call_cinder("messageDecoration", {message.dump(), tooltip_hover_ready() ? "1" : "0"});
    return true;
}

// A click on a channel in the channel list, from the UI thread (ui/channel_click.cpp); clicks: 0 for the
// keyboard or a screen reader. True when a plugin's onChannelClick prevented it.
bool cinder_js_channel_click(uint64_t channel_id, int clicks) {
    if (!g_ctx) return false;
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
// files: whether the message has files (1, 0), -1 when that isn't known.
int cinder_js_pre_send(const std::string& text, uint64_t channel_id, int files) {
    if (!g_ctx) return 0;
    if (!enter_lock()) return enter_no_answer(text) ? 1 : 0;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    bool threw = false;
    {
        // Phoenix's UI thread: short. A protecting listener's promise gets 50 ms more (waitIO extends
        // the budget), then the run goes on in the background with the message kept in the box.
        JsScope js(100);
        std::string r = call_cinder("preSend", {text, std::to_string(channel_id), files < 0 ? "" : files ? "1" : "0"}, &threw);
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
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    std::string id = std::to_string(message_id);
    json message = json::parse(msglog_message_json(id), nullptr, false);
    if (!message.is_object()) message = {{"id", id}};
    JsScope js(20);
    out = call_cinder("messageAuthorName", {message.dump(), name});
    return true;
}

// The name above a reply (plugins/replyTimestamp/native.cpp), of the message it answers: plugins' messageReplyName. "" keeps
// Phoenix's. ReplyTimestamp itself is left out: its time is added there. As above, false when JS is busy.
bool cinder_js_message_reply_name(uint64_t answered_id, uint64_t author_id, uint64_t reply_id, const std::string& name, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    const std::string id = std::to_string(answered_id);
    json message = json::parse(msglog_message_json(id), nullptr, false);
    if (!message.is_object()) message = {{"id", id}};
    if (author_id && !message.contains("author")) message["author"] = {{"id", std::to_string(author_id)}};
    JsScope js(20);
    out = call_cinder("messageReplyName", {message.dump(), name, json{{"id", std::to_string(reply_id)}}.dump(), "ReplyTimestamp"});
    return true;
}

// The colour of that name: plugins' userColor("author", { guildId, userId, name, colored }), colored:
// Phoenix has a role colour for it. As above. rgb: 0xRRGGBB, -1 to keep Phoenix's, -2 author not known yet.
bool cinder_js_author_color(uint64_t message_id, const std::string& name, bool colored, int32_t* rgb) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    std::string id = std::to_string(message_id);
    json message = json::parse(msglog_message_json(id), nullptr, false);
    if (!message.is_object()) message = {{"id", id}};
    JsScope js(20, JsWork::paint);
    std::string r = call_cinder("authorColor", {message.dump(), name, colored ? "1" : ""});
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

// The name in such a row (guild, channel 0) or in a DM list row (channel, guild 0; user 0: not known): plugins'
// listUserName. "" keeps Phoenix's. As above, false when the JS thread is busy.
bool cinder_js_row_name(unsigned long long guild, unsigned long long channel, unsigned long long user, const std::string& shown, std::string& out) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20);
    auto id = [](unsigned long long v) { return v ? std::to_string(v) : std::string(); };
    out = call_cinder("rowName", {id(guild), id(channel), id(user), shown});
    return true;
}

// The colour of the name in a member list row: plugins' userColor("memberList", ..). As cinder_js_author_color.
bool cinder_js_row_color(unsigned long long guild, unsigned long long user, const std::string& shown, bool colored, int32_t* rgb) {
    if (!g_ctx || !g_mu.try_lock()) return false;
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    JsScope js(20, JsWork::paint);
    std::string r = call_cinder("rowColor", {std::to_string(guild), std::to_string(user), shown, colored ? "1" : ""});
    if (r == "?") return false;
    *rgb = r.empty() ? -1 : (int32_t)strtol(r.c_str(), nullptr, 10);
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
    JsScope js(10);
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
    if (!g_ctx) return {};
    std::string id = std::to_string(message_id);
    json message = json::parse(msglog_message_json(id), nullptr, false);
    if (!message.is_object()) message = {{"id", id}};
    JsScope js(250);
    return call_cinder("messageClick", {message.dump(), std::to_string(clicks), keys});
}

// A guarded block on this thread faulted (core/seh.h). If it was inside JS, JS never runs again in
// this session: every entry point answers as if no plugin wanted anything, except that what a
// protecting plugin would check is refused (core/http_guard.h, Enter), and the lock is let go,
// so nobody waits for it for good. Does nothing otherwise. Nothing of QuickJS is freed: it may have
// been left half way through a change.
bool cinder_js_after_fault() { return g_mu.abandon(); }

void cinder_js_last_jobs() {
    const JsDeadline saved = g_deadline;
    const uint64_t end = js_clock_ms() + 2000;
    JSContext* c;
    while (!g_mu.dead() && js_clock_ms() < end) {
        g_deadline = JsDeadline::in(1000);   // each its own: one that hangs doesn't take the time of the next
        const int r = js_inside(g_mu, [&] { return JS_ExecutePendingJob(g_rt, &c); });
        if (r == 0) break;
        if (r < 0) log_exception("promise job");
    }
    g_deadline = saved;
}

static bool flux_wanted(const std::string& type) {
    if (!g_flux_any) return false;
    std::lock_guard<std::mutex> lk(g_flux_mu);
    return wanted_locked(type, false);
}

void cinder_js_gateway_event(const std::string& type, const uint8_t* frame, size_t len) {
    if (type.empty() || type == "(no t)") return;   // (HELLO, heartbeat answers: no event)
    // starting: the plugins haven't all started, and one may ask for this type in its start(), so whether it is wanted is
    // asked when its job runs (they have started by then), not now.
    const bool starting = g_startup.running();
    if (starting ? !g_early_events.room(len) : !flux_wanted(type)) return;
    // One copy (megabytes for READY), moved into the job: this runs on Phoenix's gateway thread.
    auto text = std::make_shared<std::string>((const char*)frame, len);
    if (std::string secret; type == "READY" && !token_guard::hide_ready(text.get(), &secret)) {
        vp_log("js: READY not handed to plugins, it isn't as expected");
        return;
    }
    if (len < kFluxSlicedFrameBytes) {
        // Its store update may run early, from a gateway rewrite (js_feed_ahead): id ties it to this
        // job, which then hands the event to the plugins without feeding the stores again.
        static std::atomic<uint64_t> ids{0};
        std::string id = std::to_string(++ids);
        js_post(jsq(), [type, text, id, starting] { if (!starting || flux_wanted(type)) call_cinder("flux", {type, *text, id}); }, true,
                [type, text, id, starting] { if (!starting || flux_wanted(type)) call_cinder("feedEarly", {id, type, *text}); });
        return;
    }
    // A big one (READY: megabytes) in slices of a few ms, each a call of its own, and a thread that
    // waits for the JS lock (a gateway rewrite, a click) goes first between two (core/flux_slices.h).
    // Each call has the budget the whole job had: a handler that ran before runs now.
    js_post(jsq(), [type, text, starting] {
        if (starting && !flux_wanted(type)) return;
        static std::atomic<unsigned> n_sliced{0};
        uint64_t t0 = plat::now_ms();
        unsigned calls = 0, yields = 0;
        auto call = [&](const char* fn, std::initializer_list<std::string> args) {
            calls++;
            JsScope js(5000);
            return call_cinder(fn, args);
        };
        auto between = [&] { yields += js_yield_between(); };
        if (!flux_in_slices(type, *text, call, between)) call_cinder("flux", {type, *text});
        unsigned n = ++n_sliced;
        if (n <= 3 || (n & (n - 1)) == 0)   // first few, then powers of two
            vp_log("js: %s (%zu bytes) handed over in %u calls in %llu ms, %u time(s) let a waiting thread in first",
                   type.c_str(), text->size(), calls, (unsigned long long)(plat::now_ms() - t0), yields);
    }, true);
}

bool cinder_js_wants(const std::string& key) {
    if (!g_icpt_any || !g_ctx) return false;
    std::lock_guard<std::mutex> lk(g_flux_mu);
    return wanted_locked(key, true);
}

// A link Phoenix is about to open: plugins' onOpenLink. "CANCEL", a replacement URL, or "" (unchanged).
std::string cinder_js_open_link(const std::string& url) {
    if (!g_ctx) return {};
    JsScope js(200);
    return call_cinder("openLink", {url});
}

// What was left out of a page of messages when its time was up (js/cinder.js restOfPage): on the JS thread, each part with
// the limit of a request and a turn of its own, so Discord's threads get the JS lock in between.
static void rest_of_page(int parts = 0) {
    if (parts < 200) post([parts] {
        JsScope js(kJsRequestBudgetMs, JsWork::task);
        bool cut = false;
        if (call_cinder("httpRest", {}, &cut) == "more" || cut) rest_of_page(parts + 1);
    });
}

// A REST request body ("req:METHOD /route") or response body ("res:METHOD /route") for JS plugins'
// httpRequest / httpResponse handlers. asked: the URL Phoenix built when a "url:" handler replaced
// it (path is what was sent), else "". Returns the replacement body, or "" to keep it.
constexpr uint32_t kHttpStartupWaitMs = 1000;
std::string cinder_js_http(const std::string& key, const std::string& path, int status, const std::string& body,
                           const std::string& asked, const std::string& request_id) {
    if (!cinder_js_wants(key)) return {};
    if (!token_guard::key_is_logout(key, path)) {
        if (token_guard::key_is_private(key, path)) return {};
    } else {   // told, nothing more: no body, no answer
        auto tell = [key] { call_cinder("http", {key, "/auth/logout", "0", "{}", ""}); };
        if (!g_mu.lock_for(kHttpStartupWaitMs)) { post(tell); return {}; }   // (JS still starting)
        std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
        JsScope js(kJsRequestBudgetMs, JsWork::task);
        tell();
        return {};
    }
    // While JS starts, the JS lock can be held for seconds (cinder_js_init loads every plugin under
    // it, a plugin's start may take its 3 s or more): a request waits at most kHttpStartupWaitMs on Phoenix's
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
    JsScope js(kJsRequestBudgetMs, JsWork::task);   // runs on Phoenix's HTTP task: keep it short
    // Cut off by its time budget, or failed in cinder.js: what cinder.js said holds by then
    // (__native.httpFallback: refused while a protecting plugin is due, else what those left),
    // never the body as it came once a protecting plugin changed it. Under the JS lock.
    std::string fallback = http_guard_default(g_http_guarded, key, body);   // (until cinder.js says one)
    std::string* outer = g_http_fallback;
    g_http_fallback = &fallback;
    bool threw = false;
    std::string out = call_cinder("http", {key, path, std::to_string(status), body, asked, request_id}, &threw);
    g_http_fallback = outer;
    if (threw && key == "res:GET /channels/:id/messages") rest_of_page();
    if (threw && !fallback.empty() && key.rfind("res:", 0) == 0) {
        const std::string route = cinder_log_route(key.substr(key.find(':') + 1));
        vp_log("http %s: cut off or failed; goes on with what the plugins had finished", route.c_str());
        out = std::move(fallback);
    } else if (threw && !fallback.empty()) {
        const std::string route = cinder_log_route(key.substr(key.find(':') + 1));
        vp_log("http %s: cut off or failed; sent as the protecting plugins left it (or refused)", route.c_str());
        // (a refused message says why, from the JS thread, once this call is through)
        // After a fault cinder.js can't: said once at the fault (js_thread), then again only when what the user sent
        // is refused, not for each request that Discord sends by itself.
        const bool dead = g_mu.dead();
        if (dead && fallback == "{}" && http_guard_user_sent(key)) say_js_stopped();
        else if (!dead && fallback == "{}") post([key] { call_cinder("httpCutOff", {key}); });
        out = std::move(fallback);
    }
    return key.rfind("res:", 0) == 0 ? json_for_phoenix(std::move(out)) : out;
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

// How long an outgoing command waits for the JS lock, and may then take in JS (core/js_budget.h: longer on a busy Linux
// computer). Phoenix sends its heartbeats from the same task, so nothing here waits longer, but for IDENTIFY while the plugins
// start (js_lock.h kIdentifyStartupWaitMs).
constexpr uint32_t kGatewaySendBudgetMs = 100;
static JsFrameWait g_frame_wait;   // (core/js_lock.h)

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

// For the plugins to be loaded, and then to start if one that is on changes IDENTIFY. (One that asks for it only in its start
// isn't known here.) Within kIdentifyStartupWaitMs.
static void identify_waits() {
    const uint64_t t0 = plat::now_ms();
    const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(kIdentifyStartupWaitMs);
    g_startup.wait_loaded(until);
    bool wanted = !g_plugins_loaded.load(std::memory_order_acquire);   // (JS is off, or the time is over)
    if (!wanted) {
        std::lock_guard<std::mutex> lk(g_flux_mu);
        wanted = rewrites_locked("send:2");   // (Cinder's own stores only watch it)
    }
    const bool over = !wanted || g_startup.wait_until(until);
    vp_log("js: IDENTIFY waited %llu ms for the plugins to %s%s", (unsigned long long)(plat::now_ms() - t0), wanted ? "start" : "load",
           over ? "" : " and went on before all of them had");
}

// Outgoing gateway command (op) to the main gateway: new frame text, or "" to send it as is.
// As a waiter for the lock it goes before the JS thread's next job (core/js_lock.h). When JS stays busy, or is cut off,
// the command goes on without the plugins; a presence that one of them protects goes without its activities then
// (core/presence_guard.h), also when that plugin isn't loaded or started yet, or failed (cinder.js: "HOLD"). IDENTIFY waits
// for the plugins' startup first (identify_waits). No other command does: a RESUME and heartbeats go on at once.
std::string cinder_js_gateway_send(int op, const uint8_t* frame, size_t len) {
    const std::string type = "send:" + std::to_string(op), text((const char*)frame, len);
    if (op == 2 && g_startup.running()) identify_waits();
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
    std::string shown = text, secret, res;   // shown: what JavaScript gets (core/token_guard.h)
    bool unchecked = true;
    const char* why = "the plugins were busy";
    if (!token_guard::hide_command(op, &shown, &secret)) {
        why = "it isn't as expected";
        if (op == 2) cinder_health("startup", "IDENTIFY", false, "went on without the plugins: it isn't as expected");
    } else if (g_frame_wait.lock_for(g_mu)) {
        std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
        unchecked = false;
        JsScope js(kGatewaySendBudgetMs, JsWork::task);
        res = call_cinder("intercept", {type, shown}, &unchecked);
    }
    if (res.compare(0, 4, "HOLD") == 0) { unchecked = true; why = "a plugin wasn't ready or failed"; res.erase(0, 4); }
    if (res == "DROP") res.clear();   // a command cannot be dropped, only changed
    if (!res.empty() && !token_guard::restore_command(op, &res, secret)) {
        res.clear();
        unchecked = true;
        why = "the plugins' answer can't be sent";
        if (op == 2) cinder_health("startup", "IDENTIFY", false, "went on without the plugins: their answer can't be sent");
    } else if (op == 2 && !unchecked) cinder_health("startup", "IDENTIFY", true);
    if (unchecked) vp_log("js: gateway command %d went on without all of the plugins' changes: %s", op, why);
    if (!unchecked || !guarded) return res;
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

// The JS lock for a rewrite on Phoenix's gateway task, waited for at most wait_ms (js_gateway_wait_ms; less after a wait
// in vain, JsFrameWait):
// a timed wait that ends when the lock is let go, and the JS thread lets a waiting rewrite in before
// its next job. False: JS stayed busy (one job ran past the wait) and the frame goes to Phoenix
// unchanged. READY waits for the plugins' startup first, and for the lock, all within
// kReadyStartupWaitMs (js_lock_after_startup; the startup part is not in the reported wait).
// CINDER_DIAG reports the waits; READY's are kept apart.
static std::atomic<uint32_t> g_gw_wait_max_us{0}, g_gw_ready_wait_max_us{0}, g_gw_waits{0}, g_gw_skipped{0};
static bool gateway_lock(const std::string& type, uint32_t wait_ms, bool ready, bool rewrites = false) {
    uint32_t us = 0;
    bool got = rewrites && !ready ? g_frame_wait.lock_for(g_mu, &us) : g_mu.lock_for(wait_ms, &us);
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

constexpr char kPartsAnswer[] = "PARTS";   // cinder.js interceptParts: a list for json_parts::put follows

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
            for (const std::string& n : names) list += (list.empty() ? "" : ", ") + n;
            if (!g_plugins_loaded.load(std::memory_order_acquire)) list = "all of them, still being loaded";
            else if (list.empty()) list = "(the one starting then)";
            // (told once READY has the JS lock, or gave up on it: no plugin starts meanwhile)
            vp_log("js: %s waited %llu ms for the plugins to start and went on without: %s (they still read it, but "
                   "change only the next one: a reconnect or a restart)", type.c_str(), (unsigned long long)(plat::now_ms() - t0), list.c_str());
            cinder_health("startup", type.c_str(), false, "went on before these plugins had started: " + list);
        };
        if (!js_lock_after_startup(g_startup, g_mu, kReadyStartupWaitMs, take, missed)) return {};
        if (!g_ctx) { g_mu.unlock(); return {}; }   // JS didn't start: nothing to rewrite it
        if (held && !late) {
            vp_log("js: %s waited %llu ms for the plugins to start", type.c_str(), (unsigned long long)(plat::now_ms() - t0));
            cinder_health("startup", type.c_str(), true);
        }
        if (held && !wanted_now(type)) { g_mu.unlock(); return {}; }
    } else if (!gateway_lock(type, js_gateway_wait_ms(false, rewrites), false, rewrites)) return {};
    std::lock_guard<JsLock> lk(g_mu, std::adopt_lock);
    // The stores first take the events queued ahead of this one (bounded; core/js_lock.h js_feed_ahead).
    js_feed_ahead(g_mu, jsq(), [](const std::function<void()>& feed) {
        JsScope js(kGatewayRewriteBudgetMs, JsWork::task);
        feed();
    });
    std::string text((const char*)frame, len), secret, res;
    if (ready && !token_guard::hide_ready(&text, &secret)) {
        vp_log("js: READY not handed to plugins, it isn't as expected");
        return {};
    }
    {
        // runs on Phoenix's gateway task: keep it short
        bool cut = false;
        auto ask = [&](const char* fn) {
            res = call_cinder(fn, {type, text}, &cut);
            if (res.rfind(kPartsAnswer, 0) != 0) return;
            std::string whole;   // only what changed in a big one: put into its text, or all of it anew when that has no place for it
            const bool put = json_parts::put(text, std::string_view(res).substr(sizeof kPartsAnswer - 1), &whole);
            res = call_cinder("partsDone", {put ? "1" : ""}, &cut);
            if (put) res = std::move(whole);
        };
        {
            JsScope js(ready ? kGatewayReadyBudgetMs : kGatewayRewriteBudgetMs, ready ? JsWork::all : JsWork::task);
            ask("interceptParts");
        }
        if (cut && ready && res.empty() && !g_mu.dead()) {   // once more without the plugin that took too long (cinder.js knows which)
            JsScope js(kGatewayReadyAgainMs);
            ask("interceptAgain");
        }
    }
    res = json_for_phoenix(std::move(res));
    if (res.empty()) return {};
    if (res != "DROP") {
        if (token_guard::restore_event(std::string_view((const char*)frame, len), &res, shown)) return res;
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
