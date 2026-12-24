// core/gateway_events.cpp: which of an event's texts goes where. JavaScript and MessageLogger are stand-ins here; the
// first does what core/js.cpp does with core/token_guard.h. Made-up values. Run from runtime/:
//   test\gateway_events_test.cmd  or  sh test/gateway_events_test.sh
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <string>
#include "core/gateway_events.h"
#include "core/gateway.h"
#include "core/health.h"
#include "core/js.h"
#include "core/kept_frames.h"
#include "core/platform.h"
#include "core/token_guard.h"
#include "plugins/messageLogger/logger.h"

static const std::string V = "made-up_VALUE.123";
static std::string g_asked, g_event, g_type, g_put;   // what JavaScript got, the event's name, what a plugin changes
static bool g_rewrites = false;

static std::string g_log;
void vp_log(const char* format, ...) {
    char line[2000];
    va_list args;
    va_start(args, format);
    vsnprintf(line, sizeof line, format, args);
    va_end(args);
    g_log += line;
}
void cinder_health(const char*, const char*, bool, const std::string&) {}
uint64_t plat::now_ms() { return 1; }
bool gateway_can_inject() { return false; }
void gateway_inject(std::string) {}
static const std::string *g_copy, *g_logged_at;   // the copies they got
std::string msglog_on_event(const std::string&, GatewayText& frame) { g_logged_at = frame.kept().get(); return {}; }
void cinder_js_gateway_wait_stats(unsigned*, double*, double*, unsigned*) {}
std::string cinder_js_gateway_rewrite(const std::string& type, const uint8_t* p, size_t n, std::string* shown) {
    std::string came((const char*)p, n), text = came, secret;
    shown->clear();
    if (!g_rewrites) return {};
    if (type == "READY" && !token_guard::hide_ready(&text, &secret)) return {};
    g_asked += text;
    text.insert(text.rfind('}'), g_put);
    return token_guard::restore_event(came, &text, shown) ? text : std::string();
}
void cinder_js_gateway_event(const std::string& type, GatewayText& frame) {
    std::string text = *frame.kept(), secret;
    g_copy = frame.kept().get();
    if (type == "READY" && !token_guard::hide_ready(&text, &secret)) return;
    g_type = type;
    g_event += text;
}

static int fails = 0, total = 0;
static void ok(const char* name, bool pass, const std::string& got = "") {
    total++;
    if (!pass) fails++;
    printf("%s %s%s%s\n", pass ? "PASS" : "FAIL", name, pass || got.empty() ? "" : ": ", pass ? "" : got.c_str());
}
static std::string run(const std::string& frame, bool rewrites) {
    g_asked.clear(); g_event.clear(); g_type.clear();
    g_rewrites = rewrites;
    const std::string* out = cinder_gateway_frame((const uint8_t*)frame.data(), frame.size());
    return out ? *out : frame;
}

