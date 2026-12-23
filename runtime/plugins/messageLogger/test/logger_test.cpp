// Offline test: feed synthetic gateway frames to the message logger and check what Phoenix gets,
// the history kept for drawing, the outgoing guard and the settings' defaults.
#include "core/word_mark.h"
#include "plugins/messageLogger/logger.h"
#include "core/plugins.h"
#include "core/deferred.h"
#include "core/settings.h"
#include "json.hpp"
#include <windows.h>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <future>
#include <sstream>
#include <string>
#include "core/log.h"
#ifdef __GLIBC__
#include <malloc.h>
#endif
void vp_log(const char*, ...) {}
using json = nlohmann::json;
static int fails = 0;
static std::string feed(const char* t, const std::string& frame) {
    return msglog_on_event(t, (const uint8_t*)frame.data(), frame.size());
}
static void check(bool c, const char* what) { printf("%s %s\n", c ? "ok  " : "FAIL", what); if (!c) fails++; }
static json parse(const std::string& s) { return json::parse(s, nullptr, false); }
static json entry(const char* channel, const char* id) {
    json e = parse(msglog_entries_json(channel));
    return e.is_object() && e.contains(id) ? e[id] : json();
}
static void settings(const char* opts) {
    FILE* f = _wfopen(L"settings_test.json", L"wb");
    fprintf(f, R"({"plugins":{"MessageLogger":{"enabled":true%s%s}}})", *opts ? "," : "", opts);
    fclose(f);
    Sleep(1100);   // the settings file is re-read when its time changes
}
static std::string create(const char* id, const char* author, const char* content, bool bot = false) {
    json d = {{"id", id}, {"channel_id", "900"}, {"content", content}, {"author", {{"id", author}, {"username", "u"}}}};
    if (bot) d["author"]["bot"] = true;
    return feed("MESSAGE_CREATE", json({{"t", "MESSAGE_CREATE"}, {"op", 0}, {"d", d}}).dump());
}
static std::string edit(const char* id, const char* author, const char* content, bool bot = false) {
    json d = {{"id", id}, {"channel_id", "900"}, {"content", content}, {"edited_timestamp", "2026-12-14T02:00:00Z"},
              {"author", {{"id", author}, {"username", "u"}}}};
    if (bot) d["author"]["bot"] = true;
    return feed("MESSAGE_UPDATE", json({{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", d}}).dump());
}
static std::string del(const char* id) {
    return feed("MESSAGE_DELETE", json({{"t", "MESSAGE_DELETE"}, {"op", 0}, {"d", {{"id", id}, {"channel_id", "900"}}}}).dump());
}
static std::string content_of(const std::string& frame) {
    json j = parse(frame);
    return j.is_object() && j["d"].contains("content") ? j["d"]["content"].get<std::string>() : std::string("<none>");
}
static std::string guard(const char* method, const char* path, const json& body) {
    std::string r = msglog_guard_outgoing(method, path, body.dump());
    return r.empty() ? std::string("<unchanged>") : parse(r)["content"].get<std::string>();
}
// "key: { ... default: X," in index.tsx -> "X"
static std::string tsx_default(const std::string& tsx, const char* key) {
    size_t k = tsx.find(std::string("    ") + key + ": {");
    if (k == std::string::npos) return "<missing>";
    size_t d = tsx.find("default: ", k), end = tsx.find("},", k);
    if (d == std::string::npos || d > end) return "<no default>";
    size_t e = tsx.find_first_of(",\n", d);
    return tsx.substr(d + 9, e - d - 9);
}

int main() {
    DeleteFileW(L"msglog_test.jsonl");
    DeleteFileW(L"settings_test.json");
    cinder_settings_init(L"settings_test.json");
    msglog_open(L"msglog_test.jsonl");
    feed("READY", R"J({"t":"READY","op":0,"d":{"user":{"id":"41"}}})J");

    check(!std::filesystem::exists("msglog_test.jsonl"), "no log created on startup");
    // ---- Defaults (empty settings file): Vencord's -------------------------------------------
    {
        std::ifstream in("..\\index.tsx");
        std::stringstream ss;
        ss << in.rdbuf();
        std::string tsx = ss.str();
        check(tsx_default(tsx, "logToFile") == "false", "local file logging requires opt-in");
        check(tsx_default(tsx, "logDeletes") == "true" && tsx_default(tsx, "logEdits") == "true" &&
              tsx_default(tsx, "inlineEdits") == "true" && tsx_default(tsx, "ignoreBots") == "true" &&
              tsx_default(tsx, "ignoreSelf") == "false" && tsx_default(tsx, "ignoreUsers") == "\"\"" &&
              tsx_default(tsx, "ignoreChannels") == "\"\"" && tsx_default(tsx, "ignoreGuilds") == "\"\"",
              "index.tsx: Vencord's settings and defaults (ignoreSelf false, ignoreBots true, inlineEdits true)");
        check(tsx.find("\"Whether to ignore messages by yourself\"") != std::string::npos, "index.tsx: Vencord's ignoreSelf description");
        check(tsx_default(tsx, "editsInContent") == "false", "index.tsx: the content fallback is off by default");
    }
    for (const char* h : {"entries", "clearHistory", "toggleHighlight", "historyIds", "guardOutgoing", "ownDelete"}) {
        const NativeHelper* n = cinder_native_helper("MessageLogger", h);
        if (!n || !n->portable) { check(false, h); }
    }
    check(true, "native helpers registered and portable (macOS can call them)");

    // ---- Off until somebody turns it on ---------------------------------------------------------
    {
        const char* CREATE = R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"101","channel_id":"909","content":"first","author":{"id":"42","username":"alice"}}})J";
        const char* EDIT = R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"101","channel_id":"909","content":"second","edited_timestamp":"2026-12-14T01:01:00Z","author":{"id":"42","username":"alice"}}})J";
        const char* DEL = R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"101","channel_id":"909"}})J";
        check(!PluginDef{}.enabledByDefault, "a plugin that says nothing is off");
        feed("MESSAGE_CREATE", CREATE);
        feed("MESSAGE_UPDATE", EDIT);
        check(entry("909", "101").is_null() && feed("MESSAGE_DELETE", DEL).empty(), "nobody chose: nothing is kept");
        settings("");
        feed("MESSAGE_CREATE", CREATE);
        feed("MESSAGE_UPDATE", EDIT);
        check(!entry("909", "101").is_null() && !feed("MESSAGE_DELETE", DEL).empty(), "turned on: edits and deletes are kept");
    }

    // ---- Other people's messages ----------------------------------------------------------------
    check(feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","s":5,"op":0,"d":{"id":"111","channel_id":"900","guild_id":"800","content":"hello there","timestamp":"2026-12-14T01:00:00Z","author":{"id":"42","username":"alice","global_name":"Alice"},"attachments":[{"id":"1","filename":"cat.png","url":"https://cdn/cat.png","size":123}],"embeds":[],"mentions":[{"id":"7"}]}})J").empty(), "create passes through");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"112","channel_id":"901","content":"dm text","author":{"id":"43","username":"bob"}}})J");
    check(feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"111","channel_id":"900","embeds":[{"type":"image"}]}})J").empty(), "unfurl passes through");
    check(feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","s":6,"op":0,"d":{"id":"111","channel_id":"900","content":"hello there (edited)","edited_timestamp":"2026-12-14T01:01:00Z","author":{"id":"42","username":"alice"}}})J").empty(),
          "edit passes through untouched (history is drawn, not written)");
    json e = entry("900", "111");
    check(e.is_object() && e["edits"].size() == 1 && e["edits"][0]["content"] == "hello there" &&
          e["edits"][0]["timestamp"] == "2026-12-14T01:01:00Z" && e["deleted"] == false,
          "edit history kept for drawing: old text + time of the edit");
    json mj = parse(msglog_message_json("111"));
    check(mj["content"] == "hello there (edited)" && mj["editHistory"].size() == 1 && !mj.contains("_cinder_history"), "message json: Vencord's editHistory");
    check(e["content"] == "hello there (edited)" && e["timestamp"] == "2026-12-14T01:00:00Z" &&
          e["firstEditTimestamp"] == "2026-12-14T01:00:00Z", "history modal: current text, first version written at the message's time");
    check(mj["firstEditTimestamp"] == "2026-12-14T01:00:00Z" && !mj.contains("_cinder_first_edit"), "message json: Vencord's firstEditTimestamp");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"115","channel_id":"900","content":"v2","timestamp":"2026-12-14T01:00:00Z","edited_timestamp":"2026-12-14T01:30:00Z","author":{"id":"42","username":"alice"}}})J");
    feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"115","channel_id":"900","content":"v3","edited_timestamp":"2026-12-14T01:40:00Z","author":{"id":"42","username":"alice"}}})J");
    check(entry("900", "115")["firstEditTimestamp"] == "2026-12-14T01:30:00Z", "history modal: edited before Cinder saw it -> first logged version's own edit time");
    std::string d = feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","s":7,"op":0,"d":{"id":"111","channel_id":"900","guild_id":"800"}})J");
    json dj = parse(d);
    check(!dj.is_discarded() && dj["t"] == "MESSAGE_UPDATE" && dj["s"] == 7 && dj["d"]["id"] == "111" &&
          dj["d"]["author"]["username"] == "alice" && dj["d"]["attachments"].size() == 1 &&
          !dj["d"].contains("_cinder_history") && !dj["d"].contains("_cinder_deleted") && !dj["d"].contains("_cinder_marked") &&
          dj["d"]["content"] == "hello there (edited)", "delete becomes update, content unchanged (no paint hook)");
    e = entry("900", "111");
    check(e["deleted"] == true && e["label"] == true && e["edits"].size() == 1, "deleted: drawn label + history");
    check(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"111","channel_id":"900"}})J").empty(), "second delete passes through");
    check(del("999").empty(), "uncached delete passes through");
    feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["112"],"channel_id":"901"}})J");
    feed("MESSAGE_CREATE", "{broken json");
    feed("PRESENCE_UPDATE", R"J({"t":"PRESENCE_UPDATE","d":{}})J");

    // ---- The user's own messages: history recorded and drawn, the frame never touched ---------
    create("114", "41", "mine");
    check(edit("114", "41", "mine2").empty() && edit("114", "41", "mine3").empty(), "own edits pass through untouched");
    e = entry("900", "114");
    check(e.is_object() && e["edits"].size() == 2 && e["edits"][0]["content"] == "mine" && e["edits"][1]["content"] == "mine2",
          "own edits: history recorded (ignoreSelf off by default)");
    msglog_mark_own_delete("114");
    json od = parse(del("114"));
    check(od["t"] == "MESSAGE_CREATE" && od["d"]["content"] == "mine3", "own delete: added back, content exactly Discord's");

    // bots are ignored by default
    create("115", "50", "b1", true);
    edit("115", "50", "b2", true);
    check(entry("900", "115").is_null(), "ignoreBots by default");

    // ---- Clear Message History / Toggle Deleted Highlight -------------------------------------
    std::string cleared = msglog_clear_history("114");
    check(parse(cleared)["t"] == "MESSAGE_DELETE" && entry("900", "114").is_null(), "clear deleted: forgotten at once, MESSAGE_DELETE to inject");
    create("116", "42", "a");
    edit("116", "42", "b");
    check(!entry("900", "116").is_null(), "116 has history");
    check(msglog_clear_history("116").empty() && entry("900", "116").is_null() && !msglog_menu_state("116").edited,
          "clear edits: gone from the drawn history, no frame needed");
    // macOS (no gateway injection): a cleared deleted message keeps its "deleted" mark, loses its edits
    check(msglog_clear_history("111", false).empty() && entry("900", "111")["deleted"] == true &&
          entry("900", "111")["edits"].empty() && entry("900", "111")["label"] == true, "clear deleted without injection: stays marked deleted, edits gone");
    check(msglog_toggle_highlight("111").empty() && entry("900", "111")["label"] == false, "toggle highlight (no paint hook): label off");
    msglog_toggle_highlight("111");
    check(entry("900", "111")["label"] == true, "toggle highlight again: label on");

    // ---- Old setting name still honoured ------------------------------------------------------
    create("113", "44", "x");
    settings(R"("showDeleted":false)");
    check(del("113").empty(), "showDeleted=false respected");
    settings(R"("logDeletes":false)");
    create("117", "44", "x");
    check(del("117").empty(), "logDeletes=false respected");

    // ---- The editsInContent fallback: other people's messages only ------------------------------
    settings(R"("editsInContent":true)");
    create("130", "42", "v1");
    check(content_of(edit("130", "42", "v2")) == "-# v1 (edited)\nv2", "fallback: other's edit written above");
    check(entry("900", "130")["edits"].empty(), "fallback: not drawn twice");
    create("131", "41", "o1");
    check(edit("131", "41", "o2").empty(), "fallback: own edit still never rewritten");
    check(entry("900", "131")["edits"].size() == 1, "fallback: own edit drawn instead");

    // ---- Outgoing guard ---------------------------------------------------------------------------
    check(guard("PATCH", "/api/v9/channels/900/messages/130", {{"content", "-# v1 (edited)\nv2 more"}}) == "v2 more", "guard: PATCH strips Cinder's prefix");
    check(guard("PATCH", "/channels/900/messages/130", {{"content", "-# v1 (edited)\nv2"}}) == "v2", "guard: whole rewritten content -> Discord's");
    check(guard("PATCH", "/channels/900/messages/130", {{"content", "v2"}}) == "<unchanged>", "guard: clean content untouched");
    check(guard("PATCH", "/channels/900/messages/130", {{"content", "-# v0 (edited)\nv2"}}) == "<unchanged>", "guard: look-alike text untouched");
    check(guard("PATCH", "/channels/900/messages/131", {{"content", "-# v1 (edited)\nx"}}) == "<unchanged>", "guard: another message's prefix untouched on PATCH");
    std::string post = msglog_guard_outgoing("POST", "/channels/900/messages", json({{"content", "-# v1 (edited)\nhey"}, {"nonce", "5"}}).dump());
    check(parse(post)["content"] == "hey" && parse(post)["nonce"] == "5", "guard: POST strips it, rest of the body kept");
    check(msglog_guard_outgoing("PUT", "/channels/900/messages/130/reactions/x/@me", "{\"content\":\"-# v1 (edited)\\n\"}").empty() &&
          msglog_guard_outgoing("POST", "/channels/900/messages", "not json").empty(), "guard: other routes and bodies untouched");
    check(content_of(msglog_clear_history("130")) == "v2" && entry("900", "130").is_null(), "fallback: clear restores Discord's text");

    // ---- Paint hook live (Windows): red markers for deleted, history still drawn -----------------
    settings("");
    msglog_set_styled(true);
    const auto& M = word_mark::mark(word_mark::Edited);
    const auto& D = word_mark::mark(word_mark::Deleted);
    // Phoenix keeps only the first of several invisible characters in a row, so a mark is one.
    check(M.size() == word_mark::size && D.size() == word_mark::size && M != D, "one character marks a word");
    const std::string HIST = "line" + M + " one" + M + "\nline" + M + " two" + M + " (edited)" + M + "\n";
    create("120", "45", "line one\nline two");
    check(edit("120", "45", "new").empty(), "styled: edit passes through");
    check(entry("900", "120")["edits"][0]["content"] == "line one\nline two", "styled: history drawn");
    const std::string red = content_of(del("120"));
    check(red == "new" + D, "styled delete: red markers, no history in the content");
    check(word_mark::at((const uint8_t*)red.data(), red.size(), 3, word_mark::Deleted) &&
          !word_mark::at((const uint8_t*)red.data(), red.size(), 3, word_mark::Edited), "styled delete: the paint hook knows the word");
    check(entry("900", "120")["label"] == false, "styled delete: no label (the red is painted)");
    check(content_of(msglog_toggle_highlight("120")) == "new", "styled toggle: markers off");
    check(content_of(msglog_toggle_highlight("120")) == "new" + D, "styled toggle: markers on");
    check(guard("PATCH", "/channels/900/messages/120", {{"content", "new" + D}}) == "new", "guard: marked deleted content -> Discord's");
    settings(R"("editsInContent":true)");
    create("125", "45", "line one\nline two");
    check(content_of(edit("125", "45", "new")) == HIST + "new", "styled fallback: old version above, faded markers");
    check(content_of(del("125")) == HIST + "new" + D, "styled fallback delete: red marker, history kept");
    check(guard("PATCH", "/channels/900/messages/125", {{"content", HIST + "new!"}}) == "new!", "guard: styled prefix stripped");
    create("126", "41", "line one\nline two");
    edit("126", "41", "new");
    msglog_mark_own_delete("126");
    check(content_of(del("126")) == "new" + D, "own deleted message: never any history in it");
    // markdown syntax and URLs keep working
    create("121", "45", "# big https://x.y/z");
    check(content_of(del("121")) == "# big" + D + " https://x.y/z", "heading kept, URL left alone");
    create("122", "45", "see `a b` now \xF0\x9F\x98\x80\n```js\nlet x = 1;\n```\nend");
    check(content_of(del("122")) == "see" + D + " `a" + D + " b" + D + "` now" + D + " \xF0\x9F\x98\x80\n```js\nlet x = 1;" + D + "\n```\nend" + D,
          "fences untouched, code lines marked at the end, code span marked inside, emoji unmarked");
    create("123", "45", "**bold** ~~x~~ **");
    check(content_of(del("123")) == "**bold" + D + "** ~~x" + D + "~~ **", "marker inside closing delimiters");

    // A message with no word that takes a mark keeps the label, also after the highlight went off and on
    struct { const char *id, *text, *what; } bare[] = {{"150", "https://x.y/z", "a link"}, {"151", "\xF0\x9F\x98\x80", "an emoji"},
        {"152", "<:wave:100000000000000001>", "a custom emoji"}, {"153", "<@100000000000000002>", "a mention"},
        {"154", "", "no text"}};
    for (const auto& b : bare) {
        create(b.id, "45", b.text);
        check(content_of(del(b.id)) == b.text && entry("900", b.id)["label"] == true, (std::string("styled delete, only ") + b.what + ": label").c_str());
        check(msglog_toggle_highlight(b.id).empty() && entry("900", b.id)["label"] == false, (std::string("styled toggle, only ") + b.what + ": no label").c_str());
        check(msglog_toggle_highlight(b.id).empty() && entry("900", b.id)["label"] == true, (std::string("styled toggle back, only ") + b.what + ": label").c_str());
    }
    create("155", "45", "see https://x.y/z");
    check(content_of(del("155")) == "see" + D + " https://x.y/z" && entry("900", "155")["label"] == false, "styled delete, a word and a link: no label");

    // ---- Vencord's ignore lists -------------------------------------------------------------------
    settings(R"("ignoreUsers":"99, 46","ignoreChannels":"777")");
    create("140", "46", "x");
    edit("140", "46", "y");
    check(entry("900", "140").is_null(), "ignoreUsers");

    cinder_defer_drain();
    check(!std::filesystem::exists("msglog_test.jsonl"), "no disk history by default");
    MsgLogStats s = msglog_stats();
    printf("cached=%zu deletes=%zu uncached=%zu edits=%zu parse_errors=%zu rewritten=%zu stripped=%zu\n",
           s.cached, s.deletes_logged, s.deletes_uncached, s.edits_logged, s.parse_errors, s.frames_rewritten, s.outgoing_stripped);
    check(s.cached == 24 && s.deletes_logged == 17 && s.deletes_uncached == 1 && s.edits_logged == 11 && s.parse_errors == 1 &&
          s.frames_rewritten == 17 && s.outgoing_stripped == 5, "stats");
    // ---- ignoreChannels also matches the channel's parent (Vencord: a category, a thread's channel)
    auto msg_in = [](const char* t, const char* channel, const char* id, const char* content) {
        json d = {{"id", id}, {"channel_id", channel}, {"content", content}, {"author", {{"id", "45"}, {"username", "u"}}}};
        if (std::string(t) == "MESSAGE_UPDATE") d["edited_timestamp"] = "2026-12-14T02:00:00Z";
        return feed(t, json({{"t", t}, {"op", 0}, {"d", d}}).dump());
    };
    auto event = [](const char* t, const json& d) { feed(t, json({{"t", t}, {"op", 0}, {"d", d}}).dump()); };
    // 777 is ignored (above). READY: 910 in category 777, 911 in category 778; GUILD_CREATE: 912 in 777
    event("READY", {{"user", {{"id", "1"}}}, {"guilds", {{{"id", "g1"}, {"channels", {{{"id", "910"}, {"parent_id", "777"}}, {{"id", "911"}, {"parent_id", "778"}}}}}}}});
    event("GUILD_CREATE", {{"id", "g2"}, {"channels", {{{"id", "912"}, {"parent_id", "777"}}}}, {"threads", json::array()}});
    event("THREAD_CREATE", {{"id", "913"}, {"parent_id", "777"}});
    for (const char* ch : {"910", "911", "912", "913"}) {
        std::string id = std::string("15") + ch;
        msg_in("MESSAGE_CREATE", ch, id.c_str(), "a");
        msg_in("MESSAGE_UPDATE", ch, id.c_str(), "b");
    }
    check(entry("910", "15910").is_null(), "ignoreChannels: a channel in an ignored category (READY)");
    check(!entry("911", "15911").is_null(), "ignoreChannels: a channel in another category is logged");
    check(entry("912", "15912").is_null(), "ignoreChannels: a channel in an ignored category (GUILD_CREATE)");
    check(entry("913", "15913").is_null(), "ignoreChannels: a thread of an ignored channel (THREAD_CREATE)");
    // moved out of the category: logged again
    event("CHANNEL_UPDATE", {{"id", "910"}, {"parent_id", "778"}});
    msg_in("MESSAGE_CREATE", "910", "15920", "a");
    msg_in("MESSAGE_UPDATE", "910", "15920", "b");
    check(!entry("910", "15920").is_null(), "ignoreChannels: moved out of the category (CHANNEL_UPDATE), logged");

    // ---- An edit or delete waits for the queued frames only if they matter to it ---------------
    {
        settings("");
        create("2001", "44", "cached");
        cinder_defer_drain();
        std::promise<void> gate;
        std::shared_future<void> open = gate.get_future().share();
        cinder_defer([open] { open.wait(); });   // the background thread is busy, as while it reads READY
        event("READY", {{"user", {{"id", "44"}}}, {"guilds", json::array()}});
        create("2002", "45", "queued");
        // Channel history that was just loaded, from the answer to Phoenix's request (core/js.cpp).
        const std::string page = "res:GET /channels/:id/messages";
        check(msglog_wants_http(page) && !msglog_wants_http("res:GET /users/:id/profile"), "it wants channel history");
        auto history = [](const char* id) {
            json m = {{"id", id}, {"channel_id", "900"}, {"content", std::string("history")}, {"author", {{"id", "45"}}}};
            return std::make_shared<const std::string>(json::array({m}).dump());
        };
        msglog_on_http(200, history("2006"));
        msglog_on_http(403, history("2007"));
        auto returns = [](std::future<std::string>& f) { return f.wait_for(std::chrono::milliseconds(300)) == std::future_status::ready; };
        auto unknown_edit = std::async(std::launch::async, [] { return edit("2003", "45", "never seen"); });
        auto unknown_del = std::async(std::launch::async, [] { return del("2004"); });
        bool edit_now = returns(unknown_edit), del_now = returns(unknown_del);
        auto queued_del = std::async(std::launch::async, [] { return del("2002"); });
        auto history_del = std::async(std::launch::async, [] { return del("2006"); });
        auto cached_del = std::async(std::launch::async, [] { return del("2001"); });
        // the same id with a digit written as a JSON escape (seen in no real frame, but valid)
        feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"20\u00305","channel_id":"900","content":"escaped","author":{"id":"45"}}})J");
        auto escaped_del = std::async(std::launch::async, [] { return del("2005"); });
        bool escaped_waits = !returns(escaped_del);
        bool history_waits = !returns(history_del);
        bool queued_waits = !returns(queued_del), cached_waits = !returns(cached_del);
        gate.set_value();
        check(edit_now && unknown_edit.get().empty(), "an edit of an unknown message does not wait for the queue");
        check(del_now && unknown_del.get().empty(), "a delete of an unknown message does not wait for the queue");
        check(history_waits && content_of(history_del.get()).find("history") == 0, "a delete of a message of history just loaded waits for it and keeps it");
        check(!msglog_menu_state("2007").cached, "a refused request brings no messages");
        check(queued_waits && content_of(queued_del.get()).find("queued") == 0, "a delete of a queued message waits for it and keeps it");
        check(escaped_waits && content_of(escaped_del.get()).find("escaped") == 0, "... also when its id has an escaped digit");
        check(cached_waits && content_of(cached_del.get()).find("cached") == 0, "a delete of a cached message waits for READY and keeps it");
    }
    // A busy server: other messages and channel updates are queued nearly all the time.
    for (bool ignoring : {false, true}) {
        settings(ignoring ? R"("ignoreChannels":"777")" : "");
        create("2011", "45", "first");
        create("2012", "45", "second");
        cinder_defer_drain();
        std::promise<void> gate;
        std::shared_future<void> open = gate.get_future().share();
        cinder_defer([open] { open.wait(); });
        create("2013", "45", "someone else's");
        auto returns = [](std::future<std::string>& f) { return f.wait_for(std::chrono::milliseconds(300)) == std::future_status::ready; };
        auto other = std::async(std::launch::async, [] { return del("2011"); });
        bool other_now = returns(other);
        // the cached message's channel moves into the ignored category
        event("CHANNEL_UPDATE", {{"id", "900"}, {"parent_id", "777"}});
        auto moved = std::async(std::launch::async, [] { return del("2012"); });
        bool moved_now = returns(moved);
        gate.set_value();
        check(other_now && content_of(other.get()).find("first") == 0, "a delete of a cached message does not wait for other messages, and keeps it");
        std::string kept = moved.get();
        if (ignoring) check(!moved_now && kept.empty(), "with ignoreChannels it waits for a channel event, and ignores the message");
        else check(moved_now && content_of(kept).find("second") == 0, "without ignoreChannels it does not wait for a channel event");
        event("CHANNEL_UPDATE", {{"id", "900"}, {"parent_id", nullptr}});
        cinder_defer_drain();
    }
    // ---- READY and GUILD_CREATE: only the user's id and the servers' channels are read ---------
    {
        settings(R"("ignoreChannels":"777","ignoreSelf":true)");
        // the same keys elsewhere, and channels without a parent, must not count
        json user = {{"username", "x"}, {"nested", {{"id", "9"}}}, {"id", "51"}};
        json channels = {{{"id", "920"}, {"parent_id", "777"}, {"recipients", {{{"id", "921"}, {"parent_id", "777"}}}}, {"tags", {{"id", "0"}}}},
                         {{"id", "922"}, {"parent_id", nullptr}}, {{"parent_id", "777"}}};
        json guild = {{"id", "g3"}, {"roles", {{{"id", "923"}, {"parent_id", "777"}}}}, {"channels", channels},
                      {"threads", {{{"id", "924"}, {"parent_id", "777"}}}}};
        event("READY", {{"sessions", {{{"id", "8"}}}}, {"user", user}, {"guilds", {guild}},
                        {"private_channels", {{{"id", "925"}, {"parent_id", "777"}}}}, {"users", {{{"id", "52"}}}}});
        int n = 0;
        auto logged = [&](const char* channel, const char* author) {
            std::string id = "30" + std::to_string(n++);
            for (const char* t : {"MESSAGE_CREATE", "MESSAGE_UPDATE"})
                feed(t, json({{"t", t}, {"op", 0}, {"d", {{"id", id}, {"channel_id", channel}, {"content", t}, {"author", {{"id", author}}}}}}).dump());
            return !entry(channel, id.c_str()).is_null();
        };
        check(!logged("920", "45") && !logged("924", "45"), "READY: a server's channels and threads get their parents");
        check(logged("921", "45") && logged("922", "45") && logged("923", "45") && logged("925", "45"), "READY: nothing else does");
        check(!logged("922", "51") && logged("922", "9") && logged("922", "52"), "READY: the user's id is d.user.id");
        size_t errors = msglog_stats().parse_errors;
        feed("READY", R"J({"t":"READY","op":0,"d":{"user":{"id":"60"},"guilds":[)J");
        feed("READY", R"J({"t":"READY","op":0,"d":null})J");
        cinder_defer_drain();
        check(msglog_stats().parse_errors == errors + 2 && !logged("920", "45") && !logged("922", "51"), "READY: a broken frame changes nothing");
        // an id that is no string, and a server moved out of the category by a later GUILD_CREATE
        event("GUILD_CREATE", {{"id", "g3"}, {"channels", {{{"id", "920"}, {"parent_id", nullptr}}, {{"id", 924}, {"parent_id", "777"}}}}});
        check(logged("920", "45") && !logged("924", "45"), "GUILD_CREATE: updates the parents of its own channels");
        // an id that is only the user's
        event("READY", {{"user", {{"id", "61"}}}});
        check(logged("924", "45") && logged("922", "51") && !logged("922", "61"), "READY: replaces what the one before set");

        // ---- Since 2.0.101989 the server that is open at start comes ahead of READY, and READY has it
        // without its channels
        auto server = [](const char* id, const char* channel, const char* thread, const char* parent) {
            return json{{"id", id}, {"channels", {{{"id", channel}, {"parent_id", parent}}}}, {"threads", {{{"id", thread}, {"parent_id", parent}}}}};
        };
        auto ready = [&] { event("READY", {{"user", {{"id", "61"}}}, {"guilds", {{{"id", "g4"}}, server("g5", "932", "933", "777")}}}); };
        event("GUILD_CREATE", server("g6", "934", "935", "777"));
        event("INITIAL_GUILD", server("g4", "930", "931", "777"));
        check(!logged("930", "45"), "INITIAL_GUILD: its channels get their parents before READY");
        ready();
        check(!logged("930", "45") && !logged("931", "45"), "INITIAL_GUILD, then READY: its channels and threads keep their parents");
        check(!logged("932", "45") && !logged("933", "45") && logged("934", "45"), "INITIAL_GUILD, then READY: READY's own servers, and nothing older");
        ready();
        check(logged("930", "45") && !logged("932", "45"), "a second READY without an INITIAL_GUILD forgets it");
        event("INITIAL_GUILD", server("g4", "930", "931", "777"));
        event("CHANNEL_UPDATE", {{"id", "930"}, {"parent_id", nullptr}});
        ready();
        check(logged("930", "45") && !logged("931", "45"), "INITIAL_GUILD: a channel moved before READY stays where it is");
        feed("INITIAL_GUILD", R"J({"t":"INITIAL_GUILD","op":0,"d":{"id":"g4","channels":[{"id":"931")J");
        ready();
        check(logged("931", "45"), "INITIAL_GUILD: a broken frame brings nothing");

        // ---- ignoreChannels set after the servers came
        settings("");
        event("INITIAL_GUILD", server("g4", "940", "941", "777"));
        ready();
        event("GUILD_CREATE", server("g7", "942", "943", "777"));
        check(logged("940", "45") && logged("942", "45"), "ignoreChannels empty: everything is logged");
        settings(R"("ignoreChannels":"777")");
        check(!logged("940", "45") && !logged("941", "45") && !logged("942", "45") && !logged("943", "45"),
              "ignoreChannels set later: the servers that came before count too");
    }

    // ---- The histories are asked for several times a second to be drawn. That must cost what the few
    // messages with one cost, not what all cached messages do.
    {
        settings("");
        create("3000", "45", "old");
        edit("3000", "45", "new");
        auto took = [] {
            const auto t0 = std::chrono::steady_clock::now();
            for (int i = 0; i < 200; i++) msglog_entries_json("900"), msglog_history_ids("900");
            return std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / 200;
        };
        cinder_defer_drain();
        const double few = took();
        for (int i = 0; i < 4800; i++) create(std::to_string(400000 + i).c_str(), "45", "nothing special");
        cinder_defer_drain();
        const double many = took();
        printf("     asked for the histories: %.1f us with %zu cached messages fewer, %.1f us now\n", few, (size_t)4800, many);
        check(!entry("900", "3000").is_null() && many < few * 10, "4,800 more cached messages don't make asking for the histories slower");
        for (int i = 0; i < 300; i++) create(std::to_string(500000 + i).c_str(), "45", "newer");
        cinder_defer_drain();
        check(entry("900", "3000").is_null() && msglog_history_ids("900").empty(), "a message that fell out of the cache has no history any more");
        create("3001", "45", "old");
        edit("3001", "45", "new");
        msglog_clear_history("3001", false);
        check(msglog_history_ids("900").empty(), "nor has one whose history was cleared");
        edit("3001", "45", "newer");
        check(msglog_history_ids("900") == std::vector<std::string>{"3001"}, "until it is edited again");
    }

    // Random messages, edits, deletes, clearings and loaded history: the ids with a history are the ones that asking
    // about every single message gives.
    {
        unsigned seed = 1, wrong = 0;
        auto rnd = [&](unsigned n) { seed = seed * 1103515245 + 12345; return (seed >> 16) % n; };
        for (int i = 0; i < 20000 && wrong < 3; i++) {
            const std::string id = std::to_string(600000 + rnd(60));
            switch (rnd(7)) {
                case 0: case 1: create(id.c_str(), "45", "a"); break;
                case 2: case 3: edit(id.c_str(), "45", rnd(2) ? "b" : "c"); break;
                case 4: del(id.c_str()); break;
                case 5: msglog_clear_history(id, rnd(2)); break;
                case 6: msglog_remember(json::array({{{"id", id}, {"channel_id", "900"}, {"content", "old"}, {"author", {{"id", "45"}}}}})); break;
            }
            if (i % 20) continue;
            cinder_defer_drain();
            auto quick = msglog_history_ids("900");
            std::sort(quick.begin(), quick.end());
            std::vector<std::string> slow;
            for (int k = 0; k < 60; k++) {
                const std::string one = std::to_string(600000 + k);
                const auto st = msglog_menu_state(one);
                if (st.deleted || st.edited) slow.push_back(one);
            }
            quick.erase(std::remove_if(quick.begin(), quick.end(), [](const std::string& q) { return q.size() != 6 || q[0] != '6'; }), quick.end());
            json drawn = parse(msglog_entries_json("900"));
            for (const std::string& s : slow) wrong += !drawn.contains(s);
            wrong += quick != slow;
        }
        check(!wrong, "20,000 random changes: the same histories as from asking about every message");
    }

