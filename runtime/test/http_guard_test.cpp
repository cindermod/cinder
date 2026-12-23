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
    // nothing protecting on: nothing set
    assert(http_guard_default({}, "req:POST /channels/:id/messages", body).empty());
    // Enter: a message is held only when sending one is guarded, not an edit, an upload or typing alone
    assert(http_guards_messages(g));
    assert(!http_guards_messages({}));
    assert(!http_guards_messages(http_guard_parse(R"({"req:PATCH /channels/:id/messages/:id":"refuse","req:POST /channels/:id/attachments":"names","block:POST /channels/:id/typing":"block"})")));
    // a command of Cinder's as a message (a core without the Enter hook): refused, and nothing else is
    auto names = [](const std::string& t) { return t.rfind("/greet", 0) == 0; };
    assert(http_command_default("req:POST /channels/:id/messages", R"({"content":"/greet Alice"})", names) == "{}");
    assert(http_command_default("req:POST /channels/:id/messages", R"({"content":"hello /greet"})", names).empty());
    assert(http_command_default("req:PATCH /channels/:id/messages/:id", R"({"content":"/greet"})", names).empty());
    for (const char* other : {"[1]", "not json", "{}", R"({"content":null})"})
        assert(http_command_default("req:POST /channels/:id/messages", other, names).empty());
    // an unreadable list is refused (the caller keeps the one it had)
    http_guard_parse("[", &ok);
    assert(!ok);
    std::puts("http_guard: ok");
}
