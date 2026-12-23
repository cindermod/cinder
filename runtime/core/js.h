#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include "core/gateway_events.h"
// JS plugin runtime (core/js.cpp). Plugins are Vencord-style ES modules; see js/cinder.js.

// Creates the runtime, evaluates the embedded API and every plugin (built-in + user_dir), and adds
// them to the plugin registry. Call before the settings window starts (it lists the registry).
bool cinder_js_init(const std::filesystem::path& user_dir);
// After the core hooks: registers JS context menu patches, starts enabled plugins and the JS thread.
void cinder_js_start();
// In the fallback of a guarded block (core/seh.h) that JS may have run in: if this thread faulted
// inside JS, turns JS off for the session and lets its lock go. True: it did.
bool cinder_js_after_fault();
// Every inbound gateway dispatch (raw frame JSON); queued to plugins' flux handlers if any wants it.
void cinder_js_gateway_event(const std::string& type, GatewayText& frame);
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
// REST body for JS http handlers (key "req:..." or "res:..."): replacement body, or "" to keep it.
std::string cinder_js_http(const std::string& key, const std::string& path, int status, const std::string& body,
                           const std::string& asked = std::string());
// Outgoing gateway command (main gateway only): replacement frame text, or "" to keep it.
std::string cinder_js_gateway_send(int op, const uint8_t* frame, size_t len);
// A presence (op 2, 3) went out as it came although it should have been changed: logs it and tells the user.
void cinder_js_presence_unchecked(int op, const char* why);
// Gives JS gateway interceptors (plugin `gateway` handlers) a dispatch before Phoenix sees it.
// Returns the replacement frame, or "" to leave it unchanged. *shown: the replacement as plugins may
// see it, "" where that is the same text (core/token_guard.h).
std::string cinder_js_gateway_rewrite(const std::string& type, const uint8_t* frame, size_t len, std::string* shown);
// CINDER_DIAG: rewrites that waited for the JS lock and the longest wait (other events, READY) since
// the last call, and how many gave up (the frame went on unchanged) since start.
void cinder_js_gateway_wait_stats(unsigned* waits, double* max_ms, double* ready_max_ms, unsigned* skipped);
