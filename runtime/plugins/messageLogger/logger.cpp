// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// MessageLogger: keeps recent messages from the gateway in memory, writes a record
// to msglog.jsonl when one is deleted or edited, and keeps a deleted message in chat:
//   MESSAGE_DELETE  -> MESSAGE_UPDATE with the cached message (red word markers when the paint
//                      hook is live; a deleted message cannot be edited any more)
//   MESSAGE_UPDATE  -> passed through unchanged. The edit history is kept here and drawn under
//                      the message by index.tsx (a message accessory), never written into the
//                      message's text: Phoenix's edit box starts from that text, so history in it
//                      would be sent to Discord with the next edit. Only the editsInContent
//                      fallback (off by default, other people's messages only) still writes it;
//                      msglog_guard_outgoing takes such text out of outgoing message bodies.
// Everything happens on frames Discord already sent us; nothing is sent back.
#include "core/token_guard.h"
#include "core/word_mark.h"
#include "core/deferred.h"
#include <memory>
#include "plugins/messageLogger/logger.h"
#include "core/plugins.h"
#include "core/settings.h"
#include <chrono>
#include <cstdio>
#include <ctime>
#ifdef _WIN32
#include <share.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#include <deque>
#include <map>
#include <set>
#include <atomic>
#include <mutex>
#include <string>
#include <cstring>
#include <cctype>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#include "json.hpp"

using json = nlohmann::json;
#include "core/log.h"

namespace {

// What is kept, and in which order it goes. Most messages are never deleted: when there are more than kMaxCached of those, the
// oldest of a server's goes. Those of DMs and groups and those of the channels on screen go only when they are more than
// kMaxDirect and kMaxShown; of the two channels, the one with more gives way, so that a busy one doesn't push a quiet one's
// out. The few that are deleted, have an edit history or keep an attachment have places of their own, so that busy servers
// don't push them out; each old version of an edited message takes one as well. When all of those are taken, a message that is
// edited once more gives up its own old versions but the last kFewVersions: a handful of bots that edit a message every few
// seconds would push out all the others.
enum class Place : uint8_t { Server, Direct, Shown, Beside, Kept };   // Shown, Beside: g_shown[0] and [1]
constexpr size_t kMaxCached = 5000, kMaxDirect = 1500, kMaxShown = 1000, kMaxKept = 2000, kMaxVersions = 500, kFewVersions = 20;

struct Cached {
    json full;                              // the message object as Discord sent it (latest)
    std::string original;                   // content before any of our markers
    bool direct = false;                    // from a DM or a group
    Place place = Place::Server;
    uint64_t key = 0;                       // its place in that order
    size_t weight = 0;                      // of the kept places
};

std::mutex g_mu;
std::unordered_map<std::string, Cached> g_cache;
// By Place, oldest first. The kept ones: the one deleted or edited first. The others by their ids, which are times: an
// older page of a channel's history can come after newer messages and in either order, and pushes none of them out.
std::set<std::pair<uint64_t, std::string>> g_order[5];
uint64_t g_changes = 0;
size_t g_kept_weight = 0;
auto& order_of(Place p) { return g_order[(size_t)p]; }
// The channels on screen (one, and a thread beside it): the last two whose histories were asked for to be drawn or whose
// messages were loaded (show), and which of them was the last.
std::string g_shown[2];
int g_shown_last = 0;
// Goes up with everything that can change what msglog_entries_json gives (changed, forget): whoever draws the histories
// reads them again only then.
unsigned g_history_version = 1;
std::filesystem::path g_log_path;
// msglog.jsonl at this size becomes msglog.jsonl.old, in place of the one before it: the newest
// records are kept, in at most about twice this. A purge removes both by their exact names.
std::atomic<long> g_log_limit{10 << 20};
MsgLogStats g_stats;
std::string g_self_id;
std::unordered_set<std::string> g_own_deletes;   // ids the user is deleting (msglog_mark_own_delete)
std::unordered_set<std::string> g_own_gone;      // those of them Phoenix has dropped its copy of (msglog_keep_own)
std::unordered_set<std::string> g_own_early;     // the gateway's MESSAGE_DELETE came before the answer (msglog_own_answered)
bool g_keeps_own = false;                        // msglog_set_keeps_own
// Channel id -> its parent (a channel's category, a thread's channel), from READY and the channel
// events: Vencord's ignoreChannels also ignores a channel whose parent is listed.
std::unordered_map<std::string, std::string> g_parent;
// The channels of an INITIAL_GUILD that READY hasn't followed yet. Since 2.0.101989 the server open at
// start comes ahead of READY, which then carries it without its channels: they outlast that READY.
std::unordered_set<std::string> g_ahead;

// Every text Cinder wrote into a message's content instead of Discord's: the whole content it put
// there and, for the editsInContent fallback, the history prefix in front of the real text. The
// outgoing guard strips exactly these, nothing that merely looks like them. Newest last, bounded.
struct Written { std::string id, full, prefix, original; };
std::deque<Written> g_written;
constexpr size_t kMaxWritten = 2000;
void note_written(const std::string& id, const std::string& full, const std::string& prefix, const std::string& original) {
    if (full == original) return;
    g_written.push_back({id, full, prefix, original});
    if (g_written.size() > kMaxWritten) g_written.pop_front();
}

// Settings, with Vencord's names and defaults (index.tsx). showDeleted is Cinder's old name for
// logDeletes and is still honoured when set.
bool opt(const char* key, bool def) { return cinder_setting_bool("MessageLogger", key, def); }
bool log_deletes() { return opt("logDeletes", opt("showDeleted", true)); }
bool log_edits() { return opt("logEdits", true); }
bool edits_in_content() { return opt("editsInContent", false); }
// Says once per start that an ignore setting can't be read: else nobody sees why nothing is logged. Never its value.
void say_unreadable(const char* ignore_setting) {
    static std::mutex mu;
    static std::unordered_set<std::string> said;
    std::lock_guard<std::mutex> lk(mu);
    if (said.insert(ignore_setting).second) vp_log("msglog: what is saved for MessageLogger.%s can't be read, so all it could mean is ignored", ignore_setting);
}
// Vencord's ignoreUsers / ignoreChannels / ignoreGuilds: ids separated by commas or lines. A saved list that can't be
// read lists everyone: who should have been ignored isn't known, and logging them can't be taken back.
bool listed(const char* key, const std::string& id) {
    if (id.empty()) return false;
    json v = cinder_setting_raw("MessageLogger", key);
    if (v.is_null()) return false;
    if (!v.is_string()) { say_unreadable(key); return true; }
    const std::string s = v.get<std::string>();
    size_t pos = 0;
    while (pos <= s.size()) {
        size_t comma = s.find_first_of(",\r\n", pos);
        std::string part = s.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos);
        size_t a = part.find_first_not_of(" \t\r\n"), b = part.find_last_not_of(" \t\r\n");
        if (a != std::string::npos && part.substr(a, b - a + 1) == id) return true;
        if (comma == std::string::npos) break;
        pos = comma + 1;
    }
    return false;
}

