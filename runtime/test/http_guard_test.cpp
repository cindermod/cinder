// core/http_guard.h: what a request call sends when it is cut off before any of its JavaScript ran.
#include "core/http_guard.h"
#include <cassert>
#include <cstdio>

int main() {
    bool ok = false;
    auto g = http_guard_parse(R"({"req:POST /channels/:id/messages":"refuse","req:POST /channels/:id/attachments":"names","block:POST /channels/:id/typing":"block","x":1})", &ok);
    assert(ok && g.size() == 3);
    // a request a protecting plugin may block: blocked
    assert(http_guard_default(g, "block:POST /channels/:id/typing", "") == "BLOCK");
    const std::string body = R"({"content":"secret","nonce":"1"})";
    // a message: refused, whatever its body
    assert(http_guard_default(g, "req:POST /channels/:id/messages", body) == "{}");
    assert(http_guard_default(g, "req:POST /channels/:id/messages", "not json") == "{}");
    // the upload slot: neutral names, nothing of the original left (dotfiles, endings, the mark)
    auto slot = nlohmann::json::parse(http_guard_default(g, "req:POST /channels/:id/attachments",
        R"({"files":[{"filename":"Anna.png","id":"0"},{"filename":"SPOILER_.note","id":"1"},{"filename":".anna","id":"2"},{"id":"3"}]})"));
    assert(slot["files"][0]["filename"] == "file" && slot["files"][0]["id"] == "0");
    assert(slot["files"][1]["filename"] == "SPOILER_file");
    assert(slot["files"][2]["filename"] == "file");
    assert(!slot["files"][3].contains("filename"));
    assert(slot.dump().find("Anna") == std::string::npos && slot.dump().find("note") == std::string::npos);
    // unreadable slot body, or another route: as it came
    assert(http_guard_default(g, "req:POST /channels/:id/attachments", "[1]").empty());
    assert(http_guard_default(g, "req:PATCH /users/@me", body).empty());
    // POST /interactions: refused only as a slash command (type 2) or when its body can't be read
    auto c = http_guard_parse(R"({"req:POST /interactions":"refuse","req:POST /channels/:id/threads":"refuse"})");
    const std::string I = "req:POST /interactions", T = "req:POST /channels/:id/threads";
    assert(http_guard_default(c, I, R"({"type":2,"data":{"name":"say","options":[{"type":3,"name":"text","value":"secret"}]}})") == "{}");
    assert(http_guard_default(c, I, R"({"type":3,"data":{"custom_id":"b1","component_type":2}})").empty());   // a button
    assert(http_guard_default(c, I, R"({"type":3,"data":{"custom_id":"m","component_type":3,"values":["a"]}})").empty());   // a menu
    assert(http_guard_default(c, I, R"({"type":4,"data":{"name":"say","options":[{"type":3,"name":"text","value":"se","focused":true}]}})").empty());   // suggestions
    assert(http_guard_default(c, I, R"({"type":5,"data":{"custom_id":"f","components":[]}})").empty());   // a form
    assert(http_guard_default(c, I, R"({"type":5,"data":{"custom_id":"f","attachments":[{"id":"0","filename":"a.png"}]}})") == "{}");   // one with a file
    assert(http_guard_default(c, I, R"({"type":5,"data":{"custom_id":"f","attachments":[]}})").empty());
    assert(http_guard_default(c, I, R"({"type":5,"data":{"custom_id":"f","attachments":null}})").empty());
    assert(http_guard_default(c, I, R"({"type":5,"data":{"custom_id":"f","attachments":{}}})") == "{}");   // a shape not known
    assert(http_guard_default(c, I, R"({"data":{"name":"say"}})") == "{}");   // no type
    assert(http_guard_default(c, I, R"({"type":"3"})") == "{}");   // a type that isn't a number
    assert(http_guard_default(c, I, R"({"type":3,"payload_json":"{}"})") == "{}");   // what payload_json hides isn't read here
    assert(http_guard_default(c, I, R"({"type":2,)") == "{}");   // broken JSON
    assert(http_guard_default(c, I, "") == "{}");   // no body
    assert(http_guard_default(c, I, "[3]") == "{}");   // a list
    const std::string multipart = "--b\r\nContent-Disposition: form-data; name=\"payload_json\"\r\n\r\n{\"type\":3}\r\n--b\r\n"
        "Content-Disposition: form-data; name=\"files[0]\"; filename=\"a.png\"\r\n\r\nPNG\r\n--b--\r\n";
    assert(http_guard_default(c, I, multipart) == "{}");   // files: can't be read safely here
    // POST .../threads: refused only with a message (a forum post) or when it can't be read
    assert(http_guard_default(c, T, R"({"name":"t","message":{"content":"secret"}})") == "{}");
    assert(http_guard_default(c, T, R"({"name":"t","auto_archive_duration":1440,"type":11})").empty());   // from a message
    assert(http_guard_default(c, T, R"({"name":"t","message":null,"content":"","attachments":[]})").empty());   // empty fields
    assert(http_guard_default(c, T, R"({"name":"t","content":"secret"})") == "{}");   // a text beside it
    assert(http_guard_default(c, T, R"({"name":"t","message":"secret"})") == "{}");   // a message that isn't an object
    assert(http_guard_default(c, T, R"({"name":"t","payload_json":"{}"})") == "{}");
    assert(http_guard_default(c, T, "{") == "{}" && http_guard_default(c, T, "") == "{}" && http_guard_default(c, T, multipart) == "{}");
    // a message stays refused whatever its body
    assert(http_guard_default(g, "req:POST /channels/:id/messages", R"({"type":3})") == "{}");
    // after a fault the notice comes back only for what the user sent
    assert(http_guard_user_sent("req:POST /channels/:id/messages") && http_guard_user_sent("req:PATCH /channels/:id/messages/:id"));
    assert(http_guard_user_sent(I) && http_guard_user_sent(T));
    assert(!http_guard_user_sent("req:POST /science") && !http_guard_user_sent("block:POST /channels/:id/typing") && !http_guard_user_sent("req:POST /channels/:id/attachments"));
    // nothing protecting on: nothing set
    assert(http_guard_default({}, "req:POST /channels/:id/messages", body).empty());
    // Enter: a message is held only when sending one is guarded, not an edit, an upload or typing alone
    assert(http_guards_messages(g));
    assert(!http_guards_messages({}));
    assert(!http_guards_messages(http_guard_parse(R"({"req:PATCH /channels/:id/messages/:id":"refuse","req:POST /channels/:id/attachments":"names","block:POST /channels/:id/typing":"block"})")));
    // an unreadable list is refused (the caller keeps the one it had)
    http_guard_parse("[", &ok);
    assert(!ok);
    std::puts("http_guard: ok");
}