int main() {
    g_put = ",\"x\":1";
    const std::string d = R"("d":{"v":9,"resume_gateway_url":"wss://a","KEY":")" + V + "\"}";
    auto frame = [&](std::string key, std::string before, std::string after) {
        std::string s = d;
        return "{" + before + s.replace(s.find("KEY"), 3, key) + after + "}";
    };
    struct { const char* name; std::string frame; } cases[] = {
        {"as Discord writes it", frame("auth_token", R"("t":"READY","op":0,)", "")},
        {"a key written in another way", frame("auth\\u005ftoken", R"("t":"READY","op":0,)", "")},
        {"a name further in comes first", frame("auth_token", R"("x":{"t":"OTHER"},"op":0,)", R"(,"t":"READY")")},
        {"the name written in another way", frame("auth_token", R"("t":"RE\u0041DY","op":0,)", "")},
    };
    for (auto& c : cases) for (bool rewrites : {false, true}) {
        const std::string out = run(c.frame, rewrites);
        printf("-- %s%s\n", c.name, rewrites ? ", changed by a plugin" : "");
        ok("Phoenix gets all of it", out.find(V) != std::string::npos && (out != c.frame) == rewrites, out);
        ok("plugins get the event, without what isn't theirs", g_type == "READY" && !g_event.empty() && (g_asked + g_event).find(V) == std::string::npos, g_type + " " + g_asked + g_event);
        ok("... as it was changed", (g_event.find("\"x\":1") != std::string::npos) == rewrites, g_event);
    }
    const std::string two = frame("auth_token", R"("t":"OTHER","op":0,)", R"(,"t":"READY")");
    ok("no clear name: only Phoenix gets it", run(two, true) == two && g_asked.empty() && g_event.empty(), g_event);
    const std::string message = R"({"t":"MESSAGE_CREATE","op":0,"d":{"content":"\"t\":\"READY\""}})";
    ok("other events: one text for both", run(message, true) == g_event && g_type == "MESSAGE_CREATE" && g_event.find("\"x\":1") != std::string::npos, g_event);

    // Phoenix can check a frame twice; two accounts' READYs can have the same number and size.
    auto ready = [](const char* id, const char* end) { return std::string(R"({"t":"READY","s":1,"op":0,"d":{"v":9,"user":{"id":")") + id + R"("},"session_id":"abc)" + end + "\"}}"; };
    const std::string first = ready("100000000000000001", ""), other = ready("100000000000000002", "");
    for (bool rewrites : {true, false}) {
        printf("-- two READYs of one size%s\n", rewrites ? ", changed by a plugin" : "");
        const std::string a = run(first, rewrites), again = run(first, rewrites);
        ok("the same one again: the same answer, plugins aren't told twice", again == a && (a != first) == rewrites && g_event.empty() && g_asked.empty(), again + g_event);
        const std::string b = run(other, rewrites);
        ok("another account's: its own answer", b.find("100000000000000002") != std::string::npos && b.find("100000000000000001") == std::string::npos && (b != other) == rewrites, b);
        ok("... and plugins are told", g_event.find("100000000000000002") != std::string::npos, g_event);
        ok("... the first one's again", run(first, rewrites) == a && g_event.find("100000000000000001") != std::string::npos, g_event);
        run(other, rewrites);   // (the next round begins with another frame)
    }
    bool each = true;   // wherever the difference is
    for (size_t n = 0; n < 9; n++) {
        const std::string pad(n, 'x');
        run(ready("100000000000000001", (pad + "1").c_str()), true);
        each = each && run(ready("100000000000000001", (pad + "2").c_str()), true).find("abc" + pad + "2") != std::string::npos;
    }
    ok("only the session is another", each);
    // A new login token isn't looked at: not in what frames are told apart by, however its name is written.
    for (const char* key : {"auth_token", "auth\\u005ftoken"}) {
        auto with = [key](const std::string& value, const char* session) { return std::string(R"({"t":"READY","s":1,"op":0,"d":{")") + key + "\":\"" + value + R"(","session_id":")" + session + "\"}}"; };
        std::string value = V;
        value.back() = '4';
        run(with(V, "a"), false);
        run(with(value, "a"), false);
        ok("only the token is another: not told apart", g_event.empty(), g_event);
        run(with(value, "b"), false);
        ok("... the session after it is: told apart", !g_event.empty());
    }
    ok("the log has none of it", !g_log.empty() && g_log.find("made-up") == std::string::npos && g_log.find("VALUE") == std::string::npos, g_log);
    ok("one copy of a frame for plugins and MessageLogger", (run(message, false), g_copy == g_logged_at));
    const std::string* sent = (g_rewrites = true, cinder_gateway_frame((const uint8_t*)message.data(), message.size()));
    ok("... and of a changed one for Phoenix too", sent && g_copy == sent && g_logged_at == sent);

    // The frames Phoenix got instead of Discord's (core/kept_frames.h).
    KeptFrames kept;
    auto now = KeptFrames::Clock::now();
    size_t went = 0;
    auto add = [&](size_t bytes, int n) { for (int i = 0; i < n; i++) went += kept.add(std::make_shared<const std::string>(bytes, 'x'), now).size(); };
    add(1000, 5000);
    ok("small ones: the last 4096", kept.size() == 4096 && went == 904);
    kept = {}; went = 0;
    add(12000000, 1);
    add(1000, 1000);
    ok("a big one stays for five minutes", went == 0);
    now += std::chrono::minutes(6);
    add(1000, 1);
    ok("... then it goes, and the rest stays", went == 1 && kept.bytes() == 1001000);
    kept = {}; went = 0;
    add(12000000, 1);
    now += std::chrono::minutes(6);
    add(1000, 255);
    ok("... not before 256 more were changed", went == 0);
    add(1000, 1);
    ok("... and then", went == 1);

    std::string big = R"({"t":"READY","op":0,"d":{"guilds":[)";
    while (big.size() < 5000000) big += R"({"id":"123456789012345678","name":"a \"name\"","n":[1,2,{"a":null}],"topic":"some words that go on for a while"},)";
    big += "0]}}";
    auto t0 = std::chrono::steady_clock::now();
    std::string type = cinder_gateway_event_name((const uint8_t*)big.data(), big.size());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    ok("a big one", type == "READY");
    printf("(5 MB read in %.1f ms", ms);
    g_rewrites = false;
    for (const char* number : {"", R"("s":7,)"}) {   // with one the frame is told from the one before
        big.insert(1, number);
        t0 = std::chrono::steady_clock::now();
        cinder_gateway_frame((const uint8_t*)big.data(), big.size());
        printf(", %s %.1f ms", *number ? "with a number" : "handled in", std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
    }
    printf(")\n%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