std::string str(const json& j, const char* k) {
    auto it = j.find(k);
    return (it != j.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

bool in_channel(const Cached& c, const std::string& channel_id) {
    auto it = c.full.find("channel_id");
    return it != c.full.end() && it->is_string() && it->get_ref<const std::string&>() == channel_id;
}

// fn(id, message, deleted, history) for every cached message of the channel that is deleted, was edited
// or keeps an attachment an edit took out. (Asked for several times a second: all others are not looked at.)
template <class F>
void with_history(const std::string& channel_id, F fn) {
    for (const auto& [key, id] : order_of(Place::Kept)) {
        const Cached& c = g_cache.at(id);
        if (!in_channel(c, channel_id)) continue;
        static const json none = json::array();
        auto hist = c.full.find("_cinder_history");
        fn(id, c, c.full.value("_cinder_deleted", false), hist != c.full.end() ? *hist : none);
    }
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
            at.push_back({{"filename", str(x, "filename")}, {"url", str(x, "url")}, {"size", x.contains("size") && x["size"].is_number_unsigned() ? x["size"] : json(0)}});
        if (!at.empty()) m["attachments"] = at;
    }
    return m;
}

// The message without Cinder's own fields, as Phoenix may see it.
json clean(const json& full) {
    json d = full;
    for (const char* k : {"_cinder_deleted", "_cinder_history", "_cinder_hl_off", "_cinder_in_content", "_cinder_marked", "_cinder_first_edit"})
        d.erase(k);
    if (auto at = d.find("attachments"); at != d.end() && at->is_array())
        for (json& a : *at) if (a.is_object()) a.erase("_cinder_deleted");
    return d;
}

// How many of the message's attachments an edit took out and Cinder kept (keep_attachments).
size_t kept_attachments(const json& full) {
    size_t n = 0;
    if (auto at = full.find("attachments"); at != full.end() && at->is_array())
        for (const json& a : *at) n += a.is_object() && a.contains("_cinder_deleted");
    return n;
}

// Discord gives pictures and videos a size.
bool is_picture(const json& a) {
    return a.is_object() && a.value("width", json()).is_number() && a.value("height", json()).is_number();
}

// Those of them that are no picture or video.
size_t kept_files(const json& full) {
    size_t n = 0;
    if (auto at = full.find("attachments"); at != full.end() && at->is_array())
        for (const json& a : *at) n += a.is_object() && a.contains("_cinder_deleted") && !is_picture(a);
    return n;
}

Cached* find(const std::string& id) {
    auto it = g_cache.find(id);
    return it == g_cache.end() ? nullptr : &it->second;
}

// Deleted messages whose highlight is on. A lock of its own: the UI thread asks for every row it
// draws, and g_mu is held while READY is read.
std::mutex g_red_mu;
// Phoenix can still display a deleted row after its history has left g_cache.
// Keep the newest marked IDs separately so ordinary traffic does not clear
// those rows. Each index has the same limit as the ordinary cached messages.
std::set<uint64_t> g_red;
bool (*g_can_overlay)() = nullptr;
void set_red(const std::string& id, bool on) {
    const uint64_t n = strtoull(id.c_str(), nullptr, 10);
    if (!n) return;
    std::lock_guard<std::mutex> lk(g_red_mu);
    if (on) {
        g_red.insert(n);
        if (g_red.size() > kMaxCached) g_red.erase(g_red.begin());
    } else g_red.erase(n);
}
// The pictures and videos of the messages an edit took one out of (keep_attachments): under g_red_mu too.
std::map<uint64_t, std::vector<GreyAttachment>> g_gone_of;
bool (*g_can_grey)() = nullptr;
bool (*g_can_red_row)() = nullptr;
void note_gone(const std::string& id, const json& full) {
    const uint64_t n = strtoull(id.c_str(), nullptr, 10);
    std::vector<GreyAttachment> pictures;
    bool gone = false;
    if (auto at = full.find("attachments"); at != full.end() && at->is_array()) {
        for (const json& a : *at) {
            if (!is_picture(a)) continue;
            pictures.push_back({a["width"].get<float>(), a["height"].get<float>(), a.contains("_cinder_deleted")});
            gone |= pictures.back().removed;
        }
    }
    std::lock_guard<std::mutex> lk(g_red_mu);
    if (n && gone) {
        g_gone_of[n] = std::move(pictures);
        if (g_gone_of.size() > kMaxCached) g_gone_of.erase(g_gone_of.begin());
    } else g_gone_of.erase(n);
}

// Into the order it belongs to now; and out of the one it is in.
void file(const std::string& id, Cached& c) {
    auto hist = c.full.find("_cinder_history");
    const size_t versions = hist != c.full.end() && hist->is_array() ? hist->size() : 0;
    const bool kept = versions || c.full.value("_cinder_deleted", false) || kept_attachments(c.full);
    c.place = kept ? Place::Kept : in_channel(c, g_shown[0]) ? Place::Shown : in_channel(c, g_shown[1]) ? Place::Beside : c.direct ? Place::Direct : Place::Server;
    c.key = kept ? ++g_changes : strtoull(id.c_str(), nullptr, 10);
    c.weight = kept ? 1 + versions : 0;
    g_kept_weight += c.weight;
    if (kept) g_history_version++;
    order_of(c.place).emplace(c.key, id);
}
void unfile(const std::string& id, Cached& c) {
    if (c.place == Place::Kept) g_history_version++;
    g_kept_weight -= c.weight;
    order_of(c.place).erase({c.key, id});
}
void forget(const std::string& id) {
    auto it = g_cache.find(id);
    if (it == g_cache.end()) return;
    unfile(id, it->second);
    g_cache.erase(it);
}
// but: never this one, whoever changed it still needs it.
void forget_oldest(const std::string& but = {}) {
    auto& kept = order_of(Place::Kept);
    while (g_kept_weight > kMaxKept && kept.size() > 1) forget(std::string(kept.begin()->second));
    auto &server = order_of(Place::Server), &direct = order_of(Place::Direct), &shown = order_of(Place::Shown), &beside = order_of(Place::Beside);
    while (server.size() + direct.size() + shown.size() + beside.size() > kMaxCached) {
        auto oldest = (shown.size() + beside.size() > kMaxShown ? (shown.size() > beside.size() ? shown : beside) : direct.size() > kMaxDirect ? direct : server).begin();
        if (oldest->second == but) ++oldest;
        forget(std::string(oldest->second));
    }
}
// Another channel is on screen, in place of the one before the last: the messages of both change places.
void show(const std::string& channel_id) {
    if (channel_id.empty() || channel_id == g_shown[g_shown_last]) return;
    g_shown_last = 1 - g_shown_last;
    if (channel_id == g_shown[g_shown_last]) return;   // the two in turns
    const std::string left = std::exchange(g_shown[g_shown_last], channel_id);
    std::vector<std::string> ids;
    auto those = [&](Place p, const std::string& channel) {
        for (const auto& [key, id] : order_of(p)) if (in_channel(g_cache.at(id), channel)) ids.push_back(id);
    };
    those(Place::Server, channel_id);
    those(Place::Direct, channel_id);
    if (!left.empty()) those(g_shown_last ? Place::Beside : Place::Shown, left);
    for (const std::string& id : ids) {
        Cached& c = g_cache.at(id);
        unfile(id, c);
        file(id, c);
    }
}
// After every change of a cached message: with a history, or without one any more, it belongs to another order. The message
// itself is never the one that goes for it.
void changed(const std::string& id, Cached& c) {
    if (c.place != Place::Kept && !c.full.contains("_cinder_history") && !c.full.contains("_cinder_deleted") && !kept_attachments(c.full)) return;
    unfile(id, c);
    file(id, c);
    forget_oldest(id);
}

void put(const std::string& id, json full, bool direct) {
    set_red(id, false);
    note_gone(id, full);
    forget(id);
    std::string original = str(full, "content");
    Cached& c = g_cache.emplace(id, Cached{std::move(full), std::move(original), direct}).first->second;
    file(id, c);
    forget_oldest();
}
// Discord's gateway names the server in every message of one.
void put(const std::string& id, const json& d) { put(id, d, str(d, "guild_id").empty()); }

void emit(const json& rec) {
    if (g_log_path.empty() || !opt("logToFile", false)) return;
    // The write happens on Cinder's background thread: emit can run on Phoenix's gateway thread.
    auto line = std::make_shared<std::string>(rec.dump(-1, ' ', false, json::error_handler_t::replace));
    cinder_defer([path = g_log_path, line] {
#ifdef _WIN32
        FILE* out = _wfsopen(path.c_str(), L"ab", _SH_DENYNO);
#else
        int fd = open(path.c_str(), O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0600);
        if (fd < 0) return;
        struct stat st{};
        if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != geteuid() || st.st_nlink != 1 || fchmod(fd, 0600)) {
            close(fd);
            return;
        }
        FILE* out = fdopen(fd, "a");
        if (!out) close(fd);
#endif
        if (!out) return;
        fwrite(line->data(), 1, line->size(), out);
        fputc('\n', out);
        const long size = ftell(out);
        fclose(out);
        if (size < g_log_limit) return;
        std::filesystem::path old = path;
        old += ".old";
        std::error_code ec;   // it can't be moved (open elsewhere on Windows): the next record tries again
        std::filesystem::rename(path, old, ec);
    });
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

void note_channel(const json& c) {
    if (!c.is_object()) return;
    std::string id = str(c, "id"), parent = str(c, "parent_id");
    if (id.empty()) return;
    if (parent.empty()) g_parent.erase(id);
    else g_parent[id] = std::move(parent);
}
void note_channels(const json& d, const char* key) {
    auto it = d.find(key);
    if (it != d.end() && it->is_array()) for (const json& c : *it) note_channel(c);
}
std::string parent_of(const std::string& channel) {
    auto it = g_parent.find(channel);
    return it == g_parent.end() ? std::string() : it->second;
}

bool ignores_self() {   // (one that can't be read counts as on)
    json v = cinder_setting_raw("MessageLogger", "ignoreSelf");
    if (v.is_boolean() || v.is_null()) return v == true;
    say_unreadable("ignoreSelf");
    return true;
}

// Vencord's ignore settings. ignoreSelf (default false): the user's own messages get their edit
// history and stay when deleted, like everyone else's (shown, never written into their text).
bool ignored(const json& msg) {
    // "Only you can see this": a bot's answer to a command. Dismissing it must take it away.
    if (auto f = msg.find("flags"); f != msg.end() && f->is_number_integer() && (f->get<int64_t>() & 64)) return true;
    std::string channel = str(msg, "channel_id");
    if (listed("ignoreChannels", channel) || listed("ignoreChannels", parent_of(channel)) || listed("ignoreGuilds", str(msg, "guild_id"))) return true;
    const json* a = msg.contains("author") && msg["author"].is_object() ? &msg["author"] : nullptr;
    if (!a) return false;
    if (opt("ignoreBots", true) && a->contains("bot") && (*a)["bot"] == true) return true;
    if (ignores_self() && !g_self_id.empty() && str(*a, "id") == g_self_id) return true;
    return listed("ignoreUsers", str(*a, "id"));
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
// The marks are core/word_mark.h's: one invisible character, which Phoenix leaves in the text.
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
    out += word_mark::marked(w, mark == kMarkDeleted ? word_mark::Deleted : word_mark::Edited);
}

// The same for a word with a style that ends inside it, as **no**!: Phoenix may paint its parts one by one, so each
// gets a marker, in front of the markdown after it. Not after an opening bracket or quote, where a style can only
// begin (a marker there could keep it from being one), not between a backslash and what it escapes, and not at a _,
// which means nothing in the middle of a word like snake_case.
void mark_parts(std::string& out, const std::string& w, Mark mark) {
    size_t from = 0;
    for (size_t i = 1; i < w.size() && w[0] != '<'; i++) {
        if (!strchr("*~|`", w[i]) || strchr("*_~|`\\([{<\"'", w[i - 1])) continue;
        mark_word(out, w.substr(from, i - from), mark);
        from = i;
    }
    if (from && w.find_first_not_of("*_~|`", from) == std::string::npos) out += w.substr(from);   // only what closes the last
    else mark_word(out, w.substr(from), mark);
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
    size_t span = 0;   // the code span the unit begins with
    auto flush = [&]() {
        if (unit.empty()) return;
        if (line_start && md_syntax(unit)) out += unit;
        else if (unit.find("://") != std::string::npos) out += unit;
        else {
            if (span) {   // Phoenix paints the span word by word: mark each word inside it
                size_t open = unit.find_first_not_of('`'), close = unit.find_last_not_of('`', span - 1) + 1;
                if (open == std::string::npos || open >= close) out += unit.substr(0, span);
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
                    out += unit.substr(close, span - close);
                }
                unit.erase(0, span);
            }
            // The marker goes before closing markdown delimiters (**bold**, ~~x~~, ||x||) so it
            // stays inside the styled text it belongs to.
            size_t body = unit.find_last_not_of("*_~|");
            if (body == std::string::npos) out += unit;
            else {
                size_t end = body + 1;
                size_t text = unit.find_last_not_of('\\', body);   // what comes before the backslashes at the end
                size_t slashes = text == std::string::npos ? end : body - text;
                if (slashes % 2 && end < unit.size()) end++;   // an escaped sign is text: \*sighs\*
                mark_parts(out, unit.substr(0, end), mark);
                out += unit.substr(end);
            }
        }
        unit.clear();
        span = 0;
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
                span = unit.size();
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

// An edit history entry: {content, timestamp} (Vencord's editHistory), or a bare string.
std::string hist_text(const json& h) {
    if (h.is_object()) return str(h, "content");
    return h.is_string() ? h.get<std::string>() : std::string();
}

// The editsInContent fallback's text in front of the current content: each old version, oldest
// first, ending in "(edited)" (faded by render.cpp when the paint hook is live).
std::string history_prefix(const json& hist) {
    std::string out;
    for (const json& h : hist)
        out += g_styled ? mark_lines(hist_text(h), kMarkOld, "(edited)") + "\n"
                        : "-# " + one_line(hist_text(h), 300) + " (edited)\n";
    return out;
}

// The editsInContent fallback: only for other people's messages, only once the user's id is known.
bool history_in_content(const json& msg) {
    return edits_in_content() && !g_self_id.empty() && !own_message(msg);
}

// The content for a cached message as Phoenix should show it now (deleted marker, fallback history),
// noted for the outgoing guard.
std::string content_for(const std::string& id, Cached* c, bool deleted) {
    json hist = c->full.value("_cinder_in_content", false) ? c->full.value("_cinder_history", json::array()) : json::array();
    if (!hist.is_array()) hist = json::array();
    std::string prefix = history_prefix(hist);
    std::string out = prefix + (deleted && g_styled ? mark_lines(c->original, kMarkDeleted) : c->original);
    note_written(id, out, prefix, c->original);
    return out;
}

// Marks the cached message deleted. What Phoenix should show from now on: its red words, or, when
// it has none to paint (a picture, a sticker, an emoji or a link alone, or no paint hook),
// index.tsx's "deleted" label.
json deleted_message(const std::string& id, Cached* c, bool can_mark = true) {
    // The fallback's history stays in a deleted message only where it was already in its content.
    if (!history_in_content(c->full)) c->full.erase("_cinder_in_content");
    c->full["_cinder_deleted"] = true;
    set_red(id, !c->full.value("_cinder_hl_off", false));
    c->full["_cinder_marked"] = can_mark && g_styled && mark_lines(c->original, kMarkDeleted) != c->original;
    changed(id, *c);
    json d = clean(c->full);
    d["content"] = content_for(id, c, can_mark);
    return d;
}

// Returns a replacement frame, or empty if the frame should pass through untouched.
std::string on_delete(const json& frame, const std::string& id, const std::string& channel, const json& guild) {
    json rec = {{"type", "delete"}, {"at", now_iso()}, {"id", id}, {"channel_id", channel}};
    if (!guild.is_null()) rec["guild_id"] = guild;
    Cached* c = find(id);
    const bool own = g_own_deletes.erase(id) > 0, gone = g_own_gone.erase(id) > 0 || (own && !g_keeps_own);
    if (!c) {
        rec["uncached"] = true;
        g_stats.deletes_uncached++;
        emit(rec);
        return {};
    }
    if (ignored(c->full) || !log_deletes()) return {};
    rec["message"] = trim(c->full);
    rec["message"]["content"] = c->original;
    emit(rec);
    g_stats.deletes_logged++;
    if (c->full.value("_cinder_deleted", false)) return {};
    json d = deleted_message(id, c);
    if (own && !g_keeps_own) {
        if (g_own_early.size() > 500) g_own_early.clear();
        g_own_early.insert(id);
    }
    json out = {{"t", gone ? "MESSAGE_CREATE" : "MESSAGE_UPDATE"}, {"op", 0}, {"d", d}};
    if (frame.contains("s")) out["s"] = frame["s"];
    g_stats.frames_rewritten++;
    return out.dump(-1, ' ', false, json::error_handler_t::replace);
}

// Many messages deleted at once (a moderator, a bot). The ones to keep are taken out of the frame,
// so Phoenix never deletes them, and each gets a MESSAGE_UPDATE that marks it: the first takes the
// frame's place when nothing else is left in it, the others go through the injector. Where Cinder
// can't inject they are kept with the label, which needs no frame.
std::string on_bulk_delete(const json& frame, std::vector<std::string>& inject, bool can_inject) {
    const json& d = frame["d"];
    const std::string channel = str(d, "channel_id");
    json left = json::array();
    std::vector<std::string> keep;
    for (const json& x : d["ids"]) {
        if (!x.is_string()) { left.push_back(x); continue; }
        const std::string id = x.get<std::string>();
        Cached* c = find(id);
        json rec = {{"type", "delete"}, {"at", now_iso()}, {"id", id}, {"channel_id", channel}, {"bulk", true}};
        if (!c) {
            rec["uncached"] = true;
            g_stats.deletes_uncached++;
            emit(rec);
            left.push_back(x);
            continue;
        }
        if (ignored(c->full) || !log_deletes()) { left.push_back(x); continue; }
        rec["message"] = trim(c->full);
        rec["message"]["content"] = c->original;
        emit(rec);
        g_stats.deletes_logged++;
        keep.push_back(id);
    }
    if (keep.empty()) return {};
    std::string out;
    for (const std::string& id : keep) {
        Cached* c = find(id);
        if (!c) continue;   // one deleted long before lost its place to those here
        const bool in_place = left.empty() && out.empty();
        json now;
        if (c->full.value("_cinder_deleted", false)) {   // deleted before: only a frame in the bulk delete's place is needed
            if (!in_place) continue;
            now = clean(c->full);
            now["content"] = content_for(id, c, c->full.value("_cinder_marked", false) && !c->full.value("_cinder_hl_off", false));
        } else now = deleted_message(id, c, in_place || can_inject);
        json u = {{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", std::move(now)}};
        if (in_place && frame.contains("s")) u["s"] = frame["s"];
        std::string text = u.dump(-1, ' ', false, json::error_handler_t::replace);
        if (in_place) out = std::move(text);
        else if (can_inject) inject.push_back(std::move(text));
    }
    g_stats.frames_rewritten++;
    if (!out.empty()) return out;
    json rest = frame;
    rest["d"]["ids"] = std::move(left);
    return rest.dump(-1, ' ', false, json::error_handler_t::replace);
}

// Vencord's logDeletedAttachments: an edit that takes a picture or file out of someone else's
// message. It is put back into d, in its old place; index.tsx says how many are deleted. Not in the
// user's own messages: Phoenix sends their attachments along with the next edit. Whether d changed.
bool keep_attachments(const Cached* c, json& d) {
    auto now = d.find("attachments");
    auto was = c->full.find("attachments");
    if (now == d.end() || !now->is_array() || was == c->full.end() || !was->is_array()) return false;
    if (!opt("logDeletedAttachments", true) || !log_edits() || own_message(c->full) || ignored(c->full)) return false;
    auto in = [](const json& list, const std::string& id) -> const json* {
        for (const json& a : list) if (a.is_object() && str(a, "id") == id) return &a;
        return nullptr;
    };
    json all = json::array();
    bool kept = false;
    for (const json& a : *was) {
        const std::string id = a.is_object() ? str(a, "id") : std::string();
        if (id.empty()) continue;
        if (const json* n = in(*now, id)) { all.push_back(*n); continue; }
        all.push_back(a);
        all.back()["_cinder_deleted"] = true;
        kept = true;
    }
    if (!kept) return false;
    for (const json& n : *now) if (!n.is_object() || !in(*was, str(n, "id"))) all.push_back(n);
    *now = std::move(all);
    return true;
}

// The user id and the channels' parents in a READY, GUILD_CREATE or INITIAL_GUILD frame, read without building the
// JSON tree: READY is megabytes (12.8 MB with 99 servers), and what is needed of it is a few hundred
// KB. In READY the servers are in d.guilds; in the other two d is the server.
struct ServerScan : json::json_sax_t {
    enum At : uint8_t { Skip, Frame, D, User, Guilds, Guild, Channels, Channel };
    const bool ready;
    bool saw_d = false, saw_user = false;
    std::string self_id;
    std::vector<std::pair<std::string, std::string>> channels;   // id, parent id (empty: none)

    explicit ServerScan(bool is_ready) : ready(is_ready) {}

    bool start_object(std::size_t) override {
        At a = Skip;
        if (path_.empty()) a = Frame;
        else if (path_.back() == Frame && key_ == "d") { a = ready ? D : Guild; saw_d = true; }
        else if (path_.back() == D && key_ == "user") { a = User; saw_user = true; }
        else if (path_.back() == Guilds) a = Guild;
        else if (path_.back() == Channels) { a = Channel; id_.clear(); parent_.clear(); }
        path_.push_back(a);
        return true;
    }
    bool end_object() override {
        if (path_.back() == Channel && !id_.empty()) channels.emplace_back(std::move(id_), std::move(parent_));
        path_.pop_back();
        return true;
    }
    bool start_array(std::size_t) override {
        At a = Skip;
        if (!path_.empty() && path_.back() == D && key_ == "guilds") a = Guilds;
        else if (!path_.empty() && path_.back() == Guild && (key_ == "channels" || key_ == "threads")) a = Channels;
        path_.push_back(a);
        return true;
    }
    bool end_array() override { path_.pop_back(); return true; }
    bool key(string_t& k) override {
        if (path_.back() != Skip) key_ = k;
        return true;
    }
    bool string(string_t& v) override {
        if (path_.empty()) return true;
        if (path_.back() == User && key_ == "id") self_id = v;
        else if (path_.back() == Channel && key_ == "id") id_ = v;
        else if (path_.back() == Channel && key_ == "parent_id") parent_ = v;
        return true;
    }
    bool null() override { return true; }
    bool boolean(bool) override { return true; }
    bool number_integer(number_integer_t) override { return true; }
    bool number_unsigned(number_unsigned_t) override { return true; }
    bool number_float(number_float_t, const string_t&) override { return true; }
    bool binary(binary_t&) override { return true; }
    bool parse_error(std::size_t, const std::string&, const nlohmann::detail::exception&) override { return false; }

private:
    std::vector<At> path_;                // what each open object or array is
    std::string key_, id_, parent_;       // the last key in an object that is read; the open channel
};

void read_servers(const std::string& t, const std::string& frame) {
    ServerScan scan(t == "READY");
    bool ok = json::sax_parse(frame, &scan) && scan.saw_d;
    std::lock_guard<std::mutex> lk(g_mu);
    if (!ok) { g_stats.parse_errors++; return; }
    if (scan.ready) {
        if (scan.saw_user) g_self_id = std::move(scan.self_id);
        std::erase_if(g_parent, [](const auto& c) { return !g_ahead.contains(c.first); });
        g_ahead.clear();
    } else if (t == "INITIAL_GUILD") {
        for (const auto& c : scan.channels) g_ahead.insert(c.first);
    }
    for (auto& [id, parent] : scan.channels) {
        if (parent.empty()) g_parent.erase(id);
        else g_parent[id] = std::move(parent);
    }
}

// A newer version d of the cached message c: taken in, with the text before it in the history. Gives the message as Phoenix
// should get it, null when Discord's own will do. loaded: it came with a channel's messages, and Phoenix has Discord's text
// from there, so the history can only be drawn.
json take_update(const std::string& id, Cached* c, json& d, bool loaded = false) {
    const bool kept = keep_attachments(c, d);
    // What Phoenix should get, null when Discord's own will do.
    auto pass = [&] { return kept ? d : json(); };
    if (!d.contains("content") || !d["content"].is_string()) {
        // embed unfurl etc.: merge so the cached copy stays current
        for (auto it = d.begin(); it != d.end(); ++it) c->full[it.key()] = it.value();
        note_gone(id, c->full);
        changed(id, *c);
        return pass();
    }
    std::string before = c->original, after = d["content"].get<std::string>();
    json prev_edited = c->full.value("edited_timestamp", json());   // when `before` was written
    for (auto it = d.begin(); it != d.end(); ++it) c->full[it.key()] = it.value();
    note_gone(id, c->full);
    changed(id, *c);
    if (before == after) return pass();
    c->original = after;
    // Discord's text goes to Phoenix as it is (the frame passes through), so no history is in
    // the content any more unless the fallback below writes it again.
    c->full.erase("_cinder_in_content");
    if (ignored(c->full) || !log_edits()) return pass();
    json rec = {{"type", "edit"}, {"at", now_iso()}, {"id", id}, {"channel_id", str(d, "channel_id")},
                {"before", before}, {"after", after}, {"message", trim(c->full)}};
    if (d.contains("edited_timestamp")) rec["edited_timestamp"] = d["edited_timestamp"];
    emit(rec);
    g_stats.edits_logged++;
    // Vencord's makeEdit: the old text, stamped with the time of the edit that replaced it.
    json& hist = c->full["_cinder_history"];
    if (!hist.is_array()) hist = json::array();
    // Vencord's firstEditTimestamp: when the oldest logged version was written (the message's
    // own time unless it had been edited before Cinder saw it).
    if (hist.empty() && !c->full.contains("_cinder_first_edit"))
        c->full["_cinder_first_edit"] = prev_edited.is_string() ? prev_edited : c->full.value("timestamp", json());
    json at = d.value("edited_timestamp", json());
    hist.push_back({{"content", before}, {"timestamp", at.is_string() ? at : json(now_iso())}});
    const size_t most = g_kept_weight < kMaxKept ? kMaxVersions : kFewVersions;
    if (hist.size() > most) {   // the oldest go, and the next one was written when the last of them was replaced
        const auto first = hist.end() - (ptrdiff_t)most;
        c->full["_cinder_first_edit"] = (first - 1)->value("timestamp", json());
        hist.erase(hist.begin(), first);
    }
    changed(id, *c);
    // The history is drawn under the message (index.tsx), never written into its text: Phoenix's
    // edit box starts from the stored content, so history there would be sent to Discord with
    // the next edit. The editsInContent fallback (off by default) writes it into other people's
    // messages only, which the user cannot edit.
    if (loaded || !history_in_content(c->full)) return pass();
    c->full["_cinder_in_content"] = true;
    json nd = d;
    nd["content"] = content_for(id, c, false);
    return nd;
}

// Discord's own times, "2026-12-14T02:00:00.123000+00:00", the fraction only where there is one. Anything else says nothing.
bool edited_later(const json& a, const json& b) {
    auto utc = [](const json& t) -> std::string {
        if (!t.is_string()) return {};
        const std::string& s = t.get_ref<const std::string&>();
        const size_t end = s.find_first_of("Z+-", 19);
        if (end == std::string::npos || (s.compare(end, std::string::npos, "Z") && s.compare(end, std::string::npos, "+00:00"))) return {};
        return s.substr(0, end);
    };
    const std::string newer = utc(a), older = utc(b);
    return !newer.empty() && newer > older && (b.is_null() || !older.empty());
}

// inject: frames to hand Phoenix after this one (on_bulk_delete).
std::string process(const std::string& t, json& frame, std::vector<std::string>& inject, bool can_inject) {
    json& d = frame["d"];
    if (t == "THREAD_LIST_SYNC") { note_channels(d, "threads"); return {}; }
    if (t == "CHANNEL_CREATE" || t == "CHANNEL_UPDATE" || t == "THREAD_CREATE" || t == "THREAD_UPDATE") { note_channel(d); return {}; }
    if (t == "CHANNEL_DELETE" || t == "THREAD_DELETE") { g_parent.erase(str(d, "id")); return {}; }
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
        const json now = take_update(id, c, d);
        if (now.is_null()) return {};
        json out = {{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", clean(now)}};
        if (frame.contains("s")) out["s"] = frame["s"];
        g_stats.frames_rewritten++;
        return out.dump(-1, ' ', false, json::error_handler_t::replace);
    }
    if (t == "MESSAGE_DELETE")
        return on_delete(frame, str(d, "id"), str(d, "channel_id"), d.value("guild_id", json()));
    if (t == "MESSAGE_DELETE_BULK" && d.contains("ids") && d["ids"].is_array()) return on_bulk_delete(frame, inject, can_inject);
    return {};
}

} // namespace

void msglog_set_log_limit(long bytes) { g_log_limit = bytes; }

void msglog_open(const std::filesystem::path& path) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_log_path = path;
}

// A server with all its channels.
static bool server_event(const std::string& t) { return t == "GUILD_CREATE" || t == "INITIAL_GUILD"; }

// Channel events: only read, for the parents (never change the frame).
static bool channel_event(const std::string& t) {
    return server_event(t) || t == "CHANNEL_CREATE" || t == "CHANNEL_UPDATE" || t == "CHANNEL_DELETE" ||
           t == "THREAD_CREATE" || t == "THREAD_UPDATE" || t == "THREAD_DELETE" || t == "THREAD_LIST_SYNC";
}

bool msglog_wants(const std::string& t) {
    return t == "READY" || t == "MESSAGE_CREATE" || t == "MESSAGE_UPDATE" || t == "MESSAGE_DELETE" || t == "MESSAGE_DELETE_BULK" ||
           channel_event(t);
}

static bool (*g_injector)(const std::string& frame) = nullptr;
static bool (*g_can_inject)() = nullptr;
static bool can_inject() { return g_injector && g_can_inject && g_can_inject(); }

// What comes from Discord cannot set private cache flags or seed edit history.
static void drop_private(json& d) {
    for (auto it = d.begin(); it != d.end();)
        if (it.key().starts_with("_cinder_")) it = d.erase(it);
        else ++it;
}

static std::string handle_locked(const std::string& t, json& frame, std::vector<std::string>& inject, bool injects) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (frame.is_discarded() || !frame.contains("d") || !frame["d"].is_object()) {
        g_stats.parse_errors++;
        return {};
    }
    if (t == "MESSAGE_CREATE" || t == "MESSAGE_UPDATE") drop_private(frame["d"]);
    try { return process(t, frame, inject, injects); }
    catch (const json::exception&) { g_stats.parse_errors++; return {}; }
}
static std::string handle(const std::string& t, json frame) {
    std::vector<std::string> inject;
    std::string out = handle_locked(t, frame, inject, can_inject());
    for (const std::string& f : inject) g_injector(f);
    return out;
}

// Whether ignoreChannels lists anything: the channels' parents matter only then.
static bool ignores_channels() {
    json v = cinder_setting("MessageLogger", "ignoreChannels");
    return v.is_string() && v.get<std::string>().find_first_not_of(" ,\t\r\n") != std::string::npos;
}

// The frames waiting for Cinder's background thread, oldest first.
enum class Kind : uint8_t { Login, Message, Channel };   // READY; message frames; servers and channels
struct Queued { Kind kind; std::string frame; };
static std::mutex g_queued_mu;
static std::deque<std::shared_ptr<const Queued>> g_queued;

static void queue_frame(const std::string& t, const uint8_t* p, size_t n) {
    auto q = std::make_shared<const Queued>(Queued{t == "READY" ? Kind::Login : channel_event(t) ? Kind::Channel : Kind::Message, std::string((const char*)p, n)});
    {
        std::lock_guard<std::mutex> lk(g_queued_mu);
        g_queued.push_back(q);
    }
    cinder_defer([t, q] {
        // Out of the queue once handled, however that ends (jobs run in order, so it is the first).
        struct Done { ~Done() { std::lock_guard<std::mutex> lk(g_queued_mu); g_queued.pop_front(); } } done;
        if (t == "READY") {   // without the token that may be in it, which this has no use for
            std::string frame = q->frame, secret;
            read_servers(t, token_guard::hide_ready(&frame, &secret) ? frame : std::string());
        } else if (server_event(t)) read_servers(t, q->frame);
        else handle(t, json::parse(q->frame, nullptr, false));
    });
}

// Whether JSON text has a digit written as an escape (\u0030 to \u0039): an id with one would not
// be found by its digits.
static bool has_escaped_digit(const std::string& s) {
    for (size_t i = 0; (i = s.find("\\u003", i)) != std::string::npos; i++)
        if (i + 5 < s.size() && isdigit((unsigned char)s[i + 5])) return true;
    return false;
}

// Whether a queued frame can change what an edit or delete of this message does: a frame about the
// message itself, or, for a cached message, READY (the user's id decides whose message it is) and,
// while ignoreChannels lists something, a channel event (the parent of the message's channel). Other
// messages and channel updates do not count: in a busy server one is nearly always queued, and
// waiting for it held up Discord's events for up to 0.2 s. The text search can only find too many.
static bool needs_queue(const std::string& id) {
    bool login = false, channels = false;
    {
        std::lock_guard<std::mutex> lk(g_queued_mu);
        for (const auto& q : g_queued) {
            if (q->kind == Kind::Login) login = true;
            else if (q->kind == Kind::Channel) channels = true;
            else if (q->frame.find(id) != std::string::npos || has_escaped_digit(q->frame)) return true;
        }
    }
    if (!login && !(channels && ignores_channels())) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    return find(id) != nullptr;
}

// Runs on Phoenix's gateway thread, so only what can change the frame stays there. READY (Cinder
// reads the user id and channels from megabytes of JSON), MESSAGE_CREATE (cached), the channel
// events never change it: they are copied and read on Cinder's background thread. An edit or a delete
// (MESSAGE_DELETE_BULK too) may be rewritten, so it is handled here. It waits for the queued frames
// only if they matter to it: right after login READY is still being read, and waiting for that on
// every edit held up all of Discord's events.
std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n) {
    if (!msglog_wants(t)) return {};
    // READY and the channel events are read even while the plugin is off: the user's id decides
    // which messages are their own once it is turned on (their own edits are never rewritten), and
    // the channels' parents which are ignored. Also while ignoreChannels is empty: once it is set, there is
    // no second GUILD_CREATE or INITIAL_GUILD to learn them from. (Copying a server of 1.6 MB costs
    // ~0.5 ms here, once.)
    if (t != "READY" && !channel_event(t) && !cinder_plugin_enabled("MessageLogger", false)) return {};
    if (t == "READY" || t == "MESSAGE_CREATE" || channel_event(t)) {
        queue_frame(t, p, n);
        return {};
    }
    json frame = json::parse(p, p + n, nullptr, false);
    if (frame.is_object() && frame.contains("d") && frame["d"].is_object()) {
        const json& d = frame["d"];
        bool wait = false;
        if (auto ids = d.find("ids"); t == "MESSAGE_DELETE_BULK" && ids != d.end() && ids->is_array()) {
            for (const json& x : *ids) if (x.is_string() && (wait = needs_queue(x.get<std::string>()))) break;
        } else wait = needs_queue(str(d, "id"));
        if (wait) cinder_defer_drain();
    }
    return handle(t, std::move(frame));
}

MsgLogStats msglog_stats() {
    std::lock_guard<std::mutex> lk(g_mu);
    MsgLogStats s = g_stats;
    s.in_cache = g_cache.size();
    return s;
}

void msglog_set_styled(bool on) { g_styled = on; }

namespace {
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
    if (d.contains("_cinder_first_edit")) d["firstEditTimestamp"] = d["_cinder_first_edit"];
    d = clean(d);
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
    st.edited = !c->full.value("_cinder_history", json::array()).empty() || kept_attachments(c->full);
    st.highlight_off = c->full.value("_cinder_hl_off", false);
    return st;
}

std::vector<std::string> msglog_history_ids(const std::string& channel_id) {
    std::lock_guard<std::mutex> lk(g_mu);
    std::vector<std::string> ids;
    with_history(channel_id, [&](const std::string& id, const Cached&, bool, const json&) { ids.push_back(id); });
    return ids;
}

void msglog_set_can_overlay(bool (*can)()) { g_can_overlay = can; }

bool msglog_overlay() {
    static std::atomic<unsigned> seen{0};       // the settings' generation + 1 this was read at
    static std::atomic<bool> chosen{false};
    const unsigned now = cinder_settings_generation() + 1;
    if (seen.load(std::memory_order_acquire) != now) {
        const json v = cinder_setting("MessageLogger", "deleteStyle");
        chosen = v.is_string() && v.get_ref<const std::string&>() == "overlay" && cinder_plugin_enabled("MessageLogger", false);
        seen.store(now, std::memory_order_release);
    }
    return chosen && g_can_overlay && g_can_overlay();
}

uint32_t msglog_row_tint(uint64_t id) {
    {
        std::lock_guard<std::mutex> lk(g_red_mu);
        if (!g_red.count(id)) return 0;
    }
    return msglog_overlay() ? 0xF0474726 : 0;   // deleteStyleOverlay.css: hsl(0 85% 61%) at 15%
}

void msglog_set_can_grey(bool (*can)()) { g_can_grey = can; }

GreyImages msglog_row_images(uint64_t id, std::vector<GreyAttachment>* attachments) {
    GreyImages which = GreyImages::all;
    {
        std::lock_guard<std::mutex> lk(g_red_mu);
        if (!g_red.count(id)) {
            auto it = g_gone_of.find(id);
            if (it == g_gone_of.end()) return GreyImages::none;
            which = GreyImages::removed;
            *attachments = it->second;
        }
    }
    return cinder_plugin_enabled("MessageLogger", false) ? which : GreyImages::none;
}

void msglog_set_can_red_row(bool (*can)()) { g_can_red_row = can; }

std::string msglog_toggle_highlight(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c || !c->full.value("_cinder_deleted", false)) return {};
    bool off = !c->full.value("_cinder_hl_off", false);
    c->full["_cinder_hl_off"] = off;
    changed(id, *c);
    set_red(id, !off);
    // Without the paint hook the red is index.tsx's label, which reads the flag: nothing to send.
    if (!c->full.value("_cinder_marked", false)) return {};
    json d = clean(c->full);
    d["content"] = content_for(id, c, !off);
    return dump_frame("MESSAGE_UPDATE", d);
}

