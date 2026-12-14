// Offline test: feed synthetic gateway frames to the message logger.
#include "../msglog.h"
#include <cstdio>
#include <string>
static void feed(const char* t, const std::string& frame) {
    msglog_on_event(t, (const uint8_t*)frame.data(), frame.size());
}
int main() {
    DeleteFileW(L"msglog_test.jsonl");
    msglog_open(L"msglog_test.jsonl");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","s":5,"op":0,"d":{"id":"111","channel_id":"900","guild_id":"800","content":"hello there","timestamp":"2026-12-14T01:00:00Z","author":{"id":"42","username":"alice","global_name":"Alice"},"attachments":[{"id":"1","filename":"cat.png","url":"https://cdn/cat.png","size":123}],"embeds":[],"mentions":[{"id":"7"}]}})J");
    feed("MESSAGE_CREATE", R"J({"t":"MESSAGE_CREATE","op":0,"d":{"id":"112","channel_id":"901","content":"dm text","author":{"id":"43","username":"bob"}}})J");
    feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"111","channel_id":"900","embeds":[{"type":"image"}]}})J");  // unfurl, no content: ignored
    feed("MESSAGE_UPDATE", R"J({"t":"MESSAGE_UPDATE","op":0,"d":{"id":"111","channel_id":"900","content":"hello there (edited)","edited_timestamp":"2026-12-14T01:01:00Z"}})J");
    feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"111","channel_id":"900","guild_id":"800"}})J");
    feed("MESSAGE_DELETE", R"J({"t":"MESSAGE_DELETE","op":0,"d":{"id":"999","channel_id":"900"}})J");
    feed("MESSAGE_DELETE_BULK", R"J({"t":"MESSAGE_DELETE_BULK","op":0,"d":{"ids":["112"],"channel_id":"901"}})J");
    feed("MESSAGE_CREATE", "{broken json");
    feed("PRESENCE_UPDATE", R"J({"t":"PRESENCE_UPDATE","d":{}})J");
    MsgLogStats s = msglog_stats();
    printf("cached=%zu in_cache=%zu deletes=%zu uncached=%zu edits=%zu parse_errors=%zu\n",
           s.cached, s.in_cache, s.deletes_logged, s.deletes_uncached, s.edits_logged, s.parse_errors);
    bool ok = s.cached == 2 && s.deletes_logged == 2 && s.deletes_uncached == 1 && s.edits_logged == 1 && s.parse_errors == 1;
    printf(ok ? "PASS\n" : "FAIL\n");
    return ok ? 0 : 1;
}
