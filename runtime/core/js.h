#pragma once
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <string>
// JS plugin runtime (core/js.cpp). Plugins are Vencord-style ES modules; see js/cinder.js.

// Creates the runtime, evaluates the embedded API and every plugin (built-in + user_dir), and adds
// them to the plugin registry. Call before the settings window starts (it lists the registry).
// Before the gateway hooks go in: a READY from here waits for JS to be set up and the plugins to start, and so does an
// IDENTIFY that a plugin changes.
void cinder_js_expect();
// They won't start: Cinder's own start failed. Nothing waits for them any more.
void cinder_js_not_started();
// Discard cached plugin text after restoring a backup, even if all the same plugins are on.
void cinder_refresh_decorations(bool can_wait = false);
// The plugins are still being started (from cinder_js_expect or cinder_js_init until cinder_js_start is done).
bool cinder_js_starting();
// Waits at most ms for that to end: true when it has (also when JS failed to start).
bool cinder_js_wait_started(uint32_t ms);
bool cinder_js_init(const std::filesystem::path& user_dir);
// Development mode was toggled or loaded. Prepare editor files once, off the UI thread.
void cinder_sync_dev_files(bool startup = false);
// Makes a plugin to begin with. The name of its folder, or "".
std::string cinder_new_plugin();
// The plugins folder is there: from now on Cinder notices what changes in it. Again and again is fine. True when that began now.
bool cinder_watch_user_plugins();
// The switch for live reload on a user plugin's page. On: it is asked about first.
void cinder_end_live_reload();
void cinder_user_plugin_live(const std::string& name, bool on);
// "Remove" on a user plugin's page: asks, then moves its files to userplugins-removed.
void cinder_user_plugin_remove(const std::string& name, const std::string& expected);
// "Use Mine" and "Use Cinder's" on the page of a plugin of Cinder's that the user replaced (userplugins::Loader::use).
void cinder_user_plugin_swap(const std::string& name, bool mine);
// The button of a user plugin with C++ on its page: asks there, and builds it after a yes (core/native_plugins.h).
enum class NativeClick { build, yes, no };
void cinder_user_plugin_native(const std::string& name, NativeClick what);
// Before cinder_install_native_patches: loads what was built of the C++ of the user's plugins.
void cinder_user_native_start();
// "Add Plugin": the system's file window, then the file is in the plugins folder and Cinder asks about it.
void cinder_add_plugin();
// "Add from a Link", and "Check for an Update" of a plugin that came from one (name).
// A download stays in memory until a click on the native Plugins page or on the plugin's own.
struct PluginDownload {
    uint32_t id = 0;
    std::string file, host;
    bool update = false;
    std::string plugin;   // whose update it is, "" for a new one: its page shows the question too
};
PluginDownload cinder_download_review();
void cinder_download_answer(uint32_t id, bool save);
void cinder_add_plugin_link(const std::string& name = "");
// Before Cinder ends Discord from a native function that JS called: runs what the code of this turn left to run (the DataStore
// hands its data to the file writer there). A job that goes on for a second is cut off, and after two seconds no other begins.
void cinder_js_last_jobs();
// After the core hooks: registers JS context menu patches, starts enabled plugins and the JS thread.
void cinder_js_start();
// In the fallback of a guarded block (core/seh.h) that JS may have run in: if this thread faulted
// inside JS, turns JS off for the session and lets its lock go. True: it did.
bool cinder_js_after_fault();
// The one account that was connected when a gateway event arrived, as Connections::sole says it. Zeros: there was none, or
// more, or somebody signed in.
struct EventAccounts { uint64_t accounts = 0, client = 0; };
// Every inbound gateway dispatch (raw frame JSON); queued to plugins' flux handlers if any wants it. arrived: from
// cinder_js_gateway_rewrite, which saw it first.
void cinder_js_gateway_event(const std::string& type, const uint8_t* frame, size_t len, const EventAccounts& arrived = {});
// Whether a JS plugin registered this interceptor key ("send:3", "req:POST /channels/:id/messages", ...).
bool cinder_js_wants(const std::string& key);
// Opens a link with no plugins in between (core/links.cpp).
void cinder_open_url_direct(const std::string& url);   // UTF-8
// True if the key is held, or was pressed in Phoenix's window within the last `ms` (core/links.cpp).
bool cinder_key_pressed_within(int vk, unsigned ms);
// Plugin keybinds (core/links.cpp): a wanted combo (mods 1 ctrl, 2 shift, 4 alt) pressed in
// Phoenix's window is swallowed and passed to the listener. Wants are counted: on/off pairs.
void cinder_key_want(int vk, int mods, bool on);
void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat));
// A link Phoenix is about to open: "" to open it, "CANCEL" to not, or another URL to open instead.
std::string cinder_js_open_link(const std::string& url);
// Only joins and attachment reservations need to pair a request with its reply.
// One local number per request, including simultaneous requests to the same address.
inline std::string cinder_http_request_id(const std::string& route) {
    if (route != "POST /channels/:id/attachments" && route != "POST /invites/:code" && route != "POST /invites/:id" &&
        route != "PUT /guilds/:id/members/@me") return {};
    static std::atomic<uint64_t> next{0};
    return std::to_string(++next);
}
// REST body for JS http handlers (key "req:..." or "res:..."): replacement body, or "" to keep it.
std::string cinder_js_http(const std::string& key, const std::string& path, int status, const std::string& body,
                           const std::string& asked = std::string(), const std::string& request_id = std::string());