std::string msglog_clear_history(const std::string& id, bool can_remove) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c) return {};
    if (c->full.value("_cinder_deleted", false) && can_remove) {
        // Vencord: a deleted message leaves the chat. Forgotten here at once (its label and history
        // go on the next draw); the MESSAGE_DELETE removes the row.
        json d = {{"id", id}, {"channel_id", str(c->full, "channel_id")}};
        if (c->full.contains("guild_id")) d["guild_id"] = c->full["guild_id"];
        forget(id);
        set_red(id, false);
        note_gone(id, json::object());
        return dump_frame("MESSAGE_DELETE", d);
    }
    // An edited message (or a deleted one where Cinder cannot take the row away, macOS: it stays
    // marked deleted rather than look like a live message) loses its edit history. It is drawn from
    // the cache, so it is gone on the next draw. Only the fallback's history in the content needs a
    // frame to take it out again.
    c->full.erase("_cinder_history");
    c->full.erase("_cinder_first_edit");
    // The same for attachments an edit took out: Phoenix has them back in the message.
    const bool gone = kept_attachments(c->full) != 0;
    if (gone) {
        json left = json::array();
        for (json& a : c->full["attachments"]) if (!a.is_object() || !a.contains("_cinder_deleted")) left.push_back(std::move(a));
        c->full["attachments"] = std::move(left);
        note_gone(id, c->full);
    }
    changed(id, *c);
    if (!c->full.value("_cinder_in_content", false) && !gone) return {};
    c->full.erase("_cinder_in_content");
    json d = clean(c->full);
    d["content"] = c->original;
    return dump_frame("MESSAGE_UPDATE", d);
}

