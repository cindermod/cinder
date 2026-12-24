#pragma once
// REST requests that wait for the plugins' start (core/http.cpp): only a request a plugin that
// protects it guards, and only while that plugin is on in the settings. Everything else (the
// login, /gateway, messages, every other route) goes at once. The plugins aren't loaded yet when
// the first requests go, so the list is Cinder's own, by route as js/cinder.js names it. Read
// receipts (POST /channels/:id/messages/:id/ack) aren't on it: no plugin protects them yet.
#include <string>

struct RestHold { const char* route; const char* plugin; };
constexpr RestHold kRestHolds[] = {
    {"POST /channels/:id/typing", "SilentTyping"},   // that you are typing
};

// The plugin a request with this route waits for, or nullptr. enabled(name): on in the settings.
template <class Enabled>
const char* rest_hold_for(const std::string& route, Enabled&& enabled) {
    for (const RestHold& h : kRestHolds)
        if (route == h.route && enabled(h.plugin)) return h.plugin;
    return nullptr;
}
