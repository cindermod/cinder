// core/rest.cpp with stand-ins for Phoenix: which REST client a request of Cinder's reads, from its start to its end, when
// Phoenix's own requests come with another one meanwhile. And that a change is refused when that came first. No network.
// Run from runtime/: test\rest_test.cmd
#include "core/connections.h"   // (first: windows.h has a min of its own)
#include "core/rest.cpp"

static int total, bad;
static void check(const char* name, bool ok) { total++; if (!ok) bad++; printf("%s  %s\n", ok ? "ok  " : "FAIL", name); }

// ---- the rest of Cinder
static Connections g_who;
static uint64_t g_now = 1000;
void vp_log(const char*, ...) {}
ChangeTurn cinder_js_change_turn(uint64_t number) {
    const Connections::Turn turn = g_who.turn(number, g_now);
    return turn == Connections::Turn::go ? ChangeTurn::go : turn == Connections::Turn::wait ? ChangeTurn::wait : ChangeTurn::refused;
}
namespace plat { uint64_t now_ms() { return g_now; } }
uint64_t cinder_js_accounts_epoch() { return g_who.epoch(); }
void cinder_js_rest_client_seen(uint64_t since, const void* client) { g_who.client_seen(since, client, g_now); }
const void* cinder_bytes_static_vtable() { static int v; return &v; }
bool cinder_rest_hooks_on() { return true; }
uint32_t cinder_rest_future_size() { return 64; }
int64_t cinder_field(const char*, int64_t otherwise) { return otherwise; }

// ---- Phoenix. A client is its ArcInner: the count first, then something to know it by.
struct Client { int64_t count = 1; int name; };
static Client g_a{1, 1}, g_b{1, 2};
static void phoenix_asks(Client* c) {   // a new request of Phoenix's own on its way (core/http.cpp hook_poll)
    void* slot = c;
    uint8_t future[64] = {};
    void** at = &slot;
    memcpy(future + 0x18, &at, sizeof at);
    rest_capture(future);
}
static void* const* g_kept = nullptr;   // as rest_request does: the address it was given, not what is there
static int g_started = 0, g_polls = 0, g_read[3], g_dropped = 0;
static void (*g_between)() = nullptr;
static uint8_t* fake_request(void* client, void*, const char*, size_t, void*, void*) {
    static uint8_t future[64];
    g_started++; g_polls = 0;
    g_kept = (void* const*)client;
    return future;
}
static int read_name() { return ((const Client*)*g_kept)->name; }
void* cinder_rest_poll_raw(int64_t* out, uint8_t*, void*) {
    g_read[g_polls++] = read_name();
    if (g_polls < 3) {   // Pending twice: the answer, and a second try
        if (g_between) g_between();
        SetEvent(g_wake);
        out[0] = -2;
        return out;
    }
    static void* vtable[5] = {nullptr, nullptr, nullptr, nullptr, (void*)+[](void*, const uint8_t*, size_t) {}};
    memset(out, 0, 0x88);
    *(uint16_t*)((uint8_t*)out + 0x60) = 204;
    uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
    body[0] = (uint64_t)vtable; body[1] = (uint64_t)""; body[2] = 0;
    return out;
}
void cinder_rest_future_drop_raw(uint8_t*) { g_dropped = read_name(); }
static void fake_dealloc(void*, size_t, size_t) {}
static void fake_current(Handle* h) { h->tag = 0; }
static void* fake_enter(void* g, const Handle*) { return g; }
uint8_t* cinder_symbol(const char* n) {
    const std::string s = n;
    return s == "rest_request" ? (uint8_t*)&fake_request : s == "rust_dealloc" ? (uint8_t*)&fake_dealloc
         : s == "tokio_try_current" ? (uint8_t*)&fake_current : s == "tokio_enter" ? (uint8_t*)&fake_enter : nullptr;
}

static int g_status;
static std::string g_error;
static bool change(uint64_t number, uint64_t asked = 1000) {   // false: it has to wait
    Job j{4, "/channels/1", "", [](int status, std::string, std::string error) { g_status = status; g_error = error; }, "", number, asked};
    g_started = 0; g_read[0] = g_read[1] = g_read[2] = g_dropped = 0;
    g_status = -1; g_error.clear();
    return run(j);
}
static bool all_as(int name) { return g_read[0] == name && g_read[1] == name && g_read[2] == name && g_dropped == name; }

int main() {
    static const char login[] = "{\"op\":2,\"d\":{\"token\":\"x\"}}";
    auto ready = [](const char* id) { g_who.ready(std::string("{\"t\":\"READY\",\"s\":1,\"op\":0,\"d\":{\"user\":{\"id\":\"") + id + "\"},\"session_id\":\"s" + id + "\"}}"); };
    static int ws[2];
    rest_install();
    g_who.sent(ws, 2, login, sizeof login - 1, g_now);
    ready("100000000000000001");
    phoenix_asks(&g_a);
    check("ready, with the first client", g_ready && g_client.load() == &g_a && g_a.count == 2);
    uint64_t number = g_who.may_ask(g_now);
    change(number);
    check("a change goes out", g_status == 204 && g_started == 1 && all_as(1));

    // The change is on its way, and Phoenix asks for something with another client: the change stays with its own.
    g_between = [] { phoenix_asks(&g_b); };
    change(number);
    check("another client comes while it waits: every poll, and the end, still with the first", g_status == 204 && all_as(1));
    g_between = nullptr;
    check("... and that one is taken for what comes next", g_client.load() == &g_b);

    // Nobody signed in for that client (a second account before its login).
    change(number);
    check("a change that waited meanwhile isn't sent", g_started == 0 && g_error == kRestHeld);
    check("... nor is a new one", g_who.may_ask(g_now) == 0);
    phoenix_asks(&g_a);
    change(number);
    check("the first client is back: sent, with that one", g_status == 204 && all_as(1));

    // An account signs in, and nobody knows yet whose login it is.
    g_who.sent(ws + 1, 2, login, sizeof login - 1, g_now);
    check("a login without its READY: a change waits, and nothing was sent or refused", !change(number, g_now) && g_started == 0 && g_status == -1);
    std::deque<Job> jobs;
    jobs.push_back({4, "/a", "", {}, "", number, g_now});
    jobs.push_back({1, "/b", "", {}, "", 0, g_now});
    check("... reading goes before it", rest_next(jobs, g_now) == 1);
    jobs.pop_back();
    check("... alone: nothing to do now", rest_next(jobs, g_now) == 1);
    check("... at most ten seconds, then it is refused", rest_next(jobs, g_now + kSignInWaitMs) == 0 && change(number, g_now - kSignInWaitMs) && g_started == 0 && g_error == kRestHeld);
    ready("100000000000000001");
    check("it was the same account: sent", change(number, g_now) && g_started == 1 && g_status == 204);
    g_who.sent(ws, 2, login, sizeof login - 1, g_now);
    check("another login: it waits", !change(number, g_now));
    ready("100000000000000002");
    phoenix_asks(&g_a);
    check("it was a second account: refused, whichever client", change(number, g_now) && g_started == 0 && g_error == kRestHeld);
    change(0);
    check("reading goes on", g_started == 1 && g_status == 204);
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
