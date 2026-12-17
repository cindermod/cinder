// Offline test: feed synthetic gateway frames to the message logger and check the rewrites.
#include "plugins/messageLogger/logger.h"
#include "core/settings.h"
#include "json.hpp"
#include <windows.h>
#include <cstdio>
#include <string>
void vp_log(const char*, ...) {}
static int fails = 0;
static std::string feed(const char* t, const std::string& frame) {
    return msglog_on_event(t, (const uint8_t*)frame.data(), frame.size());
}
static void check(bool c, const char* what) { printf("%s %s\n", c ? "ok  " : "FAIL", what); if (!c) fails++; }
int main() {
    DeleteFileW(L"msglog_test.jsonl");
    DeleteFileW(L"settings_test.json");
    cinder_settings_init(L"settings_test.json");
    msglog_open(L"msglog_test.jsonl");
    feed("READY", R"J({"t":"READY","op":0,"d":{"user":{"id":"41"}}})J");
    check(feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","s":5,"op":0,"d":{"id":"111","channel_id":"900","guild_id":"800","content":"hello there","timestamp":"2026-12-14T01:00:00Z","author":{"id":"42","username":"alice","global_name":"Alice"},"attachments":[{"id":"1","filename":"cat.png","url":"https://cdn/cat.png","size":123}],"embeds":[],"mentions":[{"id":"7"}]}})J").empty(), "create passes through");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"112","channel_id":"901","content":"dm text","author":{"id":"43","username":"bob"}}})J");
    check(feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"111","channel_id":"900","embeds":[{"type":"image"}]}})J").empty(), "unfurl passes through");
    std::string e = feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","s":6,"op":0,"d":{"id":"111","channel_id":"900","content":"hello there (edited)","edited_timestamp":"2026-12-14T01:01:00Z","author":{"id":"42","username":"alice"}}})J");
    auto ej = nlohmann::json::parse(e, nullptr, false);
    check(!ej.is_discarded() && ej["t"] == "MESSAGE_UPDATE" && ej["s"] == 6 &&
          ej["d"]["content"] == "-# hello there (edited)\nhello there (edited)", "edit shows old text above");
    std::string d = feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","s":7,"op":0,"d":{"id":"111","channel_id":"900","guild_id":"800"}})J");
    auto dj = nlohmann::json::parse(d, nullptr, false);
    check(!dj.is_discarded() && dj["t"] == "MESSAGE_UPDATE" && dj["s"] == 7 && dj["d"]["id"] == "111" &&
          dj["d"]["author"]["username"] == "alice" && dj["d"]["attachments"].size() == 1 &&
          !dj["d"].contains("_cinder_history") && !dj["d"].contains("_cinder_deleted") &&
          dj["d"]["content"].get<std::string>().find("-# hello there (edited)\nhello there (edited)\n-# ") == 0, "delete becomes update");
    printf("     %s\n", dj.dump().c_str());
    check(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"111","channel_id":"900"}})J").empty(), "second delete passes through");
    check(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"999","channel_id":"900"}})J").empty(), "uncached delete passes through");
    feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["112"],"channel_id":"901"}})J");
    feed("MESSAGE_CREATE", "{broken json");
    feed("PRESENCE_UPDATE", R"J({"t":"PRESENCE_UPDATE","d":{}})J");
    // settings: turn showDeleted off -> delete passes through
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"113","channel_id":"900","content":"x","author":{"id":"44","username":"c"}}})J");
    FILE* f = _wfopen(L"settings_test.json", L"wb");
    fputs(R"({"plugins":{"MessageLogger":{"enabled":true,"showDeleted":false}}})", f); fclose(f);
    Sleep(1100);
    check(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"113","channel_id":"900"}})J").empty(), "showDeleted=false respected");
    // own message: the edit is logged but the frame is left alone (the edit box starts from it)
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"114","channel_id":"900","content":"mine","author":{"id":"41","username":"me"}}})J");
    check(feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"114","channel_id":"900","content":"mine2","author":{"id":"41","username":"me"}}})J").empty(), "own edit not rewritten");
    MsgLogStats s = msglog_stats();
    printf("cached=%zu deletes=%zu uncached=%zu edits=%zu parse_errors=%zu rewritten=%zu\n",
           s.cached, s.deletes_logged, s.deletes_uncached, s.edits_logged, s.parse_errors, s.frames_rewritten);
    check(s.deletes_logged == 4 && s.deletes_uncached == 1 && s.edits_logged == 2 && s.parse_errors == 1 && s.frames_rewritten == 2, "stats");
    // styled mode (paint hook live): old versions above, invisible line-end markers, no text badges
    f = _wfopen(L"settings_test.json", L"wb");
    fputs(R"({"plugins":{"MessageLogger":{"enabled":true,"showDeleted":true}}})", f); fclose(f);
    Sleep(1100);
    msglog_set_styled(true);
    const std::string M = "\xE2\x80\x8C", D = "\xEF\xB8\x8E";   // after each word: ZWNJ = old version, VS15 = deleted
    const std::string HIST = "line" + M + " one" + M + "\nline" + M + " two" + M + " (edited)" + M + "\n";
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"120","channel_id":"900","content":"line one\nline two","author":{"id":"45","username":"d"}}})J");
    auto se = nlohmann::json::parse(feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"120","channel_id":"900","content":"new","author":{"id":"45","username":"d"}}})J"), nullptr, false);
    check(!se.is_discarded() && se["d"]["content"] == HIST + "new", "styled edit: old version above, faded markers");
    auto sd = nlohmann::json::parse(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"120","channel_id":"900"}})J"), nullptr, false);
    check(!sd.is_discarded() && sd["d"]["content"] == HIST + "new" + D, "styled delete: red marker, no badge line");
    // markdown syntax and URLs keep working
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"121","channel_id":"900","content":"# big https://x.y/z","author":{"id":"45","username":"d"}}})J");
    auto su = nlohmann::json::parse(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"121","channel_id":"900"}})J"), nullptr, false);
    check(!su.is_discarded() && su["d"]["content"] == "# big" + D + " https://x.y/z", "heading kept, URL left alone");
    // code blocks, inline code, emoji
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"122","channel_id":"900","content":"see `a b` now \ud83d\ude00\n```js\nlet x = 1;\n```\nend","author":{"id":"45","username":"d"}}})J");
    auto sc = nlohmann::json::parse(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"122","channel_id":"900"}})J"), nullptr, false);
    check(!sc.is_discarded() && sc["d"]["content"] == "see" + D + " `a" + D + " b" + D + "` now" + D + " \xF0\x9F\x98\x80\n```js\nlet x = 1;" + D + "\n```\nend" + D,
          "fences untouched, code lines marked at the end, code span marked inside, emoji unmarked");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"123","channel_id":"900","content":"**bold** ~~x~~ **","author":{"id":"45","username":"d"}}})J");
    auto sb = nlohmann::json::parse(feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"123","channel_id":"900"}})J"), nullptr, false);
    check(!sb.is_discarded() && sb["d"]["content"] == "**bold" + D + "** ~~x" + D + "~~ **", "marker inside closing delimiters");
    printf(fails ? "FAIL\n" : "PASS\n");
    return fails ? 1 : 0;
}
