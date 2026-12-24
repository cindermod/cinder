#pragma once
// The fallback a request call starts with in core/js.cpp's cinder_js_http, before any JavaScript of
// it runs: a call cut off by its time budget (or failing) that early sends this, not the request as
// it came. js/cinder.js (noteGuarded) lists the request routes a plugin that protects something is
// on for: "refuse" (a message or an edit: "{}", which Discord turns down), "names" (the upload
// slot: its files as "file", the spoiler mark kept; no ending, as that rule is cinder.js's own) or
// "block" (a "block:" call: "BLOCK", the request is never started).
// Any other route, or a body that can't be read: "" (as it came). Once JavaScript runs, cinder.js
// says the fallback itself (__native.httpFallback).
// Two refused routes carry more than what is checked (js/@api/MessageEvents.js): POST /interactions is a slash command
// only with type 2 (a button, a menu, a form and the suggestions while typing are other types), but with files
// AnonymiseFileNames checks every type, and POST .../threads carries a text only with a message (a forum post). The rest
// goes as it came, also after a fault in JavaScript (core/js.cpp uses this then). That fits Cinder's own plugins: what a
// user's own protecting plugin checks with a handler of its own on these two routes isn't covered. A body that can't be read safely (not JSON: also a multipart one with files, or none)
// is refused.
#include <string>
#include <unordered_map>
#include "json.hpp"

inline std::unordered_map<std::string, std::string> http_guard_parse(const std::string& text, bool* ok = nullptr) {
    std::unordered_map<std::string, std::string> out;
    if (ok) *ok = false;
    try {
        nlohmann::json j = nlohmann::json::parse(text);
        if (!j.is_object()) return out;
        for (auto it = j.begin(); it != j.end(); ++it)
            if (it.value().is_string()) out[it.key()] = it.value().get<std::string>();
        if (ok) *ok = true;
    } catch (...) { out.clear(); }
    return out;
}

// Whether a refused request of these routes may carry what a protecting plugin of Cinder's checks (MessageEvents.js,
// AnonymiseFileNames). Not covered: a user's own protecting plugin with its own handler on these two routes.
inline bool http_guard_checked(const std::string& key, const std::string& body) {
    const bool command = key == "req:POST /interactions", thread = key == "req:POST /channels/:id/threads";
    if (!command && !thread) return true;
    nlohmann::json j = nlohmann::json::parse(body, nullptr, false);
    if (!j.is_object() || (j.contains("payload_json") && !j["payload_json"].is_null())) return true;
    if (command) {
        if (!(j.contains("type") && j["type"].is_number_integer() && j["type"].get<long long>() != 2)) return true;
        // AnonymiseFileNames checks the files' names in every type (a form can have files)
        if (!j.contains("data") || !j["data"].is_object() || !j["data"].contains("attachments")) return false;
        const auto& a = j["data"]["attachments"];
        return !(a.is_null() || (a.is_array() && a.empty()));
    }
    auto empty = [&](const char* k) {
        if (!j.contains(k)) return true;
        const nlohmann::json& v = j[k];
        return v.is_null() || (v.is_string() && v.get<std::string>().empty()) || (v.is_array() && v.empty());
    };
    if (!empty("message")) return true;   // a forum post: its first message (or one in a shape not known)
    for (const char* k : {"content", "attachments", "sticker_ids", "embeds", "message_reference"})   // (MessageEvents POST_FIELDS)
        if (!empty(k)) return true;
    return false;   // a thread without a message of its own
}

inline std::string http_guard_default(const std::unordered_map<std::string, std::string>& guarded,
                                      const std::string& key, const std::string& body) {
    auto it = guarded.find(key);
    if (it == guarded.end()) return {};
    if (it->second == "refuse") return http_guard_checked(key, body) ? "{}" : std::string();
    if (it->second == "block") return "BLOCK";
    if (it->second != "names") return {};
    try {
        nlohmann::json j = nlohmann::json::parse(body);
        if (!j.is_object() || !j.contains("files") || !j["files"].is_array()) return {};
        for (auto& f : j["files"])
            if (f.is_object() && f.contains("filename") && f["filename"].is_string())
                f["filename"] = f["filename"].get<std::string>().rfind("SPOILER_", 0) == 0 ? "SPOILER_file" : "file";
        return j.dump();
    } catch (...) { return {}; }
}

// Whether a refused request of this route is something the user sent: a message, an edit, a forum post or a command
// (js/cinder.js MESSAGE_KEYS, THREAD_KEY, COMMAND_KEY). Only then core/js.cpp says again that the plugins stopped: Discord
// sends other guarded requests by itself (/science, /metrics), and the user had closed the notice.
inline bool http_guard_user_sent(const std::string& key) {
    return key == "req:POST /channels/:id/messages" || key == "req:PATCH /channels/:id/messages/:id" ||
           key == "req:POST /channels/:id/threads" || key == "req:POST /interactions";
}

// Whether a protecting plugin covers sending a message, for Enter in the message box (core/js.cpp
// cinder_js_refuse_send): while JavaScript gives no answer, such a message stays in the box.
inline bool http_guards_messages(const std::unordered_map<std::string, std::string>& guarded) {
    auto it = guarded.find("req:POST /channels/:id/messages");
    return it != guarded.end() && it->second == "refuse";
}
