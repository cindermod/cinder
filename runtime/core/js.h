#pragma once
#include <cstdint>
#include <string>
// JS plugin runtime (core/js.cpp). Plugins are Vencord-style ES modules; see js/cinder.js.

// Creates the runtime, evaluates the embedded API and every plugin (built-in + user_dir), and adds
// them to the plugin registry. Call before the settings window starts (it lists the registry).
bool cinder_js_init(const std::wstring& user_dir);
// After the core hooks: registers JS context menu patches, starts enabled plugins and the JS thread.
void cinder_js_start();
// Every inbound gateway dispatch (raw frame JSON); queued to plugins' flux handlers if any wants it.
void cinder_js_gateway_event(const std::string& type, const uint8_t* frame, size_t len);
// Whether a JS plugin registered this interceptor key ("send:3", "req:POST /channels/:id/messages", ...).
bool cinder_js_wants(const std::string& key);
// REST body for JS http handlers (key "req:..." or "res:..."): replacement body, or "" to keep it.
std::string cinder_js_http(const std::string& key, const std::string& path, int status, const std::string& body);
// Outgoing gateway command (main gateway only): replacement frame text, or "" to keep it.
std::string cinder_js_gateway_send(int op, const uint8_t* frame, size_t len);
// Gives JS gateway interceptors (plugin `gateway` handlers) a dispatch before Phoenix sees it.
// Returns the replacement frame, or "" to leave it unchanged.
std::string cinder_js_gateway_rewrite(const std::string& type, const uint8_t* frame, size_t len);
