// Cinder's own presence update (op 3): core/own_presence.h, and core/gateway_out.cpp, whose hook sends it right behind a
// command of Phoenix's. The websocket library, Phoenix and the plugins are stand-ins. Made-up values.
// Run from runtime/: sh test/own_presence_test.sh
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <functional>
#include <set>
#include <string>
#include <vector>
#include "core/gateway.h"
#include "core/gateway_events.h"
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/js.h"
#include "core/own_presence.h"
#include "core/symbols.h"

static int fails = 0, total = 0;
static void ok(const char* name, bool pass) {
    total++;
    if (!pass) fails++;
    printf("%s %s\n", pass ? "PASS" : "FAIL", name);
}
using Answer = OwnPresence::Answer;

// ---- what the hook's file needs from the rest of Cinder ----
static std::string g_log;
void vp_log(const char* format, ...) {
    char line[2000];
    va_list args;
    va_start(args, format);
    vsnprintf(line, sizeof line, format, args);
    va_end(args);
    g_log += line + std::string("\n");
}
void cinder_health(const char*, const char*, bool, const std::string&) {}
void cinder_gateway_identify_watched() {}
void cinder_gateway_identify_sent(const uint8_t*, size_t) {}
void cinder_js_presence_unchecked(int, const char*) {}

static OwnPresence g_presence;
static uint64_t g_now = 1'000'000;
static bool g_may = true, g_on = false;
static int g_lost = 0;
static std::function<std::string(int, std::string)> g_plugins;   // what they make of a command, "": as it is
void cinder_js_gateway_sent(const void*, int, const uint8_t*, size_t) {}
void cinder_js_gateway_closed(const void* ws) { g_presence.closed(ws, g_now); }
std::string cinder_js_gateway_out(int op, const uint8_t* p, size_t n) { return g_plugins ? g_plugins(op, {(const char*)p, n}) : std::string(); }
void cinder_js_presence_on(bool on) { g_on = on; }
void cinder_js_presence_sent(const void* ws, int op, std::string_view made, std::string_view out) { g_presence.sent(ws, op, made, out, g_now); }
bool cinder_js_presence_take(const void* ws, std::string* frame) { return g_presence.waits() && g_presence.take(ws, g_may, g_now, frame); }
void cinder_js_presence_lost() { g_lost++; g_presence.lost(); }

// bytes' static_clone, as far as gateway_out.cpp reads it: at +16 `lea rcx, [rip + STATIC_VTABLE]`
static struct { uint8_t clone[32]; uint64_t vtable[5]; } g_bytes;
using BufferFrame = void* (*)(void*, void*, void*, uint64_t*);
static BufferFrame g_hook;
static int64_t g_header = 0x20;
static void (*g_when_out)() = nullptr;
static int g_whens = 0;
static std::set<std::string> g_hooked;
// As the real one: a function that is hooked already has other bytes than the map says, so it isn't found any more.
uint8_t* cinder_symbol(const char* name) {
    static uint8_t a, b;
    return g_hooked.count(name) ? nullptr : !strcmp(name, "bytes_static_clone") ? g_bytes.clone : !strcmp(name, "ws_buffer_frame_a") ? &a : &b;
}
int64_t cinder_field(const char* name, int64_t baseline) { return !strcmp(name, "ws_frame_header") ? g_header : baseline; }
static int g_dropped = 0;
static void drop_payload(void*, const uint8_t*, size_t) { g_dropped++; }
void* cinder_bytes_drop_checked(const uint64_t*) { return (void*)&drop_payload; }
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
void cinder_hooks_when_out(void* target, void (*fn)()) { if (target) g_when_out = fn, g_whens++; }