std::string msglog_update_frame(const std::string& id, const std::string& content) {
    std::lock_guard<std::mutex> lk(g_mu);
    Cached* c = find(id);
    if (!c) return {};
    json d = clean(c->full);
    d["content"] = content;
    return dump_frame("MESSAGE_UPDATE", d);
}

// What the entries say apart from the messages.
struct Drawn {
    bool grey = g_can_grey && g_can_grey();
    // The row is red, or all of its text is: no label, as in Vencord.
    bool shown = msglog_overlay() || (g_styled && g_can_red_row && g_can_red_row());
};

std::string msglog_entries_version(const std::string& channel_id) {
    const Drawn drawn{};
    std::lock_guard<std::mutex> lk(g_mu);
    show(channel_id);
    return std::to_string(g_history_version) + (drawn.grey ? "g" : "") + (drawn.shown ? "s" : "");
}

std::string msglog_entries_json(const std::string& channel_id) {
    const Drawn drawn{};
    std::lock_guard<std::mutex> lk(g_mu);
    json out = json::object();
    with_history(channel_id, [&](const std::string& id, const Cached& c, bool deleted, const json& hist) {
        const size_t gone = kept_attachments(c.full);
        json e = json::object();
        json edits = json::array();
        if (!c.full.value("_cinder_in_content", false))   // else the fallback already shows it
            for (const json& h : hist) edits.push_back(h.is_object() ? h : json{{"content", hist_text(h)}});
        e["edits"] = edits;
        // For the history modal: the current text and when the oldest logged version was written.
        e["content"] = c.original;
        e["timestamp"] = c.full.value("timestamp", json());
        e["firstEditTimestamp"] = c.full.value("_cinder_first_edit", c.full.value("timestamp", json()));
        e["deleted"] = deleted;
        e["deletedAttachments"] = drawn.grey ? kept_files(c.full) : gone;   // the line under the message: what isn't grey
        e["label"] = deleted && !drawn.shown && !c.full.value("_cinder_hl_off", false) && !c.full.value("_cinder_marked", false);
        out[id] = e;
    });
    return out.dump(-1, ' ', false, json::error_handler_t::replace);
}

