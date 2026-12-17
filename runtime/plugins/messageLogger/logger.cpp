// MessageLogger: keeps recent messages from the gateway in memory, writes a record
// to msglog.jsonl when one is deleted or edited, and (optionally) rewrites the
// gateway frame so Phoenix keeps showing the message:
//   MESSAGE_DELETE  -> MESSAGE_UPDATE with the cached message + "deleted" marker
//   MESSAGE_UPDATE  -> same update with the previous text appended
// Everything happens on frames Discord already sent us; nothing is sent back.
#include "plugins/messageLogger/logger.h"
#include "core/settings.h"
#include <chrono>
#include <cstdio>
#include <ctime>
#ifdef _WIN32
#include <share.h>
#endif
#include <deque>
#include <list>
#include <mutex>
#include <string>
#include <cstring>
#include <cctype>
#include <unordered_map>
#include <unordered_set>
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
std::unordered_set<std::string> g_own_deletes;   // ids the user is deleting (msglog_mark_own_delete)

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
    auto now = std::chrono::system_clock::now();
    time_t secs = std::chrono::system_clock::to_time_t(now);
    int ms = (int)(std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000);
    struct tm t{};
#ifdef _WIN32
    gmtime_s(&t, &secs);
#else
    gmtime_r(&secs, &t);
#endif
    char b[32];
    snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.tm_year + 1900, t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec, ms);
    return b;
}

bool own_message(const json& msg) {
    const json* a = msg.contains("author") && msg["author"].is_object() ? &msg["author"] : nullptr;
    return a && !g_self_id.empty() && str(*a, "id") == g_self_id;
}

bool ignored(const json& msg) {
    const json* a = msg.contains("author") && msg["author"].is_object() ? &msg["author"] : nullptr;
    if (!a) return false;
    if (cinder_setting_bool("MessageLogger", "ignoreBots", true) && a->value("bot", false)) return true;
    if (cinder_setting_bool("MessageLogger", "ignoreSelf", false) && !g_self_id.empty() && str(*a, "id") == g_self_id) return true;
    return false;
}

std::string one_line(std::string s, size_t max) {
    for (char& c : s) if (c == '\n' || c == '\r') c = ' ';
    if (s.size() > max) { s.resize(max); s += "..."; }
    return s;
}

// Invisible word markers that render.cpp recolors at paint time. Phoenix lays message text out
// span by span (often word by word), so every word of a marked line carries its own marker, right
// after the word. Both survive Phoenix's text pipeline with zero width (U+200B/U+2060/U+034F/U+FEFF
// are dropped, U+200D gets a visible advance, a marker in front of a word is split off).
//   old edit version: "word" ZWNJ (U+200C)
//   deleted:          "word" VS15 (U+FE0E)
const char kZwnj[] = "\xE2\x80\x8C";
const char kVs15[] = "\xEF\xB8\x8E";
enum Mark { kMarkOld, kMarkDeleted };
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

// Last code point of a UTF-8 word.
uint32_t last_cp(const std::string& w) {
    size_t i = w.size();
    while (i > 0 && ((unsigned char)w[i - 1] & 0xC0) == 0x80) i--;
    if (i == 0) return 0;
    unsigned char c = w[i - 1];
    if (c < 0x80) return c;
    uint32_t cp = c & (c >= 0xF0 ? 0x07 : c >= 0xE0 ? 0x0F : 0x1F);
    for (size_t k = i; k < w.size(); k++) cp = (cp << 6) | ((unsigned char)w[k] & 0x3F);
    return cp;
}

// A marker after an emoji or symbol could change how it is drawn (VS15 asks for text
// presentation), so those words stay unmarked.
bool markable(const std::string& w) {
    uint32_t cp = last_cp(w);
    return !(cp >= 0x2000 && cp < 0x3000) && cp < 0x1F000 && cp != 0xFE0F && cp != 0x200D;
}

// Appends the marker for one word (no spaces) to out.
void mark_word(std::string& out, const std::string& w, Mark mark) {
    if (w.empty() || !markable(w) || w[0] == '<') { out += w; return; }   // <@mention>, <:emoji:id>, <t:...>
    out += w + (mark == kMarkDeleted ? kVs15 : kZwnj);
}

