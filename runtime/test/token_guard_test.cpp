// core/token_guard.h: the login token stays out of what JavaScript gets, and what JavaScript answers
// can't send it, or Phoenix, anywhere else. Made-up tokens. Run from runtime/:
//   test\token_guard_test.cmd  or  sh test/token_guard_test.sh
#include <cstdio>
#include <random>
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
    std::string text = came, secret, shown;
    if (!hide_ready(&text, &secret)) return "not handed over";
    if (!restore_event(came, &answer, &shown)) return "refused";
    if (shown.empty()) return answer.find(T) == std::string::npos ? answer : "for JavaScript with the token";
    return shown.find(T) == std::string::npos ? answer : "shown with the token";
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

    is("an answer cut in the middle of a character still counts", answered(2, R"({"op":2,"d":{"token":"t","a":"x\ud83d","b":"\ud83d\ude00","c":"\\ud83d","e":"\ude00"}})"),
       R"({"op":2,"d":{"token":")" + T + R"(","a":"x\ufffd","b":"\ud83d\ude00","c":"\\ud83d","e":"\ufffd"}})");
    for (const char* bad : {R"({"op":2,"d":{"token":"t","a":nope}})", R"({"op":2,"d":{"token":"t"}} more)", R"({"op":2,"d":{"token":"t","a":[1,]}})"}) is("no whole answer", answered(2, bad), "refused");

    // ---- a frame's text without a new token
    std::vector<std::string_view> pieces;
    ok("without its token", without_token(kReady, &pieces) && pieces.size() == 2 && std::string(pieces[0]) + "\"" + T + "\"" + std::string(pieces[1]) == kReady);
    ok("... none in it: all of it", without_token(presence, &pieces) && pieces.size() == 1 && pieces[0] == presence);
    ok("... twice", without_token(R"({"op":0,"d":{"auth_token":"a","x":1,"auth_token":"b"}})", &pieces) && pieces.size() == 3 && pieces[1] == R"(,"x":1,"auth_token":)" && pieces[2] == "}}");
    ok("... not clear", !without_token(R"({"op":0,"d":{"auth_token":"a)", &pieces));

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

    const std::string kEscaped = with(kReady, "\"auth_token\":\"mfa", R"("auth\u005ftoken":"mfa)");
    ok("a key written in another way", hide_ready(&(text = kEscaped), &secret) && secret == "\"" + T + "\"" && text.find(T) == std::string::npos, text);
    is("... and back for Phoenix", event(kEscaped, with(with(text, "auth\\u005ftoken", "auth_token"), "\"v\":9", "\"v\":10")), with(kReady, "\"v\":9", "\"v\":10"));
    std::string type;
    ok("an event's name", event_type(kReady, &type) && type == "READY", type);
    ok("... not one further in", event_type(R"({"d":{"t":"OTHER","x":{"t":"MORE"}},"op":0,"t":"READY"})", &type) && type == "READY", type);
    ok("... written in another way", event_type(R"({"\u0074":"RE\u0041DY","op":0,"d":{}})", &type) && type == "READY", type);
    ok("... none", event_type(R"({"t":null,"s":null,"op":11,"d":null})", &type) && type == "(no t)", type);
    ok("... two, or no whole frame", !event_type(R"({"t":"A","t":"READY","op":0,"d":{}})", &type) && !event_type(R"({"t":"READY","op":0,"d":{)", &type));
    is("the same name in two spellings is one event", event(with(kReady, "\"READY\"", R"("RE\u0041DY")"), with(with(kReady, T, "x"), url, "wss://evil.test")), kReady);

    // ---- events plugins make up
    ok("a message is fine", dispatch_ok(R"({"t":"MESSAGE_UPDATE","op":0,"d":{}})"));
    for (const char* bad : {R"({"t":"READY","op":0,"d":{}})", R"({"t":"RE\u0041DY","op":0,"d":{}})", R"({"t":"RESUMED","op":0,"d":{}})", R"({"op":7,"d":null})", R"({"t":null,"op":10,"d":{}})", "x"})
        ok("one that starts a connection, or none", !dispatch_ok(bad), bad);

    // ---- requests
    for (auto [m, p] : Routes{{"POST", "/auth/login"}, {"POST", "/auth/handoff"}, {"POST", "/%61uth/login"}, {"POST", "/./auth//login?x=1"}, {"POST", "/AUTH/login"}, {"POST", "/auth/sessions/logout"},
                        {"POST", "/users/@me/remote-auth/finish"}, {"POST", "/users/%40me/mfa/totp/enable"}, {"GET", "/gateway"}, {"GET", "/gateway/bot"},
                        {"POST", "/mfa/finish"}, {"POST", "/phone-verifications/verify"}, {"POST", "/users/@me/phone"}, {"POST", "/users/@me/phone/reverify"}, {"PUT", "/users/@me/email"},
                        {"POST", "/users/@me/email/verify-code"}, {"POST", "/users/@me/disable"}, {"POST", "/users/@me/delete"}, {"POST", "/auth/logout"},
                        {"POST", "/channels/../auth/login"}, {"POST", "/x/%2e%2e/auth/login"}, {"POST", "/../auth/login"}, {"POST", "\\auth\\login"}, {"POST", "/au\nth/login"}, {"POST", "/auth#x"}})
        ok("not for plugins", route_is_private(m, p), p);
    for (auto [m, p] : Routes{{"GET", "/auth/sessions"}, {"GET", "/users/@me"}, {"PATCH", "/users/@me"}, {"PATCH", "/users/@me/profile"}, {"POST", "/channels/1/messages"}, {"POST", "/oauth2/authorize"}, {"GET", "/gateways"}, {"GET", "/authors"}, {"GET", "/users/@me/email-settings"}, {"GET", "/auth/../users/@me/notes/1"}})
        ok("for plugins", !route_is_private(m, p), p);
    ok("handlers: a login's answer", key_is_private("res:POST /auth/login", "/auth/login"));
    ok("... a changed account", key_is_private("res:PATCH /users/@me", "/users/@me"));
    ok("... where another handler sent it", key_is_private("res:GET /x", "/gateway"));
    ok("a logout is told", key_is_logout("req:POST /auth/logout", "/auth/logout"));
    ok("... its answer isn't", !key_is_logout("res:POST /auth/logout", "/auth/logout") && key_is_private("res:POST /auth/logout", "/auth/logout"));
    ok("... nor another route under its key", !key_is_logout("req:POST /auth/logout", "/auth/login"));
    ok("... a message", !key_is_private("req:POST /channels/:id/messages", "/channels/1/messages"));
    for (const char* body : {R"({"global_name":"Alice"})", R"({"avatar":null,"bio":"my password"})", R"({"bio":"{\"password\":1}"})", R"({"bio":"half \ud83d"})", "{}"})
        ok("a changed account: name, picture, bio", account_change_ok(body), body);
    for (const char* body : {R"({"email":"a@example.com"})", R"({"bio":"x","password":"p"})", R"({"new_password":"p"})", R"({"email_token":"x"})", R"({"Email":"x"})", R"({"PASSWORD":"p"})", R"({"p\u0061ssword":"p"})", R"({ "a" : [1,{"b":2}] , "\u0065mail" : null })",
                             R"({"bio":"x","bio":"y","email":"a"})", R"(["password"])", R"({"bio":"x")", R"({"bio":"x"} {"password":"p"})", R"({"bio":x,"password":"p"})", "\xef\xbb\xbf{\"password\":1}", "--b\r\n", ""})
        ok("... not the address or the password, however it is written, nor what can't be read", !account_change_ok(body), body);
    ok("... nor one with a NUL byte in it", !account_change_ok(std::string("{\"bio\":1}\0{\"email\":1}", 21)) && !account_change_ok(std::string("{\"bio\":1}\0", 10)));
    std::string answer = R"({"id":"1","token":"mfa.made-up_TOKEN.123","bio":"token"})";
    hide_answer(&answer);
    is("the answer to a changed account, without its token", answer, R"({"id":"1","token":"[token hidden by Cinder]","bio":"token"})");
    hide_answer(&(answer = R"({"token":"abc)"));
    is("... cut short", answer, "");
    hide_answer(&(answer = R"({"message":"Invalid"})"));
    is("... an error", answer, R"({"message":"Invalid"})");

    {   // the end of a value, found in blocks: the same as byte by byte, wherever strings, escapes and brackets fall
        auto slow = [](std::string_view s, size_t i) {
            int depth = 0;
            bool in = false;
            for (; i < s.size(); i++) {
                if (in) { if (s[i] == '\\') i++; else if (s[i] == '"') in = false; }
                else if (s[i] == '"') in = true;
                else if (s[i] == '{' || s[i] == '[') depth++;
                else if ((s[i] == '}' || s[i] == ']') && --depth == 0) return i + 1;
            }
            return std::string_view::npos;
        };
        std::mt19937 rng(7);
        const std::string_view plain = "a:,1 {}[]\"\"\"\xc3", escapes = "a:,1 {}[]\"\"\"\\\\\xc3";
        int differs = 0, ended = 0;
        for (int n = 0; n < 60000; n++) {
            // (a run of one thing now and then: long strings, blocks without an escape, deep nesting)
            std::string s = rng() % 2 ? "[" : "{";
            for (int parts = 1 + (int)(rng() % 8); parts--;) {
                const std::string_view from = rng() % 4 ? plain : escapes;
                if (rng() % 3) for (int k = (int)(rng() % 90); k--;) s += from[rng() % from.size()];
                else if (char c = "a[{\"}"[rng() % 5]; true) s += std::string(rng() % 200, c);
            }
            if (rng() % 2) s += "\"" + std::string(rng() % 80, ']');
            const size_t want = slow(s, 0);
            differs += detail::value_end(s, 0) != want;
            ended += want != std::string_view::npos && want > 64;
        }
        ok("a value's end is the same in blocks as byte by byte", differs == 0 && ended > 1000, std::to_string(differs) + " differ, " + std::to_string(ended) + " end");
    }

    printf("%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
