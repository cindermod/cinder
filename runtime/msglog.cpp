// MessageLogger: keeps recent messages from the gateway in memory, writes a record
// to msglog.jsonl when one is deleted or edited, and (optionally) rewrites the
// gateway frame so Phoenix keeps showing the message:
//   MESSAGE_DELETE  -> MESSAGE_UPDATE with the cached message + "deleted" marker
//   MESSAGE_UPDATE  -> same update with the previous text appended
// Everything happens on frames Discord already sent us; nothing is sent back.
#include "msglog.h"
#include "settings.h"
#include <cstdio>
#include <deque>
#include <list>
#include <mutex>
#include <string>
#include <cstring>
#include <cctype>
#include <unordered_map>
#include "json.hpp"

using json = nlohmann::json;

namespace {

constexpr size_t kMaxCached = 5000;

struct Cached {
    json full;                              // the message object as Discord sent it (latest)
    std::string original;                   // content before any of our markers
    std::list<std::string>::iterator lru;
};

std::mutex g_mu;
std::unordered_map<std::string, Cached> g_cache;
std::list<std::string> g_order;             // front = newest
FILE* g_out = nullptr;
MsgLogStats g_stats;
std::string g_self_id;

std::string str(const json& j, const char* k) {
    auto it = j.find(k);
    return (it != j.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

// Small copy for the log file.
json trim(const json& d) {
    json m = json::object();
    for (const char* k : {"id", "channel_id", "guild_id", "content", "timestamp", "edited_timestamp", "type"})
        if (d.contains(k)) m[k] = d[k];
    if (d.contains("author") && d["author"].is_object()) {
        const json& a = d["author"];
        json t = json::object();
        for (const char* k : {"id", "username", "global_name", "bot"})
            if (a.contains(k)) t[k] = a[k];
        m["author"] = t;
    }
    if (d.contains("attachments") && d["attachments"].is_array()) {
        json at = json::array();
        for (const json& x : d["attachments"])
            at.push_back({{"filename", str(x, "filename")}, {"url", str(x, "url")}, {"size", x.value("size", 0)}});
        if (!at.empty()) m["attachments"] = at;
    }
    return m;
}

Cached* find(const std::string& id) {
    auto it = g_cache.find(id);
    return it == g_cache.end() ? nullptr : &it->second;
}

void put(const std::string& id, json full) {
    if (Cached* c = find(id)) {
        g_order.erase(c->lru);
        g_cache.erase(id);
    }
    g_order.push_front(id);
    std::string original = str(full, "content");
    g_cache.emplace(id, Cached{std::move(full), std::move(original), g_order.begin()});
    while (g_cache.size() > kMaxCached) {
        g_cache.erase(g_order.back());
        g_order.pop_back();
    }
}

void emit(const json& rec) {
    if (!g_out || !cinder_setting_bool("MessageLogger", "logToFile", true)) return;
    std::string line = rec.dump(-1, ' ', false, json::error_handler_t::replace);
    fwrite(line.data(), 1, line.size(), g_out);
    fputc('\n', g_out);
    fflush(g_out);
}

std::string now_iso() {
    SYSTEMTIME t; GetSystemTime(&t);
    char b[32];
    snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
    return b;
}

bool ignored(const json& msg) {
    const json* a = msg.contains("author") && msg["author"].is_object() ? &msg["author"] : nullptr;
    if (!a) return false;
    if (cinder_setting_bool("MessageLogger", "ignoreBots", false) && a->value("bot", false)) return true;
    if (cinder_setting_bool("MessageLogger", "ignoreSelf", false) && !g_self_id.empty() && str(*a, "id") == g_self_id) return true;
    return false;
}

std::string one_line(std::string s, size_t max) {
    for (char& c : s) if (c == '\n' || c == '\r') c = ' ';
    if (s.size() > max) { s.resize(max); s += "..."; }
    return s;
}

// Invisible word markers that render.cpp recolors at paint time. Phoenix lays message text
// out word by word, so every word of a marked line carries one. Phoenix drops U+200B and U+2060
// from message text and collapses runs of zero-width characters to the first one, so each
// marker is a single ZWJ / ZWNJ (both survive and never break a line).
const char kMarkDeleted[] = "\xE2\x80\x8D";   // U+200D (ZWJ)
const char kMarkOld[] = "\xE2\x80\x8C";       // U+200C (ZWNJ)
bool g_styled = false;   // render hook live: Vencord look instead of text-only markers

// Bare markdown syntax at a line start (#, ##, -#, >, >>>, -, *, 1.) must stay untouched.
bool md_syntax(const std::string& w) {
    if (w.empty()) return true;
    bool digits = true;
    for (size_t i = 0; i + 1 < w.size(); i++) digits &= isdigit((unsigned char)w[i]) != 0;
    if (digits && w.size() >= 2 && (w.back() == '.' || w.back() == ')')) return true;
    for (char c : w) if (!strchr("#->*", c)) return false;
    return true;
}

// Marks every word of every line of s (suffix, or prefix for URLs so links stay intact),
// then appends suffix (already marked) to the last line.
std::string mark_lines(const std::string& s, const char* mark, const char* suffix = "") {
    std::string out, word;
    bool line_start = true;
    auto flush = [&]() {
        if (word.empty()) return;
        if (line_start && md_syntax(word)) out += word;
        else if (word.find("://") != std::string::npos) out += mark + word;
        else out += word + mark;
        word.clear();
        line_start = false;
    };
    for (char c : s) {
        if (c == ' ' || c == '\n' || c == '\t') { flush(); out += c; if (c == '\n') line_start = true; }
        else word += c;
    }
    flush();
    if (*suffix) { out += ' '; word = suffix; line_start = false; flush(); }
    return out;
}

// Old versions first (oldest at the top), each faded with "(edited)", then the current text.
std::string compose(const json& hist, const std::string& current, bool deleted) {
    std::string out;
    if (!g_styled) {
        out = current;
        for (const json& h : hist) out += "\n-# (edited) " + one_line(h.get<std::string>(), 300);
        if (deleted) out = (out.empty() ? std::string() : out + "\n") + "-# \xF0\x9F\x97\x91\xEF\xB8\x8F deleted";
        return out;
    }
    for (const json& h : hist) out += mark_lines(h.get<std::string>(), kMarkOld, "(edited)") + "\n";
    return out + (deleted ? mark_lines(current, kMarkDeleted) : current);
}

// Returns a replacement frame, or empty if the frame should pass through untouched.
std::string on_delete(const json& frame, const std::string& id, const std::string& channel, const json& guild) {
    json rec = {{"type", "delete"}, {"at", now_iso()}, {"id", id}, {"channel_id", channel}};
    if (!guild.is_null()) rec["guild_id"] = guild;
    Cached* c = find(id);
    if (!c) {
        rec["uncached"] = true;
        g_stats.deletes_uncached++;
        emit(rec);
        return {};
    }
    if (ignored(c->full)) return {};
    rec["message"] = trim(c->full);
    rec["message"]["content"] = c->original;
    emit(rec);
    g_stats.deletes_logged++;
    if (!cinder_setting_bool("MessageLogger", "showDeleted", true) || c->full.value("_cinder_deleted", false)) return {};
    json d = c->full;
    d.erase("_cinder_deleted");
    d.erase("_cinder_history");
    d["content"] = compose(c->full.value("_cinder_history", json::array()), c->original, true);
    c->full["_cinder_deleted"] = true;
    json out = {{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", d}};
    if (frame.contains("s")) out["s"] = frame["s"];
    g_stats.frames_rewritten++;
    return out.dump(-1, ' ', false, json::error_handler_t::replace);
}

std::string process(const std::string& t, const json& frame) {
    const json& d = frame["d"];
    if (t == "READY") {
        if (d.contains("user") && d["user"].is_object()) g_self_id = str(d["user"], "id");
        return {};
    }
    if (t == "MESSAGE_CREATE") {
        std::string id = str(d, "id");
        if (!id.empty()) { put(id, d); g_stats.cached++; }
        return {};
    }
    if (t == "MESSAGE_UPDATE") {
        std::string id = str(d, "id");
        Cached* c = find(id);
        if (!c) {
            if (d.contains("content") && d.contains("author")) put(id, d);
            return {};
        }
        if (!d.contains("content") || !d["content"].is_string()) {
            // embed unfurl etc.: merge so the cached copy stays current
            for (auto it = d.begin(); it != d.end(); ++it) c->full[it.key()] = it.value();
            return {};
        }
        std::string before = c->original, after = d["content"].get<std::string>();
        for (auto it = d.begin(); it != d.end(); ++it) c->full[it.key()] = it.value();
        if (before == after) return {};
        c->original = after;
        if (ignored(c->full)) return {};
        json rec = {{"type", "edit"}, {"at", now_iso()}, {"id", id}, {"channel_id", str(d, "channel_id")},
                    {"before", before}, {"after", after}, {"message", trim(c->full)}};
        if (d.contains("edited_timestamp")) rec["edited_timestamp"] = d["edited_timestamp"];
        emit(rec);
        g_stats.edits_logged++;
        json hist = c->full.value("_cinder_history", json::array());
        hist.push_back(before);
        c->full["_cinder_history"] = hist;
        if (!cinder_setting_bool("MessageLogger", "showEdits", true)) return {};
        json nd = d;
        nd["content"] = compose(hist, after, false);
        json out = {{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", nd}};
        if (frame.contains("s")) out["s"] = frame["s"];
        g_stats.frames_rewritten++;
        return out.dump(-1, ' ', false, json::error_handler_t::replace);
    }
    if (t == "MESSAGE_DELETE")
        return on_delete(frame, str(d, "id"), str(d, "channel_id"), d.value("guild_id", json()));
    if (t == "MESSAGE_DELETE_BULK" && d.contains("ids") && d["ids"].is_array()) {
        // logged only; the UI rewrite would need one update per message
        for (const json& x : d["ids"])
            if (x.is_string()) {
                Cached* c = find(x.get<std::string>());
                json rec = {{"type", "delete"}, {"at", now_iso()}, {"id", x}, {"channel_id", str(d, "channel_id")}, {"bulk", true}};
                if (c) { rec["message"] = trim(c->full); rec["message"]["content"] = c->original; g_stats.deletes_logged++; }
                else { rec["uncached"] = true; g_stats.deletes_uncached++; }
                emit(rec);
            }
    }
    return {};
}

} // namespace

void msglog_open(const std::wstring& path) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_out) g_out = _wfsopen(path.c_str(), L"ab", _SH_DENYNO);
}

bool msglog_wants(const std::string& t) {
    return t == "READY" || t == "MESSAGE_CREATE" || t == "MESSAGE_UPDATE" || t == "MESSAGE_DELETE" || t == "MESSAGE_DELETE_BULK";
}

std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n) {
    if (!msglog_wants(t) || !cinder_plugin_enabled("MessageLogger", true)) return {};
    json frame = json::parse(p, p + n, nullptr, false);
    std::lock_guard<std::mutex> lk(g_mu);
    if (frame.is_discarded() || !frame.contains("d") || !frame["d"].is_object()) {
        g_stats.parse_errors++;
        return {};
    }
    return process(t, frame);
}

MsgLogStats msglog_stats() {
    std::lock_guard<std::mutex> lk(g_mu);
    MsgLogStats s = g_stats;
    s.in_cache = g_cache.size();
    return s;
}

void msglog_set_styled(bool on) { g_styled = on; }
