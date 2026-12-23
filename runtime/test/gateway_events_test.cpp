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
#include "core/platform.h"
#include "core/token_guard.h"
#include "plugins/messageLogger/logger.h"

static const std::string V = "made-up_VALUE.123";
static std::string g_asked, g_event, g_type, g_put;   // what JavaScript got, the event's name, what a plugin changes
static bool g_rewrites = false;

void vp_log(const char*, ...) {}
void cinder_health(const char*, const char*, bool, const std::string&) {}
uint64_t plat::now_ms() { return 1; }
bool gateway_can_inject() { return false; }
void gateway_inject(std::string) {}
std::string msglog_on_event(const std::string&, const uint8_t*, size_t) { return {}; }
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
void cinder_js_gateway_event(const std::string& type, const uint8_t* p, size_t n) {
    std::string text((const char*)p, n), secret;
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

    std::string big = R"({"t":"READY","op":0,"d":{"guilds":[)";
    while (big.size() < 5000000) big += R"({"id":"123456789012345678","name":"a \"name\"","n":[1,2,{"a":null}],"topic":"some words that go on for a while"},)";
    big += "0]}}";
    auto t0 = std::chrono::steady_clock::now();
    std::string type = cinder_gateway_event_name((const uint8_t*)big.data(), big.size());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    ok("a big one", type == "READY");
    printf("(5 MB read in %.1f ms)\n%d/%d passed\n", ms, total - fails, total);
    return fails ? 1 : 0;
}
