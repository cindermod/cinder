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
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <future>
#include <mutex>
#include <sstream>
#include <string>
#include "core/log.h"
static std::mutex g_said_mu;
static std::vector<std::string> g_said;   // the lines about settings
void vp_log(const char* fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(g_said_mu);
    if (strstr(buf, "can't be read")) g_said.push_back(buf);
}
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
    static std::string last = "none yet";
    if (last == opts) return;   // it counts already, and the same text again is no change to wait for
    last = opts;
    Sleep(50);     // Cinder's own write may be as young as a tick of the file clock: the same time would look like no change
    FILE* f = nullptr;
    for (int i = 0; i < 100 && !(f = _wfopen(L"settings_test.json", L"wb")); i++) Sleep(100);   // a virus scanner can hold it for a moment
    if (!f) { printf("FAIL settings_test.json can't be written: another program holds it\n"); exit(1); }
    fprintf(f, R"({"plugins":{"MessageLogger":{"enabled":true%s%s}}})", *opts ? "," : "", opts);
    fclose(f);
    // Read now what Cinder would see by itself within a second (settings_test.cpp tests that): the same reading, without the wait.
    cinder_settings_init(L"settings_test.json");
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
    setvbuf(stdout, nullptr, _IONBF, 0);   // a crash must not lose the lines before it
    DeleteFileW(L"msglog_test.jsonl");
    DeleteFileW(L"settings_test.json");
    cinder_settings_init(L"settings_test.json");
    cinder_settings_flush();   // the first file is there, before settings() writes its own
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
    check([] {
        std::ifstream in("..\\index.tsx");
        std::stringstream ss;
        ss << in.rdbuf();
        return tsx_default(ss.str(), "logDeletedAttachments") == "true";
    }(), "index.tsx: Vencord's logDeletedAttachments, on by default");
    for (const char* h : {"entries", "clearHistory", "toggleHighlight", "historyIds", "guardOutgoing", "remember", "ownDelete", "ownDeleted", "entriesVersion"}) {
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
    {   // Bulk deletes: kept like single ones. No injector here: the label marks what gets no frame.
        json b = parse(feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","s":8,"op":0,"d":{"ids":["112"],"channel_id":"901"}})J"));
        check(b["t"] == "MESSAGE_UPDATE" && b["s"] == 8 && b["d"]["id"] == "112" && entry("901", "112")["label"] == true,
              "bulk delete of one kept message: an update in its place");
        check(parse(feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["112"],"channel_id":"901"}})J"))["t"] == "MESSAGE_UPDATE",
              "the same bulk delete again: still kept");
        check(feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["9991","9992"],"channel_id":"901"}})J").empty(),
              "bulk delete of unknown messages passes through");
    }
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
    json again = parse(msglog_own_answered("114"));
    check(again["t"] == "MESSAGE_CREATE" && again["d"] == od["d"], "the answer came after the gateway: added back once more, the same");
    check(msglog_own_answered("114").empty(), "but only once");
    create("176", "41", "first"); cinder_defer_drain();
    msglog_mark_own_delete("176");
    check(msglog_own_answered("176").empty() && parse(del("176"))["t"] == "MESSAGE_CREATE", "the answer first: the gateway's frame adds it back");
    msglog_clear_history("176");
    check(msglog_own_answered("176").empty(), "a cleared one doesn't come back");
    // Where Phoenix can be kept from dropping its copy (native.cpp), the message is marked in its place
    msglog_set_keeps_own(true);
    create("170", "41", "old"); create("171", "41", "older"); create("172", "41", "bot", true); create("173", "42", "other's");
    cinder_defer_drain();   // new messages are cached on Cinder's own thread; one it doesn't have yet is added back instead ("174")
    msglog_mark_own_delete("170");
    check(msglog_keep_own("170") && parse(del("170"))["t"] == "MESSAGE_UPDATE", "own delete, the answer first: kept, marked in place");
    msglog_mark_own_delete("171");
    check(parse(del("171"))["t"] == "MESSAGE_UPDATE" && msglog_keep_own("171"), "own delete, the gateway first: the same");
    msglog_mark_own_delete("172");
    check(!msglog_keep_own("172") && del("172").empty(), "own delete of an ignored message: it goes");
    msglog_mark_own_delete("174");
    check(!msglog_keep_own("174"), "own delete of a message not seen yet: it goes");
    create("174", "41", "late");
    check(parse(del("174"))["t"] == "MESSAGE_CREATE", "and is added back once it is known");
    check(!msglog_keep_own("173"), "a message nobody deleted is not held");
    settings(R"("logDeletes":false)");
    create("175", "41", "x");
    cinder_defer_drain();
    msglog_mark_own_delete("175");
    check(!msglog_keep_own("175") && del("175").empty(), "logDeletes=false: it goes");
    settings("");
    for (const char* id : {"170", "171", "174"}) msglog_clear_history(id);
    check(!msglog_keep_own("170"), "a cleared one is not held any more");
    msglog_set_keeps_own(false);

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
    create("127", "45", "alpha beta gamma");
    del("127");
    check(guard("POST", "/channels/900/messages", {{"content", "beta" + D}}) == "beta", "guard: one copied word loses its mark");
    check(guard("POST", "/channels/900/messages", {{"content", "he said beta" + D + " gamma" + D + ", lol"}}) == "he said beta gamma, lol", "guard: marks inside a longer text");
    check(guard("PATCH", "/channels/900/messages/1", {{"content", "two" + M + " (edited)" + M}}) == "two (edited)", "guard: marks of old versions too");
    std::string forum = msglog_guard_outgoing("POST", "/channels/900/threads", json({{"name", "t"}, {"message", {{"content", "beta" + D}}}}).dump());
    check(!forum.empty() && parse(forum)["message"]["content"] == "beta" && parse(forum)["name"] == "t", "guard: a forum post as well");
    std::string other;   // neither of the two marks of this run: they are picked at random
    for (const char* c : {"\xf3\xa0\x84\x80", "\xf3\xa0\x84\x81", "\xf3\xa0\x84\x82"})
        if (c != word_mark::mark(word_mark::Deleted) && c != word_mark::mark(word_mark::Edited)) other = c;
    check(!other.empty() && guard("POST", "/channels/900/messages", {{"content", "a\xe2\x80\x8c" + other + " b"}}) == "<unchanged>", "guard: other invisible characters stay");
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
        msglog_clear_history(b.id);
    }
    create("155", "45", "see https://x.y/z");
    check(content_of(del("155")) == "see" + D + " https://x.y/z" && entry("900", "155")["label"] == false, "styled delete, a word and a link: no label");
    msglog_clear_history("155");
    {   // deleteStyle "overlay": the message's row is red, its text keeps its colours and needs no label.
        static bool can = true;
        create("152", "45", "red row");
        create("153", "45", "https://x.y/cat.gif");
        msglog_set_can_overlay([] { return can; });
        settings(R"("deleteStyle":"overlay")");
        cinder_defer_drain();
        check(msglog_overlay() && msglog_row_tint(152) == 0, "overlay: no colour behind a message that is there");
        del("152"); del("153");
        check(msglog_row_tint(152) == 0xF0474726 && msglog_row_tint(153) == 0xF0474726 && msglog_row_tint(999999) == 0, "overlay: a deleted message's row is red");
        check(entry("900", "153")["label"] == false, "overlay: no label where there is no text");
        msglog_toggle_highlight("152");
        check(msglog_row_tint(152) == 0, "overlay: toggle highlight takes it away");
        msglog_toggle_highlight("152");
        check(msglog_row_tint(152) != 0, "... and puts it back");
        can = false;   // no message row hook (macOS, or a build where a check failed)
        check(!msglog_overlay() && msglog_row_tint(152) == 0 && entry("900", "153")["label"] == true, "overlay where rows can't be tinted: red text and label");
        can = true;
        settings(R"("deleteStyle":"text")");
        check(!msglog_overlay() && msglog_row_tint(152) == 0 && entry("900", "153")["label"] == true, "back to red text: at once, for messages deleted before too");
        settings(R"("deleteStyle":"overlay")");
        msglog_clear_history("152");
        check(msglog_row_tint(152) == 0, "clear history: forgotten");
        create("153", "45", "back");
        cinder_defer_drain();   // new messages are cached on Cinder's own thread
        check(msglog_row_tint(153) == 0, "a message Discord sends again is not red");
        settings("");
        check(!msglog_overlay(), "the default is the red text");
        msglog_set_can_overlay(nullptr);
    }
    {   // A bot's answer only the user sees: dismissed, it goes.
        json d = {{"id", "151"}, {"channel_id", "900"}, {"content", "only you"}, {"flags", 64}, {"author", {{"id", "45"}, {"username", "u"}}}};
        feed("MESSAGE_CREATE", json({{"t", "MESSAGE_CREATE"}, {"op", 0}, {"d", d}}).dump());
        check(del("151").empty(), "an ephemeral message is not kept");
    }

    // ---- Bulk deletes -----------------------------------------------------------------------------
    {
        static std::vector<std::string> sent;
        static bool can = true;
        msglog_set_injector([](const std::string& f) { sent.push_back(f); return true; }, [] { return can; });
        auto bulk = [](const json& ids) {
            return parse(feed("MESSAGE_DELETE_BULK", json({{"t", "MESSAGE_DELETE_BULK"}, {"s", 9}, {"op", 0}, {"d", {{"ids", ids}, {"channel_id", "900"}}}}).dump()));
        };
        create("160", "45", "one"); create("161", "45", "two"); create("162", "45", "three", true);   // 162: a bot's, ignored
        json b = bulk({"160", "9990", "161", "162"});
        check(b["t"] == "MESSAGE_DELETE_BULK" && b["s"] == 9 && b["d"]["ids"] == json({"9990", "162"}) && b["d"]["channel_id"] == "900",
              "bulk delete: the kept messages are taken out of it");
        check(sent.size() == 2 && parse(sent[0])["t"] == "MESSAGE_UPDATE" && content_of(sent[0]) == "one" + D && content_of(sent[1]) == "two" + D &&
              parse(sent[1])["d"]["id"] == "161" && !parse(sent[1]).contains("s"), "bulk delete: each kept message turns red");
        check(entry("900", "160")["deleted"] == true && entry("900", "160")["label"] == false, "bulk delete: recorded as deleted");
        sent.clear();
        check(bulk({"160", "9990"})["d"]["ids"] == json({"9990"}) && sent.empty(), "bulk delete of one already deleted: stays, no second frame");
        create("163", "45", "a"); create("164", "45", "b");
        b = bulk({"163", "164"});
        check(b["t"] == "MESSAGE_UPDATE" && b["s"] == 9 && b["d"]["content"] == "a" + D && sent.size() == 1 && content_of(sent[0]) == "b" + D,
              "bulk delete of kept messages only: the first update takes its place");
        sent.clear();
        can = false;   // this build can't inject: the text stays plain, the label marks it
        create("165", "45", "c");
        b = bulk({"9990", "165"});
        check(b["d"]["ids"] == json({"9990"}) && sent.empty() && entry("900", "165")["label"] == true, "bulk delete without injection: kept with the label");
        msglog_set_injector(nullptr, nullptr);
        for (const char* id : {"160", "161", "163", "164", "165"}) msglog_clear_history(id);
        settings(R"("logDeletes":false)");
        create("166", "45", "d");
        check(feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["166"],"channel_id":"900"}})J").empty(), "bulk delete with logDeletes off passes through");
    }

    // ---- Attachments an edit takes out --------------------------------------------------------------
    settings("");
    {
        auto file = [](const char* id) { return json{{"id", id}, {"filename", std::string(id) + ".png"}, {"url", std::string("https://cdn/") + id}}; };
        auto message = [&](const char* t, const char* id, const char* author, const char* content, const json& files) {
            json d = {{"id", id}, {"channel_id", "900"}, {"attachments", files}, {"author", {{"id", author}, {"username", "u"}}}};
            if (content) d["content"] = content;
            return parse(feed(t, json({{"t", t}, {"s", 3}, {"op", 0}, {"d", d}}).dump()));
        };
        auto ids = [](const json& frame) { std::string s; for (const json& a : frame["d"]["attachments"]) s += a["id"].get<std::string>() + " "; return s; };
        message("MESSAGE_CREATE", "170", "45", "pics", json::array({file("1"), file("2"), file("3")}));
        json u = message("MESSAGE_UPDATE", "170", "45", "pics", json::array({file("1"), file("3")}));
        check(u["t"] == "MESSAGE_UPDATE" && u["s"] == 3 && ids(u) == "1 2 3 " && u.dump().find("_cinder") == std::string::npos,
              "a picture taken out by an edit stays, in its place");
        check(entry("900", "170")["deletedAttachments"] == 1 && entry("900", "170")["deleted"] == false && entry("900", "170")["edits"].empty(),
              "... and is counted for the line under the message");
        u = message("MESSAGE_UPDATE", "170", "45", "pics, edited", json::array({file("1"), file("3")}));
        check(ids(u) == "1 2 3 " && u["d"]["content"] == "pics, edited" && entry("900", "170")["edits"].size() == 1, "the next edit keeps it too");
        u = message("MESSAGE_UPDATE", "170", "45", nullptr, json::array({file("1")}));
        check(ids(u) == "1 2 3 " && entry("900", "170")["deletedAttachments"] == 2, "an update with no text as well");
        check(msglog_menu_state("170").edited && msglog_history_ids("900").size() > 0, "it counts as history");
        json c = parse(msglog_clear_history("170"));
        check(c["t"] == "MESSAGE_UPDATE" && ids(c) == "1 " && entry("900", "170").is_null(), "clear history takes the deleted ones away");
        message("MESSAGE_CREATE", "171", "41", "mine", json::array({file("1")}));
        check(message("MESSAGE_UPDATE", "171", "41", "mine", json::array()).is_discarded(), "the user's own message: as Discord sends it");
        {   // Where pictures can be drawn grey (Linux), they are, and nothing says "deleted".
            static bool can = true;
            msglog_set_can_grey([] { return can; });
            msglog_set_can_red_row([] { return can; });
            auto picture = [&](const char* id, int w) { json a = file(id); a["width"] = w; a["height"] = 30; return a; };
            // "" where the message keeps its colours, "all", or its pictures' widths with a - on those an edit took out.
            auto images = [](uint64_t id) {
                std::vector<GreyAttachment> files;
                const GreyImages which = msglog_row_images(id, &files);
                if (which != GreyImages::removed) return std::string(which == GreyImages::all && files.empty() ? "all" : "");
                std::string s;
                for (const GreyAttachment& f : files) s += (s.empty() ? "" : " ") + std::string(f.removed ? "-" : "") + std::to_string((int)f.w);
                return s;
            };
            message("MESSAGE_CREATE", "173", "45", "pics", json::array({picture("11", 40), picture("12", 50), file("13")}));
            check(images(173).empty(), "grey: a message that is there keeps its colours");
            message("MESSAGE_UPDATE", "173", "45", "pics", json::array({picture("11", 40), file("13")}));
            check(images(173) == "40 -50", "grey: only the picture an edit took out");
            check(entry("900", "173")["deletedAttachments"] == 0, "... with no line under the message");
            message("MESSAGE_UPDATE", "173", "45", nullptr, json::array({picture("11", 40)}));
            check(entry("900", "173")["deletedAttachments"] == 1 && images(173) == "40 -50", "a file that is no picture still gets the line");
            msglog_clear_history("173");
            check(images(173).empty(), "grey: clear history forgets them");
            message("MESSAGE_CREATE", "174", "45", "", json::array({picture("14", 40)}));
            check(content_of(del("174")).empty() && images(174) == "all" && entry("900", "174")["label"] == false,
                  "grey: a deleted picture has no label");
            can = false;
            check(entry("900", "174")["label"] == true, "... but one where the row can't turn red");
            can = true;
            msglog_toggle_highlight("174");
            check(images(174).empty(), "grey: toggle highlight gives the colours back");
            msglog_toggle_highlight("174");
            settings(R"("deleteStyle":"overlay")");
            check(images(174) == "all", "grey: with the red overlay too");
            msglog_set_styled(false);
            settings("");
            check(entry("900", "174")["label"] == true, "without red text the label stays: words would have no sign");
            msglog_set_styled(true);
            msglog_clear_history("174");
            check(images(174).empty(), "grey: cleared");
            msglog_set_can_red_row(nullptr);
            msglog_set_can_grey(nullptr);
        }
        settings(R"("logDeletedAttachments":false)");
        message("MESSAGE_CREATE", "172", "45", "x", json::array({file("1")}));
        check(message("MESSAGE_UPDATE", "172", "45", "x", json::array()).is_discarded(), "logDeletedAttachments off: as Discord sends it");
    }

    // ---- Vencord's ignore lists -------------------------------------------------------------------
    settings(R"("ignoreUsers":"99, 46","ignoreChannels":"777")");
    create("140", "46", "x");
    edit("140", "46", "y");
    check(entry("900", "140").is_null(), "ignoreUsers");
    create("141", "46", "x");
    check(feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["141"],"channel_id":"900"}})J").empty() && entry("900", "141").is_null(),
          "ignoreUsers: a bulk delete takes the message away");
    auto pic = [](const char* t, const json& files) {
        return feed(t, json({{"t", t}, {"op", 0}, {"d", {{"id", "142"}, {"channel_id", "900"}, {"content", "x"}, {"attachments", files}, {"author", {{"id", "46"}, {"username", "u"}}}}}}).dump());
    };
    pic("MESSAGE_CREATE", json::array({{{"id", "1"}, {"filename", "a.png"}}}));
    check(pic("MESSAGE_UPDATE", json::array()).empty() && entry("900", "142").is_null(), "ignoreUsers: a removed attachment goes");

    cinder_defer_drain();
    check(!std::filesystem::exists("msglog_test.jsonl"), "no disk history by default");
    MsgLogStats s = msglog_stats();
    printf("cached=%zu deletes=%zu uncached=%zu edits=%zu parse_errors=%zu rewritten=%zu stripped=%zu\n",
           s.cached, s.deletes_logged, s.deletes_uncached, s.edits_logged, s.parse_errors, s.frames_rewritten, s.outgoing_stripped);
    check(s.cached == 50 && s.deletes_logged == 32 && s.deletes_uncached == 6 && s.edits_logged == 12 && s.parse_errors == 1 &&
          s.frames_rewritten == 36 && s.outgoing_stripped == 5, "stats");
    // One id per line, as the settings' boxes take them, with any line ending; only whole ids count.
    for (const char* ids : {R"("99\n46")", R"("46\n99")", R"("99\r\n46\r\n")", R"("99\r46")", R"("99,\n 46 ,\n7")"}) {
        settings((std::string(R"("ignoreUsers":)") + ids).c_str());
        create("143", "46", "x");
        edit("143", "46", "y");
        check(entry("900", "143").is_null(), ids);
    }
    settings(R"("ignoreUsers":"99\n460")");
    create("144", "46", "x");
    edit("144", "46", "y");
    check(!entry("900", "144").is_null(), "ignoreUsers: part of an id is not that id");
    settings(R"("ignoreUsers":"99, 46","ignoreChannels":"777")");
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
    for (const char* ch : {"777", "910", "911", "912", "913"}) {
        std::string id = std::string("15") + ch;
        msg_in("MESSAGE_CREATE", ch, id.c_str(), "a");
        msg_in("MESSAGE_UPDATE", ch, id.c_str(), "b");
    }
    check(entry("777", "15777").is_null(), "ignoreChannels: the channel itself");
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
        auto returns = [](std::future<std::string>& f) { return f.wait_for(std::chrono::milliseconds(300)) == std::future_status::ready; };
        auto unknown_edit = std::async(std::launch::async, [] { return edit("2003", "45", "never seen"); });
        auto unknown_del = std::async(std::launch::async, [] { return del("2004"); });
        bool edit_now = returns(unknown_edit), del_now = returns(unknown_del);
        auto queued_del = std::async(std::launch::async, [] { return del("2002"); });
        auto cached_del = std::async(std::launch::async, [] { return del("2001"); });
        // the same id with a digit written as a JSON escape (seen in no real frame, but valid)
        feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"20\u00305","channel_id":"900","content":"escaped","author":{"id":"45"}}})J");
        auto escaped_del = std::async(std::launch::async, [] { return del("2005"); });
        bool escaped_waits = !returns(escaped_del);
        bool queued_waits = !returns(queued_del), cached_waits = !returns(cached_del);
        gate.set_value();
        check(edit_now && unknown_edit.get().empty(), "an edit of an unknown message does not wait for the queue");
        check(del_now && unknown_del.get().empty(), "a delete of an unknown message does not wait for the queue");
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

    // More newer messages with a history than are kept, in another channel.
    auto edited_or_deleted = [](int n) {
        static int next = 800000;
        for (int i = 0; i < n; i++) {
            const std::string id = std::to_string(++next);
            feed("MESSAGE_CREATE", json({{"t", "MESSAGE_CREATE"}, {"op", 0}, {"d", {{"id", id}, {"channel_id", "901"}, {"guild_id", "7"}, {"content", "gone"}, {"author", {{"id", "45"}, {"username", "u"}}}}}}).dump());
            feed("MESSAGE_DELETE", json({{"t", "MESSAGE_DELETE"}, {"op", 0}, {"d", {{"id", id}, {"channel_id", "901"}, {"guild_id", "7"}}}}).dump());
        }
        cinder_defer_drain();
    };
    // ---- The histories are asked for several times a second to be drawn. That must cost what the few
    // messages with one cost, not what all cached messages do.
    {
        settings("");
        create("3000", "45", "old");
        edit("3000", "45", "new");
        auto took = [] {
            // for a while, not a number of times: a virtual machine's clock may move in steps of 20 ms
            const auto t0 = std::chrono::steady_clock::now();
            double us = 0;
            int calls = 0;
            for (; us < 400000; us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count())
                for (int i = 0; i < 50; i++, calls++) msglog_entries_json("900"), msglog_history_ids("900");
            return us / calls;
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
        check(!entry("900", "3000").is_null(), "nor do more of them than are kept take a history away");
        edited_or_deleted(2000);
        check(entry("900", "3000").is_null() && msglog_history_ids("900").empty(), "2,000 newer deleted ones do");
        create("510001", "45", "old");
        edit("510001", "45", "new");
        msglog_clear_history("510001", false);
        check(msglog_history_ids("900").empty(), "nor has one whose history was cleared");
        edit("510001", "45", "newer");
        check(msglog_history_ids("900") == std::vector<std::string>{"510001"}, "until it is edited again");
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

    // They are read again only when their version changed (index.tsx). One change at a time: whenever they are others, so is
    // the version.
    {
        settings("");
        static bool can = false;
        msglog_set_can_overlay([] { return can; });
        msglog_set_can_grey([] { return can; });
        msglog_set_can_red_row([] { return can; });
        unsigned seed = 7, wrong = 0, changed = 0;
        auto rnd = [&](unsigned n) { seed = seed * 1103515245 + 12345; return (seed >> 16) % n; };
        std::string version = msglog_entries_version(), was = msglog_entries_json("900");
        for (int i = 0; i < 6000 && wrong < 3; i++) {
            const std::string id = std::to_string(700000 + rnd(12));
            auto files = [&](const char* t, const char* author) {
                json at = json::array();
                if (rnd(2)) at.push_back({{"id", "0"}, {"filename", "a.txt"}, {"url", "https://cdn/a.txt"}, {"size", 1}});
                if (rnd(2)) at.push_back({{"id", "1"}, {"filename", "a.png"}, {"url", "https://cdn/a.png"}, {"size", 1}, {"width", 10}, {"height", 10}});
                feed(t, json({{"t", t}, {"op", 0}, {"d", {{"id", id}, {"channel_id", "900"}, {"content", "x"}, {"attachments", at}, {"author", {{"id", author}, {"username", "u"}}}}}}).dump());
            };
            switch (rnd(12)) {
                case 0: create(id.c_str(), "45", "a"); break;
                case 1: case 2: edit(id.c_str(), "45", rnd(2) ? "b" : "c"); break;
                case 3: del(id.c_str()); break;
                case 4: msglog_clear_history(id, rnd(2)); break;
                case 5: msglog_toggle_highlight(id); break;
                case 6: files("MESSAGE_CREATE", "45"); break;
                case 7: files("MESSAGE_UPDATE", "45"); break;
                case 8: feed("MESSAGE_UPDATE", json({{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", {{"id", id}, {"channel_id", "900"}, {"timestamp", "2026-12-14T0" + std::to_string(rnd(9)) + ":00:00Z"}}}}).dump()); break;
                case 9: feed("MESSAGE_DELETE_BULK", json({{"t", "MESSAGE_DELETE_BULK"}, {"op", 0}, {"d", {{"ids", {id, std::to_string(700000 + rnd(12))}}, {"channel_id", "900"}}}}).dump()); break;
                case 10: can = !can; break;
                case 11: msglog_set_styled(rnd(2)); break;
            }
            cinder_defer_drain();
            const std::string v = msglog_entries_version(), now = msglog_entries_json("900");
            if (now != was) changed++;
            if (now != was && v == version) { wrong++; printf("     change %d: the same version for\n     %s\n     %s\n", i, was.c_str(), now.c_str()); }
            version = v, was = now;
        }
        check(!wrong && changed > 1000, "6,000 random changes: the version of the histories changes with them");
        msglog_set_styled(true);
        msglog_set_can_overlay(nullptr);
        msglog_set_can_grey(nullptr);
        msglog_set_can_red_row(nullptr);
        create("710000", "45", "old");
        edit("710000", "45", "new");
        cinder_defer_drain();
        version = msglog_entries_version();
        for (int i = 1; i <= 200; i++) create(std::to_string(710000 + i).c_str(), "45", "nothing special");
        edit("999999", "45", "a message Cinder never saw");
        cinder_defer_drain();
        check(msglog_entries_version() == version, "messages without a history don't change it");
        edit("710000", "45", "newer");
        cinder_defer_drain();
        check(msglog_entries_version() != version, "an edit does");
        version = msglog_entries_version(), was = msglog_entries_json("900");
        edited_or_deleted(2000);
        check(was.find("710000") != std::string::npos && msglog_entries_json("900").find("710000") == std::string::npos && msglog_entries_version() != version,
              "and so does a message with a history that goes for newer ones");

        // A page may arrive long after its messages were sent. Include a digit boundary
        // and a repeated ID so lexical and arrival order would both get this wrong.
        auto row = [](const char* id) { return json{{"id", id}, {"channel_id", "900"}, {"content", "earlier"}, {"author", {{"id", "45"}}}}; };
        for (int i = 1; i <= 5000; i++) create(std::to_string(1000000 + i).c_str(), "45", "newer");
        cinder_defer_drain();
        msglog_remember(json::array({row("999998"), row("999997"), row("999996"), row("999998")}));
        check(msglog_stats().in_cache == 7000 && !msglog_menu_state("999998").cached && !msglog_menu_state("999996").cached,
              "an older history page cannot displace newer messages");
        edit("1000001", "45", "after scrolling");
        cinder_defer_drain();
        const json first = entry("900", "1000001");
        check(first.is_object() && first["edits"][0]["content"] == "newer", "an edit still has its original text after scrolling");
        msglog_remember(json::array({row("1005001"), row("999997"), row("1005002")}));
        check(msglog_menu_state("1000001").cached && !msglog_menu_state("1000002").cached && msglog_menu_state("1000003").cached &&
              msglog_menu_state("1005001").cached && msglog_menu_state("1005002").cached,
              "a mixed page replaces only the oldest message, and not the edited one");
        // The oldest of all loses its history: it is an ordinary one again, and still there for whoever cleared it.
        create("1005003", "45", "newest");
        cinder_defer_drain();
        msglog_clear_history("1000001", false);
        check(msglog_menu_state("1000001").cached && !msglog_menu_state("1000001").edited && !msglog_menu_state("1000003").cached,
              "one whose history is cleared doesn't go at once, however old it is");
    }

    // ---- An edit nobody told of (the plugin was off, or the computer asleep): the channel's messages are loaded again with it
    {
        settings("");
        const auto& D = word_mark::mark(word_mark::Deleted);   // (the paint hook is on here)
        const char* const first = "2026-12-14T02:00:00+00:00", * const second = "2026-12-14T02:00:00.500000+00:00";
        auto loaded = [](const char* id, const char* content, const json& edited, json more = json::object()) {
            json m = {{"id", id}, {"channel_id", "900"}, {"content", content}, {"timestamp", "2026-12-14T01:00:00+00:00"}, {"edited_timestamp", edited},
                      {"author", {{"id", "45"}, {"username", "u"}}}};
            m.update(more);
            return m;
        };
        auto load = [&](const json& m) { msglog_remember(json::array({m})); };
        auto texts = [](const char* id) {
            std::string all;
            const json now = entry("900", id);   // (null: nothing is kept about it)
            if (now.is_object()) for (const json& e : now.value("edits", json::array())) all += e.value("content", "?") + "|";
            return all;
        };
        load(loaded("1210001", "old", nullptr));
        load(loaded("1210001", "new", first));
        const json e = entry("900", "1210001");
        check(texts("1210001") == "old|" && e["content"] == "new" && e["edits"][0]["timestamp"] == first && e["firstEditTimestamp"] == "2026-12-14T01:00:00+00:00",
              "an edit that was missed: the text before it is in the history");
        load(loaded("1210001", "newer", second));
        check(texts("1210001") == "old|new|", "... and another one half a second later");
        load(loaded("1210001", "newer", second));
        load(loaded("1210001", "old", nullptr));
        load(loaded("1210001", "new", first));
        load(loaded("1210001", "who knows", "soon"));
        load(loaded("1210001", "who knows", "2026-12-14T09:00:00+05:00"));
        check(texts("1210001") == "old|new|" && entry("900", "1210001")["content"] == "newer", "messages that aren't newer, or don't say so, change nothing");
        check(content_of(del("1210001")) == "newer" + D, "deleted: it keeps the text it had last");
        load(loaded("1210001", "after it was deleted", "2026-12-14T03:00:00+00:00"));
        check(entry("900", "1210001")["content"] == "newer" && msglog_menu_state("1210001").deleted, "one that is marked deleted is left as it is");

        load(loaded("1210003", "old", nullptr));
        load(loaded("1210003", "new", first, {{"_cinder_deleted", true}}));
        check(!msglog_menu_state("1210003").deleted, "and Discord's messages can't say that one is");

        settings(R"("editsInContent":true)");
        load(loaded("1210004", "old", nullptr));
        load(loaded("1210004", "new", first));
        check(texts("1210004") == "old|", "editsInContent: Phoenix has Discord's text from the load, so the history is drawn");
        settings(R"("logEdits":false)");
        load(loaded("1210005", "old", nullptr));
        load(loaded("1210005", "new", first));
        check(texts("1210005").empty() && content_of(del("1210005")) == "new" + D, "edits aren't logged: no history, but the right text once it is deleted");
    }

    // ---- What goes when there is too much: a server's message that is neither deleted nor edited nor on screen goes first
    {
        settings("");
        int next = 0;
        auto id = [](int n) { return std::to_string(9000000 + n); };
        auto frame = [&](const char* t, const std::string& id, const char* channel, const char* guild, json more = json::object()) {
            json d = {{"id", id}, {"channel_id", channel}};
            if (*guild) d["guild_id"] = guild;
            d.update(more);
            feed(t, json({{"t", t}, {"op", 0}, {"d", d}}).dump());
        };
        auto say = [&](const char* channel, const char* guild) {
            frame("MESSAGE_CREATE", id(++next), channel, guild, {{"content", "hello"}, {"author", {{"id", "45"}, {"username", "u"}}}});
            return id(next);
        };
        auto change = [&](const std::string& id, const char* channel, const char* text) {
            frame("MESSAGE_UPDATE", id, channel, "7", {{"content", text}, {"edited_timestamp", "2026-12-14T02:00:00Z"}, {"author", {{"id", "45"}, {"username", "u"}}}});
        };
        auto there = [](const std::string& id) { cinder_defer_drain(); return msglog_menu_state(id).cached; };
        auto many = [&](int n, const char* channel = "920", const char* guild = "7") { for (int i = 0; i < n; i++) say(channel, guild); cinder_defer_drain(); };
        auto size = [] { return msglog_stats().in_cache; };

        const std::string quiet = say("921", "7"), gone = say("921", "7"), changed = say("921", "7"), dm = say("922", ""), open = say("923", "7"), beside = say("924", "7");
        frame("MESSAGE_DELETE", gone, "921", "7");
        change(changed, "921", "new");
        msglog_remember(json::array({{{"id", "8999999"}, {"channel_id", "922"}, {"content", "from the history"}, {"author", {{"id", "45"}}}}}), true);
        msglog_entries_version("925"), msglog_entries_version("923"), msglog_entries_version("924"), msglog_entries_version("923");
        many(5100);
        check(!there(quiet), "a busy server pushes an ordinary message out");
        check(there(gone) && msglog_menu_state(gone).deleted && there(changed) && !entry("921", changed.c_str()).is_null(), "not one that was deleted or edited");
        check(there(dm) && there("8999999"), "nor a DM's, also one from its history");
        check(there(open) && there(beside), "nor those of the channels on screen");
        msglog_entries_version("925"), msglog_entries_version("926");
        many(5100);
        check(!there(open) && !there(beside), "once other channels are open, theirs go too");
        check(there(gone) && there(changed) && there(dm), "the others stay, however long it goes on");

        // A quiet channel is opened: its last messages are older than all the others there are.
        json page = json::array();
        for (int i = 1; i <= 50; i++) page.push_back({{"id", std::to_string(5000 + i)}, {"channel_id", "927"}, {"content", "long ago"}, {"author", {{"id", "45"}}}});
        msglog_remember(page);
        many(5100);
        check(there("5001") && there("5050"), "an opened channel's messages stay, however old they are");
        msglog_entries_version("925"), msglog_entries_version("926");
        many(50);
        check(!there("5001") && !there("5050"), "... until others are open");
        // The same after a look at the busy one: it counts as on screen still, and what goes on there doesn't push the quiet one's out.
        msglog_entries_version("920");
        msglog_remember(page);
        many(5100);
        check(there("5001") && there("5050"), "... also when the channel before it was the busy one");
        const std::string busy_has = id(next - 949), busy_not = id(next - 950);
        many(5100, "928");
        check(there("5001") && there("5050") && there(busy_has) && !there(busy_not), "... and when others are busy too, that one has the rest of the 1,000");
        msglog_entries_version("925"), msglog_entries_version("926");
        many(50);

        // Everything has an end.
        many(1100, "923", "7");
        msglog_entries_version("923");
        const std::string newest = id(next), last = id(next - 999), too_old = id(next - 1000);
        many(5100);
        check(there(newest) && there(last) && !there(too_old), "a channel on screen keeps its newest 1,000, not all it has");
        check(there(say("923", "7")) && !there(last), "... also one that came since, in place of its oldest");
        many(1500, "922", "");
        check(!there(dm) && !there("8999999") && there(id(next - 1499)), "DMs keep their newest 1,500");
        for (int i = 0; i < 2000; i++) { const std::string m = say("921", "7"); frame("MESSAGE_DELETE", m, "921", "7"); }
        const std::string last_gone = id(next);
        many(2600);
        check(!there(gone) && !there(changed) && there(last_gone), "2,000 deleted ones, then the oldest of those go");
        check(size() == 7000, "7,000 messages at most");
        // Bots that edit a message every few seconds (ignoreBots is off)
        std::vector<std::string> bots;
        for (int i = 0; i < 5; i++) bots.push_back(say("921", "7"));
        for (int i = 0; i < 700; i++) for (const std::string& bot : bots) change(bot, "921", i % 2 ? "one" : "two");
        check(msglog_history_ids("921").size() == 2000 - 5 * 20 && there(last_gone), "they don't push out what else was deleted");
        check(entry("921", bots[0].c_str())["edits"].size() == 20, "but keep only their last 20 versions while every place is taken");
        for (const std::string& kept : msglog_history_ids("921")) msglog_clear_history(kept, true);
        many(5100);
        const std::string often = say("921", "7");
        for (int i = 0; i < 700; i++) change(often, "921", i % 2 ? "one" : "two");
        const json versions = entry("921", often.c_str());
        check(versions["edits"].size() == 500 && versions["firstEditTimestamp"] == "2026-12-14T02:00:00Z", "a message edited all day keeps its last 500 versions");
        cinder_defer_drain();
        check(size() < 6505, "... which count as well");
        change(often, "921", "again");
        msglog_clear_history(often, false);
        many(2600);
        check(!there(often), "cleared, it is an ordinary one again");
        // Many at once: those deleted long before are the first to go for the new ones, also when they are in the same frame.
        json ids = json::array();
        std::string old_one = say("921", "7");
        frame("MESSAGE_DELETE", old_one, "921", "7");
        for (int i = 0; i < 2100; i++) ids.push_back(say("921", "7"));
        ids.push_back(old_one);
        frame("MESSAGE_DELETE_BULK", ids[0], "921", "7", {{"ids", ids}});
        check(!there(old_one) && msglog_menu_state(id(next)).deleted, "2,100 at once: the last 2,000 are kept");
    }

    // ---- A saved ignore setting of the wrong type: nobody knows who should be ignored, so everyone is
    // (before the plugin is known to the settings, and after, when they would give the option's default)
    feed("READY", R"J({"t":"READY","op":0,"d":{"user":{"id":"41"}}})J");
    for (bool known : {false, true}) {
        if (known) {
            PluginDef p{};
            p.name = "MessageLogger";
            for (const char* key : {"ignoreUsers", "ignoreChannels", "ignoreGuilds"}) p.options.push_back({key, OptionType::String, "", ""});
            p.options.push_back({"ignoreSelf", OptionType::Boolean, "", false});
            p.options.push_back({"ignoreBots", OptionType::Boolean, "", true});
            cinder_settings_know(p);
        }
        int id = known ? 1100100 : 1100000;
        auto logged = [&](const char* opts, const char* author, bool bot = false) {
            settings(opts);
            const std::string m = std::to_string(++id);
            create(m.c_str(), author, "one", bot);
            edit(m.c_str(), author, "two", bot);
            cinder_defer_drain();
            return !entry("900", m.c_str()).is_null();
        };
        for (const char* odd : {"0", "7", "false", "[]", R"(["99"])", "{}"}) {
            for (const char* key : {"ignoreUsers", "ignoreChannels"}) {
                const std::string opts = std::string("\"") + key + "\":" + odd;
                check(!logged(opts.c_str(), "44"), ("unreadable list, nothing is logged: " + opts).c_str());
            }
        }
        // a server: only its messages, not a direct message (which has none)
        settings(R"("ignoreGuilds":["800"])");
        for (const char* guild : {R"("guild_id":"801",)", ""}) {
            const std::string m = std::to_string(++id), g = guild;
            feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":")J" + m + R"J(",)J" + g + R"J("channel_id":"900","content":"one","author":{"id":"44","username":"u"}}})J");
            feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":")J" + m + R"J(",)J" + g + R"J("channel_id":"900","content":"two","edited_timestamp":"2026-12-14T02:00:00Z","author":{"id":"44","username":"u"}}})J");
            cinder_defer_drain();
            check(entry("900", m.c_str()).is_null() == !g.empty(), g.empty() ? "unreadable servers: a direct message is logged" : "unreadable servers: a message in one isn't");
        }
        for (const char* odd : {"1", R"("false")", R"("true")", "[]", "{}"}) {
            const std::string opts = std::string("\"ignoreSelf\":") + odd;
            check(!logged(opts.c_str(), "41"), ("unreadable, your own messages aren't logged: " + opts).c_str());
            check(logged(opts.c_str(), "44"), ("others' are: " + opts).c_str());
        }
        check(!logged(R"("ignoreBots":"false")", "44", true), "ignoreBots, unreadable: bots stay ignored");
        // readable ones, and null (as if never set), are what they were
        check(logged(R"("ignoreUsers":null,"ignoreChannels":null,"ignoreGuilds":null,"ignoreSelf":null)", "41"), "null: the defaults");
        check(logged(R"("ignoreUsers":"","ignoreSelf":false)", "41") && !logged(R"("ignoreSelf":true)", "41"), "readable ones count as saved");
    }

    // The log names each of them once, not at every message, and never what was saved.
    {
        std::lock_guard<std::mutex> lk(g_said_mu);
        for (const char* key : {"ignoreUsers", "ignoreChannels", "ignoreGuilds", "ignoreSelf"}) {
            int n = 0;
            for (const std::string& l : g_said) n += l.find(key) != std::string::npos;
            check(n == 1, (std::string("the log says once that it can't be read: ") + key).c_str());
        }
        bool value = false;
        for (const std::string& l : g_said) value |= l.find("99") != std::string::npos || l.find("800") != std::string::npos;
        check(g_said.size() == 4 && !value, "... and nothing of what is in it");
    }
    settings(R"("logToFile":true)");
    create("1200000", "44", "before");
    edit("1200000", "44", "after");
    cinder_defer_drain();
    check(std::filesystem::exists("msglog_test.jsonl") && std::filesystem::file_size("msglog_test.jsonl") > 0,
          "opt-in saves history");
    {   // The file does not grow without end: a full one is moved aside, in place of the one before it.
        const std::filesystem::path log = "msglog_test.jsonl", old = "msglog_test.jsonl.old";
        std::filesystem::remove(old);   // from a run before
        auto save = [](const char* text) { edit("1200000", "44", text); cinder_defer_drain(); };
        auto has = [](const std::filesystem::path& p, const char* text) {
            std::ifstream in(p);
            std::stringstream ss;
            ss << in.rdbuf();
            return ss.str().find(text) != std::string::npos;
        };
        check(!std::filesystem::exists(old), "a small log file stays one file");
        msglog_set_log_limit(1);
        save("first full");
        check(!std::filesystem::exists(log) && has(old, R"("before":"before")") && has(old, "first full"), "a full log file is moved aside whole");
        save("second full");
        check(!std::filesystem::exists(log) && has(old, "second full") && !has(old, R"("before":"before")"), "... in place of the older one");
        msglog_set_log_limit(1 << 20);
        save("after that");
        check(has(log, "after that") && has(old, "second full"), "... and a new one is begun");
        std::filesystem::remove(old);
    }
    // Phoenix can still be drawing a row after the message itself left the cache.
    // Keep its markers through ordinary traffic, but retire both kinds at capacity.
    {
        settings("");
        msglog_set_can_grey([] { return true; });
        auto add = [](int n) {
            const std::string id = std::to_string(n);
            const json image = {{"id", "1"}, {"filename", "pic.png"}, {"url", "https://cdn/1"}, {"width", 40}, {"height", 30}};
            const json row = {{"id", id}, {"channel_id", "900"}, {"content", "pics"},
                              {"author", {{"id", "45"}, {"username", "u"}}}, {"attachments", json::array({image})}};
            msglog_remember(json::array({row}));
            const json edit = {{"id", id}, {"channel_id", "900"}, {"attachments", json::array()}};
            feed("MESSAGE_UPDATE", json({{"t", "MESSAGE_UPDATE"}, {"op", 0}, {"d", edit}}).dump());
            del(id.c_str());
        };
        auto marked = [](uint64_t id) {
            std::vector<GreyAttachment> files;
            return msglog_row_images(id, &files);
        };
        add(20000000);
        cinder_defer_drain();
        msglog_toggle_highlight("20000000");
        check(marked(20000000) == GreyImages::removed, "the first marked row still has its removed picture");
        msglog_toggle_highlight("20000000");
        for (int i = 1; i < 5000; ++i) add(20000000 + i);
        cinder_defer_drain();
        check(!msglog_menu_state("20000000").cached && marked(20000000) == GreyImages::all,
              "newer deleted ones can displace the history without changing the deleted row");
        add(20005001);
        cinder_defer_drain();
        check(marked(20000000) == GreyImages::none && marked(20000001) == GreyImages::all && marked(20005001) == GreyImages::all,
              "only the oldest marked row loses its tint and picture list");
        msglog_toggle_highlight("20005001");
        check(marked(20005001) == GreyImages::removed && msglog_stats().in_cache <= 7000,
              "the newest row retains its removed picture with no extra message history");
        msglog_set_can_grey(nullptr);
    }
    printf(fails ? "FAIL\n" : "PASS\n");
    return fails ? 1 : 0;
}
