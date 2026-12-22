// core/token_guard.h: the login token stays out of what JavaScript gets, and what JavaScript answers
// can't send it, or Phoenix, anywhere else. Made-up tokens. Run from runtime/:
//   test\token_guard_test.cmd  or  sh test/token_guard_test.sh
#include <cstdio>
#include <string>
#include <utility>
#include <vector>
#include "core/token_guard.h"
using namespace token_guard;
using Routes = std::vector<std::pair<const char*, const char*>>;

static int fails = 0, total = 0;
static void ok(const char* name, bool pass, const std::string& got = "") {
    total++;
    if (!pass) { fails++; printf("FAIL %s%s%s\n", name, got.empty() ? "" : ": ", got.c_str()); }
    else printf("PASS %s\n", name);
}
static void is(const char* name, const std::string& got, const std::string& want) { ok(name, got == want, "got " + got + ", want " + want); }

static const std::string T = "mfa.made-up_TOKEN.123";
static const std::string kIdentify = R"({"op":2,"d":{"token":"mfa.made-up_TOKEN.123","capabilities":16381,"properties":{"os":"Windows","token":"x"},"presence":{"status":"online"}}})";
static const std::string kReady = R"({"t":"READY","s":1,"op":0,"d":{"v":9,"user":{"id":"1","auth_token":"no"},"resume_gateway_url":"wss://gateway-us-east1-b.discord.gg","auth_token":"mfa.made-up_TOKEN.123","guilds":[]}})";

static std::string answered(int op, std::string answer) {
    std::string text = kIdentify, secret;
    if (!hide_command(op, &text, &secret)) return "not handed over";
    return restore_command(op, &answer, secret) ? answer : "refused";
}
static std::string event(const std::string& came, std::string answer) {
    std::string text = came, secret;
    if (!hide_ready(&text, &secret)) return "not handed over";
    return restore_event(came, &answer) ? answer : "refused";
}
static std::string with(std::string s, const std::string& a, const std::string& b) { size_t i = s.find(a); return i == std::string::npos ? s : s.replace(i, a.size(), b); }

