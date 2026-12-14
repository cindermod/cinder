// Message logger: keeps recent messages from the gateway in memory and writes
// a record to msglog.jsonl whenever one is deleted or edited.
#include "msglog.h"
#include <cstdio>
#include <list>
#include <mutex>
#include <string>
#include <unordered_map>
#include "json.hpp"

using json = nlohmann::json;

namespace {

constexpr size_t kMaxCached = 20000;

struct Cached {
    json msg;                               // trimmed copy of the message
    std::list<std::string>::iterator lru;
};

std::mutex g_mu;
std::unordered_map<std::string, Cached> g_cache;
std::list<std::string> g_order;             // front = newest
FILE* g_out = nullptr;
MsgLogStats g_stats;

std::string str(const json& j, const char* k) {
    auto it = j.find(k);
    return (it != j.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

// Only what is needed to show a deleted/edited message later.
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
    if (d.contains("embeds") && d["embeds"].is_array() && !d["embeds"].empty()) m["embed_count"] = d["embeds"].size();
    if (d.contains("sticker_items")) m["sticker_items"] = d["sticker_items"];
    return m;
}

void put(const std::string& id, json m) {
    auto it = g_cache.find(id);
    if (it != g_cache.end()) {
        g_order.erase(it->second.lru);
        g_cache.erase(it);
    }
    g_order.push_front(id);
    g_cache.emplace(id, Cached{std::move(m), g_order.begin()});
    while (g_cache.size() > kMaxCached) {
        g_cache.erase(g_order.back());
        g_order.pop_back();
    }
}

void emit(const json& rec) {
    if (!g_out) return;
    std::string line = rec.dump(-1, ' ', false, json::error_handler_t::replace);
    fwrite(line.data(), 1, line.size(), g_out);
    fputc('\n', g_out);
    fflush(g_out);
}

json now_iso() {
    SYSTEMTIME t; GetSystemTime(&t);
    char b[32];
    snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
    return b;
}

void on_delete(const std::string& id, const std::string& channel, const json& guild) {
    json rec = {{"type", "delete"}, {"at", now_iso()}, {"id", id}, {"channel_id", channel}};
    if (!guild.is_null()) rec["guild_id"] = guild;
    auto it = g_cache.find(id);
    if (it != g_cache.end()) {
        rec["message"] = it->second.msg;
        rec["message"]["deleted"] = true;
        it->second.msg["deleted"] = true;   // keep it so a later edit/delete still shows history
        g_stats.deletes_logged++;
    } else {
        rec["uncached"] = true;
        g_stats.deletes_uncached++;
    }
    emit(rec);
}

} // namespace

void msglog_open(const std::wstring& path) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_out) g_out = _wfsopen(path.c_str(), L"ab", _SH_DENYNO);
}

void msglog_on_event(const std::string& t, const uint8_t* p, size_t n) {
    if (t.rfind("MESSAGE_", 0) != 0) return;
    if (t != "MESSAGE_CREATE" && t != "MESSAGE_UPDATE" && t != "MESSAGE_DELETE" && t != "MESSAGE_DELETE_BULK") return;
    json frame = json::parse(p, p + n, nullptr, false);
    if (frame.is_discarded() || !frame.contains("d") || !frame["d"].is_object()) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_stats.parse_errors++;
        return;
    }
    const json& d = frame["d"];
    std::lock_guard<std::mutex> lk(g_mu);
    if (t == "MESSAGE_CREATE") {
        std::string id = str(d, "id");
        if (!id.empty()) { put(id, trim(d)); g_stats.cached++; }
    } else if (t == "MESSAGE_UPDATE") {
        std::string id = str(d, "id");
        auto it = g_cache.find(id);
        if (it == g_cache.end()) {
            // not seen yet: cache the full update if it carries the message
            if (d.contains("content") && d.contains("author")) put(id, trim(d));
            return;
        }
        // embed unfurls etc. come as updates without content
        if (!d.contains("content") || !d["content"].is_string()) return;
        std::string before = str(it->second.msg, "content"), after = d["content"].get<std::string>();
        if (before == after) return;
        json rec = {{"type", "edit"}, {"at", now_iso()}, {"id", id}, {"channel_id", str(d, "channel_id")},
                    {"before", before}, {"after", after}, {"message", it->second.msg}};
        if (d.contains("edited_timestamp")) rec["edited_timestamp"] = d["edited_timestamp"];
        emit(rec);
        g_stats.edits_logged++;
        json& m = it->second.msg;
        json hist = m.value("edit_history", json::array());
        hist.push_back(before);
        m["edit_history"] = hist;
        m["content"] = after;
    } else if (t == "MESSAGE_DELETE") {
        on_delete(str(d, "id"), str(d, "channel_id"), d.value("guild_id", json()));
    } else {
        if (d.contains("ids") && d["ids"].is_array())
            for (const json& x : d["ids"])
                if (x.is_string()) on_delete(x.get<std::string>(), str(d, "channel_id"), d.value("guild_id", json()));
    }
}

MsgLogStats msglog_stats() {
    std::lock_guard<std::mutex> lk(g_mu);
    MsgLogStats s = g_stats;
    s.in_cache = g_cache.size();
    return s;
}
