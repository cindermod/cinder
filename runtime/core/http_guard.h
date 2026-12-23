#pragma once
// The fallback a request call starts with in core/js.cpp's cinder_js_http, before any JavaScript of
// it runs: a call cut off by its time budget (or failing) that early sends this, not the request as
// it came. js/cinder.js (noteGuarded) lists the request routes a plugin that protects something is
// on for: "refuse" (a message or an edit: "{}", which Discord turns down), "names" (the upload
// slot: its files as "file", the spoiler mark kept; no ending, as that rule is cinder.js's own) or
// "block" (a "block:" call: "BLOCK", the request is never started).
// Any other route, or a body that can't be read: "" (as it came). Once JavaScript runs, cinder.js
// says the fallback itself (__native.httpFallback).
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

inline std::string http_guard_default(const std::unordered_map<std::string, std::string>& guarded,
                                      const std::string& key, const std::string& body) {
    auto it = guarded.find(key);
    if (it == guarded.end()) return {};
    if (it->second == "refuse") return "{}";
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

// The same for the text of a command of Cinder's on a core without the Enter hook (js/cinder.js commandSent runs it
// from this request): also when JavaScript doesn't get to it, the text isn't posted for everybody to read.
// names(text): whether it starts a command.
template <class Names>
std::string http_command_default(const std::string& key, const std::string& body, Names names) {
    if (key != "req:POST /channels/:id/messages") return {};
    const nlohmann::json j = nlohmann::json::parse(body, nullptr, false);
    if (!j.is_object()) return {};
    auto text = j.find("content");
    return text != j.end() && text->is_string() && names(text->template get_ref<const std::string&>()) ? "{}" : "";
}

// Whether a protecting plugin covers sending a message, for Enter in the message box (core/js.cpp
// cinder_js_refuse_send): while JavaScript gives no answer, such a message stays in the box.
inline bool http_guards_messages(const std::unordered_map<std::string, std::string>& guarded) {
    auto it = guarded.find("req:POST /channels/:id/messages");
    return it != guarded.end() && it->second == "refuse";
}