// tungstenite's WebSocketContext::buffer_frame: puts the mask in the header, appends the frame, Ok is 0xff
struct Socket { std::vector<std::pair<std::string, std::string>> buffer; int calls = 0, error_at = 0; uint8_t error = 0; };
static constexpr uint64_t kTextHeader = 0x0100000000000001, kNoMask = 0x77;
static bool g_headers = true, g_static = true;
static void* buffer_frame(void* out, void* self, void*, uint64_t* frame) {
    Socket* ws = (Socket*)self;
    ws->calls++;
    if (frame[4] != kTextHeader || frame[5] != kNoMask) g_headers = false;   // a mask is in it already
    frame[5] = 0xdeadbeef;
    const bool fails = ws->calls == ws->error_at;
    memset(out, 0, 0x20);
    *(uint8_t*)out = fails ? ws->error : 0xff;
    if (!fails || ws->error == 2) ws->buffer.push_back({std::string((const char*)frame[1], frame[2]), frame[0] == (uint64_t)g_bytes.vtable ? "cinder" : "phoenix"});
    if (ws->buffer.size() && ws->buffer.back().second == "cinder" && frame[3] != 0) g_static = false;
    return out;
}
bool cinder_hook(const char* name, void* detour, void** orig) { g_hooked.insert(name); g_hook = (BufferFrame)detour; *orig = (void*)&buffer_frame; return true; }

// Phoenix sends text over ws: what is in the socket's buffer after it
static uint64_t g_phoenix_vtable[5];
static uint8_t g_result;
static std::vector<std::string> phoenix(Socket& ws, const std::string& text) {
    const size_t before = ws.buffer.size();
    std::string own = text;
    uint64_t frame[6] = {(uint64_t)g_phoenix_vtable, (uint64_t)own.data(), own.size(), 1, kTextHeader, kNoMask};
    alignas(16) uint8_t out[0x20];
    const void* r = g_hook(out, &ws, nullptr, frame);
    g_result = r == out ? out[0] : 1;
    own.assign(own.size(), '#');   // its memory is something else now
    std::vector<std::string> v;
    for (size_t i = before; i < ws.buffer.size(); i++) v.push_back(ws.buffer[i].first);
    return v;
}
static std::string presence(const std::string& game, const char* status = "online") {
    return std::string("{\"status\":\"") + status + "\",\"since\":0,\"activities\":[" + (game.empty() ? "" : "{\"type\":0,\"name\":\"" + game + "\"}") + "],\"afk\":false}";
}
static std::string update(const std::string& game, const char* status = "online") { return "{\"op\":3,\"d\":" + presence(game, status) + "}"; }
static std::string login(const std::string& game, const char* status = "online") {
    return "{\"op\":2,\"d\":{\"token\":\"made-up_VALUE.123\",\"presence\":" + presence(game, status) + "}}";
}
static const std::string kBeat = "{\"op\":1,\"d\":5}";
using V = std::vector<std::string>;