#if defined(__GLIBC__) && __GLIBC_PREREQ(2, 33) && !defined(__SANITIZE_ADDRESS__)
    // The memory 5000 messages take: about their text, not a tree of it (six times as much).
    {
        settings("");
        json d = {{"channel_id", "901"}, {"content", "of typical length"}, {"author", {{"id", "45"}, {"username", "u"}, {"avatar", nullptr}, {"clan", nullptr}}},
                  {"member", {{"roles", {"1100000000000000001", "1100000000000000002"}}, {"nick", nullptr}, {"mute", false}, {"deaf", false}}},
                  {"attachments", json::array()}, {"embeds", json::array()}, {"mentions", json::array()}, {"components", json::array()},
                  {"timestamp", "2026-01-01T10:00:00.000000+00:00"}, {"edited_timestamp", nullptr}, {"pinned", false}, {"tts", false}, {"flags", 0}};
        auto fill = [&](int from) { for (int i = 0; i < 5000; i++) { d["id"] = std::to_string(from + i); event("MESSAGE_CREATE", d); if (i % 100 == 0) cinder_defer_drain(); } cinder_defer_drain(); };
        fill(1000000);   // (the cache is full from here on)
        const size_t with = mallinfo2().uordblks;
        for (int i = 0; i < 5000; i++) event("MESSAGE_CREATE", {{"id", std::to_string(2000000 + i)}});
        cinder_defer_drain();
        const size_t each = (with - mallinfo2().uordblks) / 5000, text = d.dump().size();
        printf("     a cached message takes %zu bytes more than an empty one, its text has %zu\n", each, text);
        check(each < 2 * text, "a cached message takes about as much memory as its text");
    }
#endif

    settings(R"("logToFile":true)");
    create("995", "44", "before");
    edit("995", "44", "after");
    cinder_defer_drain();
    check(std::filesystem::exists("msglog_test.jsonl") && std::filesystem::file_size("msglog_test.jsonl") > 0,
          "opt-in saves history");
    printf(fails ? "FAIL\n" : "PASS\n");
    return fails ? 1 : 0;
}