namespace {
// "/api/v9/channels/1/messages/2?x" -> {"1", "2"}; {"1", ""} for ".../channels/1/messages".
bool message_path(const std::string& path, std::string* channel, std::string* message) {
    std::vector<std::string> seg;
    std::string p = path.substr(0, path.find('?'));
    size_t pos = 0;
    while (pos < p.size()) {
        size_t sl = p.find('/', pos);
        if (sl == std::string::npos) sl = p.size();
        if (sl > pos) seg.push_back(p.substr(pos, sl - pos));
        pos = sl + 1;
    }
    for (size_t i = 0; i + 2 < seg.size(); i++) {
        if (seg[i] != "channels" || seg[i + 2] != "messages") continue;
        if (i + 4 < seg.size()) return false;   // .../messages/<id>/reactions etc.
        *channel = seg[i + 1];
        *message = i + 3 < seg.size() ? seg[i + 3] : std::string();
        return true;
    }
    return false;
}

// The body without a history text Cinder wrote as a whole; empty when there was none.
std::string without_history(const std::string& method, const std::string& path, const std::string& body) {
    std::string channel, message;
    if (!message_path(path, &channel, &message)) return {};
    bool patch = method == "PATCH" && !message.empty(), post = method == "POST" && message.empty();
    if (!patch && !post) return {};
    if (body.find("content") == std::string::npos) return {};
    json j = json::parse(body, nullptr, false);
    if (!j.is_object() || !j.contains("content") || !j["content"].is_string()) return {};
    std::string content = j["content"].get<std::string>(), was = content;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (auto it = g_written.rbegin(); it != g_written.rend(); ++it) {
            if (patch && it->id != message) continue;
            if (content == it->full) { content = it->original; break; }
            if (!it->prefix.empty() && content.compare(0, it->prefix.size(), it->prefix) == 0) {
                content.erase(0, it->prefix.size());
                break;
            }
        }
        if (content == was) return {};
        g_stats.outgoing_stripped++;
    }
    vp_log("MessageLogger: took %zu bytes of Cinder's edit history out of an outgoing %s %s",
           was.size() - content.size(), method.c_str(), patch ? "edit" : "message");
    j["content"] = content;
    return j.dump(-1, ' ', false, json::error_handler_t::replace);
}
} // namespace