bool is_fence(const std::string& line) {
    size_t i = line.find_first_not_of(' ');
    return i != std::string::npos && line.compare(i, 3, "```") == 0;
}

// Marks one line outside code blocks: every word, an inline `code span` as one unit with the
// marker just before its closing backticks, markdown syntax at the line start and URLs left
// alone (a marker would end up inside the link).
std::string mark_line(const std::string& line, Mark mark) {
    std::string out, unit;
    bool line_start = true;
    auto flush = [&]() {
        if (unit.empty()) return;
        bool code = unit.size() >= 2 && unit.front() == '`' && unit.back() == '`';
        if (line_start && md_syntax(unit)) out += unit;
        else if (unit.find("://") != std::string::npos) out += unit;
        else if (code) {   // Phoenix paints the span word by word: mark each word inside it
            size_t open = unit.find_first_not_of('`'), close = unit.find_last_not_of('`') + 1;
            if (open == std::string::npos || open >= close) { out += unit; }
            else {
                out += unit.substr(0, open);
                std::string w;
                for (size_t k = open; k <= close; k++) {
                    if (k == close || unit[k] == ' ') {
                        mark_word(out, w, mark);
                        w.clear();
                        if (k < close) out += ' ';
                    } else w += unit[k];
                }
                out += unit.substr(close);
            }
        } else {
            // The marker goes before closing markdown delimiters (**bold**, ~~x~~, ||x||) so it
            // stays inside the styled text it belongs to.
            size_t body = unit.find_last_not_of("*_~|");
            if (body == std::string::npos) out += unit;
            else {
                mark_word(out, unit.substr(0, body + 1), mark);
                out += unit.substr(body + 1);
            }
        }
        unit.clear();
        line_start = false;
    };
    for (size_t i = 0; i < line.size(); i++) {
        char c = line[i];
        if (c == '`' && unit.empty()) {   // code span: take everything up to the matching backticks
            size_t ticks = line.find_first_not_of('`', i) - i;
            if (ticks > line.size()) ticks = line.size() - i;
            size_t end = line.find(std::string(ticks, '`'), i + ticks);
            if (end != std::string::npos) {
                unit = line.substr(i, end + ticks - i);
                i = end + ticks - 1;
                continue;
            }
        }
        if (c == ' ' || c == '\t') { flush(); out += c; }
        else unit += c;
    }
    flush();
    return out;
}

// Marks every line of s; code block lines get one marker at the end (inside the block, so the
// highlighter still sees the same tokens) and the fences stay as they are. suffix (marked like
// a word) goes at the end of the last line.
std::string mark_lines(const std::string& s, Mark mark, const char* suffix = "") {
    std::string out;
    bool fence = false;
    size_t pos = 0;
    while (pos <= s.size()) {
        size_t nl = s.find('\n', pos);
        std::string line = s.substr(pos, nl == std::string::npos ? std::string::npos : nl - pos);
        if (is_fence(line)) { out += line; fence = !fence; }
        else if (fence) {   // the whole line as one word, so the highlighter sees the same tokens
            if (line.empty()) out += line;
            else mark_word(out, line, mark);
        }
        else out += mark_line(line, mark);
        if (nl == std::string::npos) break;
        out += '\n';
        pos = nl + 1;
    }
    if (*suffix) out += (fence ? "\n" : " ") + mark_line(suffix, mark);
    return out;
}

