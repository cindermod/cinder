// Instant delivery of injected gateway events (core/vpcore.cpp ws_next_hook, on_message_hook and the waker), run as it is
// against a pretend gateway task: its select (gateway_ws_next) says Pending while the pretend Discord is silent, and the
// task only polls again when its waker was called. What Phoenix's functions take and give is as on Linux 2.0.101989.
#include <windows.h>
#include "core/seh.h"
#include "core/gateway.h"
#include "core/log.h"
#include <atomic>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

static int bad = 0, total = 0;
static void check(const char* name, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", name); bad += !ok; total++; }

static std::string g_logged;
static std::mutex g_logged_mu;
void vp_log(const char* f, ...) {
    char b[512];
    va_list a;
    va_start(a, f);
    vsnprintf(b, sizeof b, f, a);
    va_end(a);
    std::lock_guard<std::mutex> lk(g_logged_mu);
    g_logged = b;
}
static thread_local bool g_injecting = false;
void cinder_gateway_set_injecting(bool on) { g_injecting = on; }
const std::string* cinder_gateway_keep(std::string f) {
    static std::deque<std::string> kept;
    kept.push_back(std::move(f));
    return &kept.back();
}
std::string cinder_gateway_event_name(const uint8_t*, size_t) { return "TEST"; }
static std::atomic<unsigned> g_n_on_message{0};
static bool g_waits = false;   // a presence of Cinder's own
static int g_over = 0;
bool cinder_js_presence_waits() { return g_waits; }
void cinder_js_gateway_over() { g_over++; }

#include "instant.inc"

// tokio's waker as Phoenix's code has it: clone counts a reference and gives {its vtable, the same data} in rax:rdx.
struct Raw { const void* vt; void* data; };
struct Task { std::atomic<int> refs{1}, wakes{0}; };
extern void* const kWaker[4];
extern void* const kOther[4];
static Raw clone_task(void* t) { ((Task*)t)->refs++; return {kWaker, t}; }
static Raw clone_other(void* t) { ((Task*)t)->refs++; return {t, (void*)kOther}; }
static void wake(void*) { check("wake() by value is never used", false); }
static void wake_by_ref_task(void* t) { ((Task*)t)->wakes++; }
static void drop_task(void* t) { ((Task*)t)->refs--; }
void* const kWaker[4] = {(void*)clone_task, (void*)wake, (void*)wake_by_ref_task, (void*)drop_task};
void* const kOther[4] = {(void*)clone_other, (void*)wake, (void*)wake_by_ref_task, (void*)drop_task};

constexpr int64_t kText = 2, kTag = 27;
struct Stream { std::deque<std::string> waiting; int64_t ends = 0; };   // what the pretend Discord has sent
static std::vector<std::string> g_decoded, g_real;

static void* next_message(void* out, void* stream, void*) {
    int64_t* q = (int64_t*)out;
    auto& w = ((Stream*)stream)->waiting;
    if (const int64_t end = ((Stream*)stream)->ends) { q[0] = kTag; q[1] = end; return out; }
    if (w.empty()) { q[0] = -2; return out; }
    static std::deque<std::string> kept;
    kept.push_back(std::move(w.front()));
    w.pop_front();
    q[0] = kTag; q[1] = 3; q[2] = 1; q[3] = (int64_t)kept.back().data(); q[4] = (int64_t)kept.back().size();
    return out;
}
static void* decode_text(void* out, void*, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6) {
    if (a5 != 0x55 || a6 != 0x66 || !g_injecting) check("decoded with the message's own arguments, as our own", false);
    g_decoded.emplace_back((const char*)p, n);
    *(int64_t*)out = -1;
    return out;
}
static void* real_message(void* out, void*, void* p, size_t n, uint64_t, uint64_t, uint64_t, uint64_t) {
    g_real.emplace_back((const char*)p, n);
    *(int64_t*)out = -1;
    return out;
}

// The task: polls its select until it says Pending. How many messages it had, and whether what came was as it should be.
extern "C" __attribute__((noinline, noclone)) int pretend_poll(Stream* s, void** cx) {
    int n = 0;
    for (;; n++) {
        alignas(16) int64_t q[21];
        memset(q, 0xcc, sizeof q);
        ws_next_hook(q, s, cx);
        if (q[0] == -2) return n;
        if (q[0] == kTag && (q[1] == -1 || q[1] == -2)) return -1;
        if (q[0] != kTag || q[1] != 3) { check("Ready(Message(Binary))", false); return n; }
        if (q[4] == 0) check("the empty message is one that nobody frees", q[2] == 0 && q[3] != 0);
        int64_t out[4] = {};
        on_message_hook(out, (void*)0x44, (void*)q[3], (size_t)q[4], 0x55, 0x66, 0, 0);
        if (out[0] != -1) check("on_message says None", false);
    }
}
// Another select of the program with the same function.
static uint8_t g_far[0x40000];

struct Context {
    Task task;
    void* waker[2];
    void* cx[1];
    explicit Context(void* const* vt = kWaker) { waker[0] = (void*)vt; waker[1] = &task; cx[0] = waker; }
};
extern "C" char __executable_start, end;

int main() {
    g_exe_lo = (uint8_t*)&__executable_start; g_exe_hi = (uint8_t*)&end;
    g_ws_next_orig = next_message; g_on_message_orig = real_message; g_decode_text = decode_text;
    g_gw_poll = (uint8_t*)&pretend_poll;
    g_ws_message = kTag;

    auto a = std::make_unique<Context>();   // (on the heap, outside the program)
    Stream discord;
    check("a silent Discord: nothing comes", pretend_poll(&discord, a->cx) == 0);
    check("the task's waker is kept, with a reference of its own", a->task.refs == 2 && a->task.wakes == 0);
    pretend_poll(&discord, a->cx);
    check("... one, however often it polls", a->task.refs == 2);

    gateway_inject("one");
    check("an injected event wakes the task", a->task.wakes == 1 && g_decoded.empty());
    check("... which has it at its next poll, with nothing from Discord", pretend_poll(&discord, a->cx) == 1 && g_decoded == std::vector<std::string>{"one"} && g_real.empty());
    check("... once", pretend_poll(&discord, a->cx) == 0 && g_decoded.size() == 1);

    g_decoded.clear();
    gateway_inject("two");
    gateway_inject("three");
    discord.waiting = {"real"};
    pretend_poll(&discord, a->cx);
    check("with a message of Discord's: injected ones first, all of them, no empty message", g_decoded == std::vector<std::string>{"two", "three"} && g_real == std::vector<std::string>{"real"});

    // the empty message is on its way: no second one until it arrived
    gateway_inject("four");
    int64_t q[21] = {};
    g_gw_poll = (uint8_t*)&main;
    ws_next_hook(q, &discord, a->cx);
    const bool first = q[0] == kTag;
    ws_next_hook(q, &discord, a->cx);
    check("one empty message at a time", first && q[0] == -2);
    g_gw_poll = (uint8_t*)&pretend_poll;
    int64_t out[4] = {};
    on_message_hook(out, nullptr, (void*)kEmptyMessage, 0, 0x55, 0x66, 0, 0);
    check("... and the next one after it", g_decoded.back() == "four" && !g_empty_sent);

    // a heartbeat is only asked for while a presence waits for it
    g_decoded.clear();
    gateway_inject(kAskHeartbeat);
    gateway_inject("five");
    pretend_poll(&discord, a->cx);
    check("no heartbeat for a presence that isn't there any more", g_decoded == std::vector<std::string>{"five"});
    g_waits = true;
    gateway_inject(kAskHeartbeat);
    pretend_poll(&discord, a->cx);
    check("... one while it waits", g_decoded.back() == kAskHeartbeat && g_over == 0);
    g_decoded.clear();
    gateway_inject(kAskHeartbeat);
    gateway_inject(kAskHeartbeat);
    pretend_poll(&discord, a->cx);
    check("... not a second one while Discord says nothing: Phoenix has to notice a dead connection", g_decoded.empty());
    discord.waiting = {"ack"};
    pretend_poll(&discord, a->cx);
    check("... but as soon as it does, one", g_decoded == std::vector<std::string>{kAskHeartbeat});
    discord.waiting = {"ack"};
    pretend_poll(&discord, a->cx);
    check("... and no more", g_decoded.size() == 1);
    g_waits = false;
    for (int64_t end : {-1, -2}) {   // the socket's error, its end
        discord.ends = end;
        const int before = g_over;
        check("the connection ends: said, and handed on", pretend_poll(&discord, a->cx) == -1 && g_over == before + 1);
    }
    discord.ends = 0;

    // many, from several threads, while the task runs
    g_decoded.clear();
    constexpr int kThreads = 4, kEach = 2000;
    std::atomic<int> running{kThreads};
    std::vector<std::thread> ts;
    for (int t = 0; t < kThreads; t++) ts.emplace_back([t, &running] {
        for (int i = 0; i < kEach; i++) gateway_inject(std::to_string(t) + ":" + std::to_string(i));
        running--;
    });
    int seen = a->task.wakes;
    for (bool last = false; !last;) {
        last = running == 0;
        const int w = a->task.wakes;
        if (w != seen || last) { seen = w; pretend_poll(&discord, a->cx); }
    }
    for (std::thread& t : ts) t.join();
    std::vector<int> at(kThreads, 0);
    bool order = g_decoded.size() == (size_t)kThreads * kEach;
    for (const std::string& f : g_decoded) { int t = f[0] - '0'; order = order && f.substr(2) == std::to_string(at[t]++); }
    check("8000 from four threads: each once, in its thread's order, woken only", order);

    // the connection comes back as another task; what was injected in between arrives there
    gateway_inject("between");
    auto b = std::make_unique<Context>();
    g_decoded.clear();
    check("after a reconnect the new task has it", pretend_poll(&discord, b->cx) == 1 && g_decoded == std::vector<std::string>{"between"});
    check("... the old task is let go, the new one kept", a->task.refs == 1 && b->task.refs == 2);
    a.reset();
    const int before = b->task.wakes;
    gateway_inject("later");
    check("... and woken", b->task.wakes == before + 1);
    pretend_poll(&discord, b->cx);

    // an empty message that never arrived (the connection ended with it): another one after 5 s
    gateway_inject("lost");
    g_empty_sent = true; g_empty_at = GetTickCount64();
    check("an empty message that got lost: none for a while", pretend_poll(&discord, b->cx) == 0);
    g_empty_at = GetTickCount64() - 6000;
    check("... then a new one", pretend_poll(&discord, b->cx) == 1 && g_decoded.back() == "lost");

    // not the gateway's select
    gateway_inject("elsewhere");
    g_gw_poll = g_far;
    g_decoded.clear();
    check("another caller's select is left alone", pretend_poll(&discord, b->cx) == 0 && g_decoded.empty());
    g_gw_poll = (uint8_t*)&pretend_poll;
    pretend_poll(&discord, b->cx);

    // a waker of another kind: never called, and said
    Context other(kOther);
    pretend_poll(&discord, other.cx);
    pretend_poll(&discord, other.cx);
    check("a waker that isn't tokio's is asked once and not used", other.task.refs == 2 && g_logged.find("instant delivery off") != std::string::npos);
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