static void the_holder() {
    int a = 0, b = 0;
    OwnPresence p;
    uint64_t t = 0, wait = 0, now = 50'000;
    std::string got;
    ok("nobody signed in: nothing to change", p.base(true, &t).empty());
    p.sent(&a, 2, login("Chess"), login("Chess"), now);
    ok("signing in: not before READY", p.base(true, &t).empty());
    p.up();
    ok("then the sign-in's presence, without anything else of it", p.base(true, &t) == update("Chess"));
    ok("two accounts: none", p.base(false, &t).empty());
    p.base(true, &t);
    ok("what others see already isn't sent", p.queue(t, update("Chess"), true, now, &wait) == Answer::same && !p.waits());
    ok("... in another order neither", p.queue(t, "{\"d\":{\"afk\":false,\"activities\":[{\"name\":\"Chess\",\"type\":0}],\"since\":0,\"status\":\"online\"},\"op\":3}", true, now, &wait) == Answer::same);
    ok("something else waits", p.queue(t, update(""), true, now, &wait) == Answer::queued && p.waits());
    ok("... not for another connection, nor while there are two accounts", !p.take(&b, true, now, &got) && !p.take(&a, false, now, &got));
    ok("... and goes once", p.take(&a, true, now, &got) && got == update("") && !p.take(&a, true, now, &got));
    ok("the plugins still start from what Phoenix sent", p.base(true, &t) == update("Chess"));
    ok("now that is what others see", p.queue(t, update(""), true, now, &wait) == Answer::same);

    p.sent(&a, 3, update("Go"), update("Go!"), now);
    ok("an answer to an older presence doesn't count", p.queue(t, update("Chess"), true, now, &wait) == Answer::again);
    ok("Phoenix's own next one: the base is as Phoenix made it", p.base(true, &t) == update("Go"));
    ok("... and compared with what went out", p.queue(t, update("Go!"), true, now, &wait) == Answer::same);
    ok("three in 20 s: the next one waits", p.queue(t, update("Go"), true, now + 5'000, &wait) == Answer::limit && wait == 15'000 && !p.waits());
    ok("... until then", p.queue(t, update("Go"), true, now + 20'000, &wait) == Answer::queued);
    p.sent(&a, 3, update("Go", "idle"), update("Go", "idle"), now + 20'001);
    ok("Phoenix sends one first: what waited is dropped", !p.waits() && !p.take(&a, true, now + 20'001, &got));
    now += 50'000;
    p.base(true, &t);
    p.queue(t, update("A"), true, now, &wait);
    p.queue(t, update("B"), true, now, &wait);
    ok("the last answer is the one that goes", p.take(&a, true, now, &got) && got == update("B"));
    p.lost();
    ok("one that couldn't be sent can be tried again", p.queue(t, update("B"), true, now, &wait) == Answer::queued && p.take(&a, true, now, &got) && p.queue(t, update("B"), true, now, &wait) == Answer::same);

    p.sent(&a, 6, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}", "", now);
    ok("resuming: nothing until RESUMED", p.base(true, &t).empty() && !p.waits());
    p.up();
    ok("... then as before", p.base(true, &t) == update("Go", "idle"));
    ok("... and the one that went last goes again, as it may have been lost", p.queue(t, update("B"), true, now + 20'000, &wait) == Answer::queued);
    p.base(true, &t);
    now += 50'000;
    p.queue(t, update("C"), true, now, &wait);
    p.over(now);
    ok("the connection ends: nothing goes, also not over another one at the same address", !p.waits() && !p.take(&a, true, now, &got) && p.base(true, &t).empty()
       && p.queue(t, update("C"), true, now, &wait) == Answer::again);
    p.sent(&b, 3, update("Go", "idle"), update("Go", "idle"), now);
    ok("... nor after a presence over a connection from before", p.base(true, &t).empty());
    p.sent(&a, 6, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}", "", now);
    p.sent(&a, 3, update("Go", "idle"), update("Go", "idle"), now);
    ok("... nor after one that Phoenix sends before RESUMED", p.base(true, &t).empty());
    p.up();
    now += 50'000;
    ok("... until that one is resumed", p.base(true, &t) == update("Go", "idle") && p.queue(t, update("C"), true, now, &wait) == Answer::queued);
    p.over(now);
    p.sent(&a, 3, update("Go", "idle"), update("Go", "idle"), now);
    ok("another account's connection ended: Phoenix's next presence says that this one is up", p.base(true, &t) == update("Go", "idle"));
    ok("half an emoji becomes a sign of its own", p.queue(t, update("a\\ud83d"), true, now, &wait) == Answer::queued && p.take(&a, true, now, &got) && got == update("a\\ufffd"));
    p.sent(&b, 2, login("Chess", "unknown"), login("Chess", "unknown"), now);
    p.up();
    ok("a sign-in with a status no update may have: wait for Phoenix's", p.base(true, &t).empty());
    p.sent(&a, 3, update("Old"), update("Old"), now);
    ok("a late one of the connection before doesn't count", p.base(true, &t).empty());
    p.sent(&b, 3, update("Chess", "dnd"), update("Chess", "dnd"), now);
    ok("... this one's does", p.base(true, &t) == update("Chess", "dnd"));
    now += 50'000;
    int bad = 0;
    for (std::string s : {std::string("x"), std::string("{}"), std::string("{\"op\":3}"), login(""), std::string("{\"op\":4,\"d\":") + presence("") + "}",
                          update("", "unknown"), std::string("{\"op\":3,\"d\":{\"status\":\"online\",\"activities\":[{\"name\":\"Go\"}]}}"),
                          std::string("{\"op\":3,\"d\":{\"status\":\"online\",\"activities\":[{\"name\":null,\"type\":0}]}}"),
                          std::string("{\"op\":3,\"d\":{\"status\":\"online\",\"activities\":[null]}}"), std::string("{\"op\":3,\"d\":{\"status\":\"online\",\"activities\":[],\"since\":\"0\"}}"),
                          std::string("{\"op\":3,\"d\":{\"status\":\"online\",\"activities\":[],\"afk\":1}}"), std::string("{\"op\":3,\"d\":{\"status\":\"online\"}}"), std::string("{\"op\":3,\"x\":1,\"d\":") + presence("") + "}",
                          update(std::string(16'000, 'x'))})
        bad += p.queue(t, s, true, now, &wait) == Answer::bad && !p.waits();
    ok("anything but a presence update, or one too long, is refused", bad == 14);
    p.queue(t, update(""), true, now, &wait);
    p.closed(&a, now);
    ok("the one before closes: nothing changes", p.waits());
    p.closed(&b, now);
    ok("closed: nothing goes any more", !p.waits() && !p.take(&b, true, now, &got) && p.base(true, &t).empty());
    p.up();
    ok("a READY without a connection starts nothing", p.base(true, &t).empty());
}

// A plugin's answer that was already asked for goes out while a newer one waits: said, so that they are asked again.
static void an_older_answer() {
    int a = 0;
    OwnPresence p;
    uint64_t t = 0, wait = 0, now = 50'000;
    p.sent(&a, 2, login("Chess"), login("Chess"), now);
    p.up();
    p.base(true, &t);
    p.queue(t, update(""), true, now, &wait);
    ok("an older answer takes the place of what waits: said", p.sent(&a, 3, update("Chess"), update("Chess"), now) && !p.waits());
    ok("... nothing waited: not said", !p.sent(&a, 3, update("Go"), update("Go"), now));
    p.base(true, &t);
    p.queue(t, update(""), true, now + 30'000, &wait);
    ok("... nor for a sign-in, as READY says it", !p.sent(&a, 2, login("Chess"), login("Chess"), now + 30'000));
}

// Discord closes the connection for a presence with something wrong in it, and would after each sign-in.
static void one_that_discord_refuses() {
    int a = 0;
    OwnPresence p;
    uint64_t t = 0, wait = 0, now = 50'000;
    std::string got;
    p.sent(&a, 2, login("Chess"), login("Chess"), now);
    p.up();
    auto goes = [&](const char* game) { p.base(true, &t); return p.queue(t, update(game), true, now, &wait) == Answer::queued && p.take(&a, true, now, &got); };
    auto back = [&] { now += 30'000; p.sent(&a, 6, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}", "", now); p.up(); };
    bool all = true;
    for (int i = 0; i < 6; i++) { all = all && goes("Fine"); now += 5'000; p.over(now); back(); }
    ok("connections that end later, however many: it goes on", all && !p.given_up());
    for (int i = 0; i < 2; i++) { all = all && goes("Bad"); now += 200; p.over(now); p.closed(&a, now); back(); }
    ok("two that end right after one: it goes on", all && !p.given_up());
    all = goes("Fine");
    now += 21'000;
    all = all && goes("Fine too");
    now += 200;
    p.closed(&a, now);
    back();
    ok("... and one that stays starts the count again", all && !p.given_up() && goes("Bad"));
    now += 200;
    p.sent(&a, 6, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}", "", now);
    p.up();
    ok("three in a row: no more of them", p.given_up() == false && goes("Bad") && (p.over(now + 200), p.given_up()));
    back();
    ok("... not after a sign-in either", p.base(true, &t).empty() && p.queue(t, update("Fine"), true, now, &wait) == Answer::again && !p.waits());
}

static void the_hook() {
    gateway_out_install();
    ok("a frame laid out as expected: on", g_on);
    ok("... and off again when one of the two hooks doesn't go in after all", g_whens == 2);
    Socket ws, voice;
    uint64_t t = 0, wait = 0;
    auto wants = [&](const std::string& s) { g_presence.base(true, &t); return g_presence.queue(t, s, true, g_now, &wait) == Answer::queued; };

    g_plugins = [](int op, std::string s) { return op == 3 ? update("Plugin's") : op == 2 ? login("Plugin's") : std::string(); };
    ok("the sign-in as the plugins changed it", phoenix(ws, login("Chess")) == V{login("Plugin's")} && g_dropped == 1);
    g_presence.up();
    ok("... its presence as Phoenix made it is the base", g_presence.base(true, &t) == update("Chess"));
    ok("... and what went out is known", g_presence.queue(t, update("Plugin's"), true, g_now, &wait) == Answer::same);
    g_plugins = nullptr;
    ok("nothing waits: a heartbeat goes alone", phoenix(ws, kBeat) == V{kBeat});

    ok("a new one waits", wants(update("Song")));
    ok("another websocket's command doesn't take it", phoenix(voice, "{\"op\":3,\"d\":5}") == V{"{\"op\":3,\"d\":5}"} && g_presence.waits());
    ok("behind the next heartbeat, in the same buffer", phoenix(ws, kBeat) == V({kBeat, update("Song")}) && g_result == 0xff);
    ok("... a whole text frame of its own, not masked before, over Cinder's own memory", g_headers && g_static && ws.buffer.back().second == "cinder");
    ok("... once", phoenix(ws, kBeat) == V{kBeat});

    g_now += 30'000;
    wants(update("Next"));
    const std::string idle = update("Chess", "idle");
    ok("Phoenix's own presence goes instead of it", phoenix(ws, idle) == V{idle} && phoenix(ws, kBeat) == V{kBeat});
    g_now += 30'000;
    wants(update("Next"));
    g_plugins = [](int op, std::string) { return op == 4 ? std::string("{\"op\":4,\"d\":{}}") : std::string(); };
    ok("behind a command that a plugin changed too", phoenix(ws, "{\"op\":4,\"d\":null}") == V({"{\"op\":4,\"d\":{}}", update("Next")}));
    g_plugins = nullptr;

    g_now += 30'000;
    wants(update("Again"));
    ws.error_at = ws.calls + 1; ws.error = 6;
    ok("Phoenix's command wasn't taken: ours isn't tried, and stays", phoenix(ws, kBeat).empty() && g_result == 6 && g_presence.waits());
    ws.error_at = ws.calls + 2;
    ok("ours isn't taken: Phoenix's went, and it can be asked for again", phoenix(ws, kBeat) == V{kBeat} && g_result == 0xff && g_lost == 1 && wants(update("Again")));
    ws.error_at = ws.calls + 2; ws.error = 2;
    ok("the connection breaks while ours is written: not twice", phoenix(ws, kBeat) == V({kBeat, update("Again")}) && g_lost == 1 && !g_presence.waits());

    g_now += 30'000;
    wants(update("Last"));
    phoenix(ws, std::string("\x03\xe8", 2));
    ok("a connection that was closed gets nothing", phoenix(ws, kBeat) == V{kBeat});
    phoenix(ws, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}");
    g_presence.up();
    g_now += 30'000;
    ok("... after it is resumed it does", wants(update("Last")) && phoenix(ws, kBeat) == V({kBeat, update("Last")}));

    // The connection is lost without a word, and the next one's websocket is at the same address: Phoenix answers a request
    // for a heartbeat there before it signs in.
    g_now += 30'000;
    wants(update("Too early"));
    g_presence.over(g_now);
    ok("a new connection at the same address: nothing before its sign-in", phoenix(ws, kBeat) == V{kBeat});
    phoenix(ws, "{\"op\":6,\"d\":{\"token\":\"made-up_VALUE.123\"}}");
    ok("... nor before RESUMED", phoenix(ws, kBeat) == V{kBeat});
    g_presence.up();
    wants(update("Now"));
    ok("... then", phoenix(ws, kBeat) == V({kBeat, update("Now")}));

    g_now += 30'000;
    wants(update("Never"));
    g_when_out();
    ok("the hook isn't in after all: off", !g_on && phoenix(ws, kBeat) == V{kBeat});
}

int main(int argc, char** argv) {
    uint8_t* lea = g_bytes.clone + 16;
    const int32_t disp = (int32_t)((uint8_t*)g_bytes.vtable - (lea + 7));
    memcpy(lea, "\x48\x8d\x0d", 3);
    memcpy(lea + 3, &disp, 4);
    if (argc > 1) {   // a build whose frame is laid out another way, or isn't known
        g_header = strtoll(argv[1], nullptr, 0);
        gateway_out_install();
        const bool off = !g_on && g_log.find("no presence updates of Cinder's own on this build") != std::string::npos;
        printf("%s header at %s: off, and said\n", off ? "PASS" : "FAIL", argv[1]);
        return !off;
    }
    the_holder();
    an_older_answer();
    one_that_discord_refuses();
    the_hook();
    printf("%d/%d passed\n", total - fails, total);
    return fails != 0;
}