// Old versions first (oldest at the top), each faded with "(edited)", then the current text.
std::string compose(const json& hist, const std::string& current, bool deleted) {
    std::string out;
    if (!g_styled) {   // Vencord's order: each old version above, ending in "(edited)"
        for (const json& h : hist) out += "-# " + one_line(h.get<std::string>(), 300) + " (edited)\n";
        out += current;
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
    bool own = g_own_deletes.erase(id) > 0;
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
    json out = {{"t", own ? "MESSAGE_CREATE" : "MESSAGE_UPDATE"}, {"op", 0}, {"d", d}};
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
        // Never put the history into the user's own message: Phoenix's edit box starts from the
        // stored content, so editing it again would send the old versions to Discord as part of
        // the new text. Logged above, shown as Discord shows it.
        if (own_message(c->full) || g_self_id.empty()) return {};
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

void msglog_open(const std::filesystem::path& path) {
    std::lock_guard<std::mutex> lk(g_mu);
#ifdef _WIN32
    if (!g_out) g_out = _wfsopen(path.c_str(), L"ab", _SH_DENYNO);
#else
    if (!g_out) g_out = fopen(path.c_str(), "ab");
#endif
}

bool msglog_wants(const std::string& t) {
    return t == "READY" || t == "MESSAGE_CREATE" || t == "MESSAGE_UPDATE" || t == "MESSAGE_DELETE" || t == "MESSAGE_DELETE_BULK";
}

std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n) {
    if (!msglog_wants(t)) return {};
    // READY is read even while the plugin is off: the user's id decides which messages are their
    // own once it is turned on (their own edits are never rewritten).
    if (t != "READY" && !cinder_plugin_enabled("MessageLogger", true)) return {};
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

namespace {
json clean(const json& full) {
    json d = full;
    for (const char* k : {"_cinder_deleted", "_cinder_history", "_cinder_hl_off"}) d.erase(k);
    return d;
}
std::string dump_frame(const char* t, const json& d) {
    return json({{"t", t}, {"op", 0}, {"d", d}}).dump(-1, ' ', false, json::error_handler_t::replace);
}
} // namespace

std::string msglog_message_json(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c) return {};
    json d = c->full;
    d["deleted"] = d.value("_cinder_deleted", false);
    json hist = json::array();
    for (const json& h : d.value("_cinder_history", json::array()))
        hist.push_back(h.is_object() ? h : json{{"content", h}});
    d["editHistory"] = hist;
    for (const char* k : {"_cinder_deleted", "_cinder_history", "_cinder_hl_off"}) d.erase(k);
    d["content"] = c->original;
    return d.dump(-1, ' ', false, json::error_handler_t::replace);
}

MsgLogMenuState msglog_menu_state(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    MsgLogMenuState st;
    Cached* c = find(id);
    if (!c) return st;
    st.cached = true;
    st.deleted = c->full.value("_cinder_deleted", false);
    st.edited = !c->full.value("_cinder_history", json::array()).empty();
    st.highlight_off = c->full.value("_cinder_hl_off", false);
    return st;
}

std::vector<std::string> msglog_history_ids(const std::string& channel_id) {
    std::lock_guard<std::mutex> lk(g_mu);
    std::vector<std::string> ids;
    for (const auto& [id, c] : g_cache) {
        if (str(c.full, "channel_id") != channel_id) continue;
        if (c.full.value("_cinder_deleted", false) || !c.full.value("_cinder_history", json::array()).empty())
            ids.push_back(id);
    }
    return ids;
}

std::string msglog_toggle_highlight(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c || !c->full.value("_cinder_deleted", false)) return {};
    bool off = !c->full.value("_cinder_hl_off", false);
    c->full["_cinder_hl_off"] = off;
    json d = clean(c->full);
    d["content"] = compose(c->full.value("_cinder_history", json::array()), c->original, !off);
    return dump_frame("MESSAGE_UPDATE", d);
}

std::string msglog_clear_history(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c) return {};
    if (c->full.value("_cinder_deleted", false)) {
        json d = {{"id", id}, {"channel_id", str(c->full, "channel_id")}};
        if (c->full.contains("guild_id")) d["guild_id"] = c->full["guild_id"];
        g_order.erase(c->lru);
        g_cache.erase(id);
        return dump_frame("MESSAGE_DELETE", d);
    }
    c->full.erase("_cinder_history");
    json d = clean(c->full);
    d["content"] = c->original;
    return dump_frame("MESSAGE_UPDATE", d);
}

std::string msglog_update_frame(const std::string& id, const std::string& content) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c) return {};
    json d = c->full;
    d.erase("_cinder_deleted");
    d.erase("_cinder_history");
    d["content"] = content;
    return json({{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", d}}).dump(-1, ' ', false, json::error_handler_t::replace);
}

void msglog_remember(const json& messages) {
    if (!messages.is_array()) return;
    std::lock_guard<std::mutex> lk(g_mu);
    for (const json& m : messages) {
        if (!m.is_object()) continue;
        std::string id = str(m, "id");
        if (id.empty() || find(id)) continue;   // the gateway's copy (with its edit history) wins
        put(id, m);
        g_stats.cached++;
    }
}

void msglog_mark_own_delete(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_own_deletes.size() > 500) g_own_deletes.clear();
    g_own_deletes.insert(id);
}