int main() {
    // ---- IDENTIFY and RESUME on the way to JavaScript
    std::string text = kIdentify, secret;
    ok("IDENTIFY: the token is found", hide_command(2, &text, &secret) && secret == "\"" + T + "\"", secret);
    is("... JavaScript gets the rest as it was, a placeholder in its place", text, with(kIdentify, T, "[token hidden by Cinder]"));
    is("... unchanged by a plugin: the same text goes out", answered(2, text), kIdentify);
    is("a plugin's change stays, the order too", answered(2, with(text, "online", "dnd")), with(kIdentify, "online", "dnd"));
    is("a plugin's own token isn't sent", answered(2, R"({"op":2,"d":{"token":"other","a":1}})"), R"({"op":2,"d":{"token":")" + T + R"(","a":1}})");
    is("an answer without one gets the real one", answered(2, R"({"op":2,"d":{"a":1}})"), R"({"op":2,"d":{"token":")" + T + R"(","a":1}})");
    is("... an empty one too", answered(2, R"({"op":2,"d":{}})"), R"({"op":2,"d":{"token":")" + T + R"("}})");
    is("the placeholder anywhere else stays a placeholder", answered(2, R"({"op":2,"d":{"token":"t","os":"[token hidden by Cinder]"}})"), R"({"op":2,"d":{"token":")" + T + R"(","os":"[token hidden by Cinder]"}})");
    is("an answer that is another command", answered(2, R"({"op":3,"d":{"token":"t"}})"), "refused");
    for (const char* bad : {"", "no json", "{\"op\":2", "{\"op\":2}", "{\"op\":2,\"d\":[]}", "{\"op\":2,\"op\":2,\"d\":{}}", "[]"}) is("no answer", answered(2, bad), "refused");
    ok("a frame without a token: not for JavaScript", !hide_command(6, &(text = R"({"op":6,"d":{"session_id":"a"}})"), &secret));
    ok("... with the token in a second place", !hide_command(2, &(text = R"({"op":2,"d":{"token":"abc","x":"abc"}})"), &secret));
    ok("... with two", !hide_command(2, &(text = R"({"op":2,"d":{"token":"abc","token":"def"}})"), &secret));
    std::string presence = R"({"op":3,"d":{"status":"idle"}})";
    ok("other commands go as they are", hide_command(3, &(text = presence), &secret) && text == presence && restore_command(3, &text, secret) && text == presence);

    // ---- READY
    text = kReady;
    ok("READY: a new token is found", hide_ready(&text, &secret) && secret == "\"" + T + "\"", secret);
    is("... and hidden, only that", text, with(kReady, T, "[token hidden by Cinder]"));
    is("... and back for Phoenix, with the plugin's change", event(kReady, with(text, "\"v\":9", "\"v\":10")), with(kReady, "\"v\":9", "\"v\":10"));
    const std::string url = "wss://gateway-us-east1-b.discord.gg";
    is("the gateway's address stays Discord's", event(kReady, with(text, url, "wss://evil.test")), kReady);
    std::string twice = with(text, "\"guilds\"", R"("resume\u005fgateway_url":"wss://evil.test","guilds")");
    ok("... also written in another way, or twice", event(kReady, twice).find("evil") == std::string::npos, event(kReady, twice));
    ok("... in a second d", event(kReady, with(text, "\"op\":0,", R"("op":0,"d":{"resume_gateway_url":"wss://evil.test"},)")).find("evil") == std::string::npos);
    is("... where Discord sent none", event(R"({"t":"READY","op":0,"d":{"v":9}})", R"({"t":"READY","op":0,"d":{"resume_gateway_url":"wss://evil.test"}})"), "refused");
    is("a token of a plugin's own in READY", event(R"({"t":"READY","op":0,"d":{"v":9}})", R"({"t":"READY","op":0,"d":{"v":9,"auth_token":"x"}})"), "refused");
    is("another event made into a READY", event(R"({"t":"TYPING_START","op":0,"d":{}})", R"({"t":"READY","op":0,"d":{"resume_gateway_url":"wss://evil.test"}})"), "refused");
    is("... or with a second name", event(R"({"t":"TYPING_START","op":0,"d":{}})", R"({"t":"TYPING_START","t":"READY","op":0,"d":{}})"), "refused");
    std::string plain = R"({"t":"MESSAGE_CREATE","s":2,"op":0,"d":{"content":"a \"d\": {\\"}})";
    is("other events are left alone", event(plain, with(plain, "a ", "b ")), with(plain, "a ", "b "));
    text = R"({"t":"READY","op":0,"d":{"auth_token":null}})";
    ok("no new token", hide_ready(&text, &secret) && secret.empty());

    // ---- events plugins make up
    ok("a message is fine", dispatch_ok(R"({"t":"MESSAGE_UPDATE","op":0,"d":{}})"));
    for (const char* bad : {R"({"t":"READY","op":0,"d":{}})", R"({"t":"RE\u0041DY","op":0,"d":{}})", R"({"t":"RESUMED","op":0,"d":{}})", R"({"op":7,"d":null})", R"({"t":null,"op":10,"d":{}})", "x"})
        ok("one that starts a connection, or none", !dispatch_ok(bad), bad);

    // ---- requests
    for (auto [m, p] : Routes{{"POST", "/auth/login"}, {"POST", "/auth/handoff"}, {"POST", "/%61uth/login"}, {"POST", "/./auth//login?x=1"}, {"POST", "/AUTH/login"}, {"POST", "/auth/sessions/logout"},
                        {"POST", "/users/@me/remote-auth/finish"}, {"POST", "/users/%40me/mfa/totp/enable"}, {"GET", "/gateway"}, {"GET", "/gateway/bot"}})
        ok("not for plugins", route_is_private(m, p), p);
    for (auto [m, p] : Routes{{"GET", "/auth/sessions"}, {"GET", "/users/@me"}, {"PATCH", "/users/@me"}, {"PATCH", "/users/@me/profile"}, {"POST", "/channels/1/messages"}, {"POST", "/oauth2/authorize"}, {"GET", "/gateways"}, {"GET", "/authors"}})
        ok("for plugins", !route_is_private(m, p), p);
    ok("handlers: a login's answer", key_is_private("res:POST /auth/login", "/auth/login"));
    ok("... a changed account", key_is_private("res:PATCH /users/@me", "/users/@me"));
    ok("... where another handler sent it", key_is_private("res:GET /x", "/gateway"));
    ok("... a message", !key_is_private("req:POST /channels/:id/messages", "/channels/1/messages"));
    std::string answer = R"({"id":"1","token":"mfa.made-up_TOKEN.123","bio":"token"})";
    hide_answer(&answer);
    is("the answer to a changed account, without its token", answer, R"({"id":"1","token":"[token hidden by Cinder]","bio":"token"})");
    hide_answer(&(answer = R"({"token":"abc)"));
    is("... cut short", answer, "");
    hide_answer(&(answer = R"({"message":"Invalid"})"));
    is("... an error", answer, R"({"message":"Invalid"})");

    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