std::string msglog_guard_outgoing(const std::string& method, const std::string& path, const std::string& body) {
    std::string out = without_history(method, path, body);
    // A part of a marked message, copied into the box: its words still carry the invisible marks.
    std::string text = out.empty() ? body : out;
    if (!word_mark::strip(text)) return out;
    vp_log("MessageLogger: took Cinder's invisible marks out of an outgoing message");
    return text;
}

void msglog_remember(const json& messages, bool direct) {
    if (!messages.is_array()) return;
    std::lock_guard<std::mutex> lk(g_mu);
    for (const json& m : messages) {
        if (!m.is_object()) continue;
        std::string id = str(m, "id");
        if (id.empty()) continue;
        if (Cached* c = find(id)) {
            // The gateway's copy, with its edit history, wins. Only an edit nobody told of (the plugin was off, or the computer
            // asleep) is taken in, or a delete would put the older text back.
            if (c->full.value("_cinder_deleted", false) || !edited_later(m.value("edited_timestamp", json()), c->full.value("edited_timestamp", json()))) continue;
            json d = m;
            drop_private(d);
            try { take_update(id, c, d, true); } catch (const json::exception&) { g_stats.parse_errors++; }
            continue;
        }
        show(str(m, "channel_id"));             // opened or scrolled through: not the first to go, however old they are
        put(id, m, direct);
        g_stats.cached++;
    }
}