// Outgoing gateway command (main gateway only): replacement frame text, or "" to keep it.
// cinder_js_gateway_out is what the gateway hooks call: cinder_js_gateway_send (the plugins) and
// then, for an IDENTIFY, identify_full (core/identify_state.h).
std::string cinder_js_gateway_send(int op, const uint8_t* frame, size_t len);
// Every command that leaves over a websocket (ws: its address), before anything else is done with it, and a websocket that
// is closed. For core/connections.h: whose login a READY answers, how many accounts are connected.
void cinder_js_gateway_sent(const void* ws, int op, const uint8_t* text, size_t len);
void cinder_js_gateway_closed(const void* ws);
// Whether a change that was asked for under this number may be sent now, or has to wait as an account signs in (else it is
// refused), and Phoenix's REST client as it sends a request of its own (since: the epoch from before it was read).
// core/connections.h.
enum class ChangeTurn { refused, go, wait };
ChangeTurn cinder_js_change_turn(uint64_t number);
uint64_t cinder_js_accounts_epoch();
void cinder_js_rest_client_seen(uint64_t since, const void* client);
// The notice bar is drawn for (a, b), UI thread: core/account_check.h (CINDER_DIAG=1 only).
void cinder_js_notice_scope(uint64_t a, uint64_t b);
struct AccountsUp { uint64_t only; bool several, unsure, any; };   // Connections::Shown
AccountsUp cinder_js_accounts_up();
// A presence (op 2, 3) went out as it came although it should have been changed: logs it and tells the user.
void cinder_js_presence_unchecked(int op, const char* why);
std::string cinder_js_gateway_out(int op, const uint8_t* frame, size_t len);
// Gives JS gateway interceptors (plugin `gateway` handlers) a dispatch before Phoenix sees it.
// Returns the replacement frame, or "" to leave it unchanged. *shown: the replacement as plugins may
// see it, "" where that is the same text (core/token_guard.h).
std::string cinder_js_gateway_rewrite(const std::string& type, const uint8_t* frame, size_t len, std::string* shown, EventAccounts* arrived = nullptr);
// CINDER_DIAG: rewrites that waited for the JS lock and the longest wait (other events, READY) since
// the last call, and how many gave up (the frame went on unchanged) since start.
void cinder_js_gateway_wait_stats(unsigned* waits, double* max_ms, double* ready_max_ms, unsigned* skipped);