void msglog_mark_own_delete(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_own_deletes.size() > 500) g_own_deletes.clear();
    g_own_deletes.insert(id);
}

std::string msglog_own_answered(const std::string& id) {
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_own_early.erase(id) || g_keeps_own) return {};
    Cached* c = find(id);
    if (!c || !c->full.value("_cinder_deleted", false)) return {};   // cleared meanwhile
    json d = clean(c->full);
    d["content"] = content_for(id, c, c->full.value("_cinder_marked", false) && !c->full.value("_cinder_hl_off", false));
    return dump_frame("MESSAGE_CREATE", d);
}

void msglog_set_keeps_own(bool on) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_keeps_own = on;
}

bool msglog_keep_own(const std::string& id) {
    if (!cinder_plugin_enabled("MessageLogger", false)) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    const Cached* c = find(id);
    if (c && c->full.value("_cinder_deleted", false)) return true;   // the gateway was first
    if (!g_own_deletes.count(id)) return false;
    if (c && !ignored(c->full) && log_deletes()) return true;
    if (g_own_gone.size() > 500) g_own_gone.clear();
    g_own_gone.insert(id);
    return false;
}

// ---- Helpers for index.tsx (VencordNative.pluginHelpers.MessageLogger) -------------------------
// They only touch the cache above, so they are portable (macOS included). A frame for Phoenix
// (Windows: native.cpp's injector) is sent where Cinder can inject one; the drawn history and the
// "deleted" label need none, index.tsx draws them again from the cache.
namespace {
std::string arg_id(const json& args) {
    if (!args.is_array() || args.empty()) return {};
    return args[0].is_string() ? args[0].get<std::string>() : args[0].dump();
}
void send(const std::string& frame) {
    if (!frame.empty() && g_injector) g_injector(frame);
}
// toggleHighlight(messageId): Vencord's "Toggle Deleted Highlight".
json h_toggle(const json& args) { send(msglog_toggle_highlight(arg_id(args))); return true; }
// clearHistory(messageId): Vencord's clearMessageHistory (the edits go; a deleted message leaves).
json h_clear(const json& args) { send(msglog_clear_history(arg_id(args), can_inject())); return true; }
// historyIds(channelId): the cached messages of a channel that have history (deleted or edited).
json h_ids(const json& args) { return msglog_history_ids(arg_id(args)); }
// entries(channelId): {id: {edits: [{content, timestamp}], deleted, label}} for drawing.
json h_entries(const json& args) { return json::parse(msglog_entries_json(arg_id(args)), nullptr, false); }
// entriesVersion(channelId): another one when entries() may give something else, for any channel. The channel is on screen.
json h_version(const json& args) { return msglog_entries_version(arg_id(args)); }
// remember(messages, direct): channel history Phoenix loaded over REST, which doesn't say whether it is a DM's or group's.
json h_remember(const json& args) { if (args.is_array() && !args.empty()) msglog_remember(args[0], args.size() > 1 && args[1] == true); return nullptr; }
// ownDelete(messageId): the user is deleting the message (index.tsx's httpRequest).
json h_own_delete(const json& args) { msglog_mark_own_delete(arg_id(args)); return nullptr; }
// ownDeleted(messageId): Discord's answer to that came, and Phoenix has dropped its copy.
json h_own_deleted(const json& args) { send(msglog_own_answered(arg_id(args))); return nullptr; }
// guardOutgoing(method, path, body): the body without Cinder's history text, or null if unchanged.
json h_guard(const json& args) {
    if (!args.is_array() || args.size() < 3 || !args[0].is_string() || !args[1].is_string()) return nullptr;
    std::string body = args[2].is_string() ? args[2].get<std::string>() : args[2].dump();
    std::string out = msglog_guard_outgoing(args[0].get<std::string>(), args[1].get<std::string>(), body);
    if (out.empty()) return nullptr;
    return json::parse(out, nullptr, false);
}
NativeHelper h1{"MessageLogger", "toggleHighlight", h_toggle, true};
NativeHelper h2{"MessageLogger", "clearHistory", h_clear, true};
NativeHelper h3{"MessageLogger", "historyIds", h_ids, true};
NativeHelper h4{"MessageLogger", "entries", h_entries, true};
NativeHelper h8{"MessageLogger", "entriesVersion", h_version, true};
NativeHelper h5{"MessageLogger", "remember", h_remember, true};
NativeHelper h6{"MessageLogger", "ownDelete", h_own_delete, true};
NativeHelper h9{"MessageLogger", "ownDeleted", h_own_deleted, true};
NativeHelper h7{"MessageLogger", "guardOutgoing", h_guard, true};
} // namespace

void msglog_set_injector(bool (*inject)(const std::string& frame), bool (*can)()) {
    g_injector = inject;
    g_can_inject = can;
}
