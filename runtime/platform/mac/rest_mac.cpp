// Cinder's own REST requests on macOS/arm64: the counterpart of core/rest.cpp (read that first;
// the design is the same: capture Phoenix's client and tokio handle on its first REST poll, then
// a Cinder worker thread enters the runtime and drives rest_request futures with its own waker).
// What differs on arm64 (mac-2.0.101652, see patcher/mac_symbols.py):
//   - Handle::try_current() returns Result<Handle, TryCurrentError> (16 bytes) through x8, not in
//     x0:x1: {tag 0/1, Arc} or {2, kind}. Handle::enter(&Handle) writes its 24-byte guard through
//     x8. Both are called with cinder_call_sret.
//   - rest_request returns Pin<Box<dyn Future>> in x0:x1; x0 is the future.
//   - A RawWaker {data, vtable} is returned in x0:x1, so the waker's clone is a plain C function.
//   - No SEH: calls into Phoenix run under mac_guarded (platform/mac/guard_mac.cpp), and reads of
//     Phoenix's memory on its threads use mac_safe_read.
// RequestOpts (0x2a0 bytes) has the Windows layout and defaults: checked against the typing
// route's inline initialisation on mac-2.0.101652.
#include "core/platform.h"
#include "core/js.h"
#include "core/rest.h"
#include "core/symbols.h"
#include "platform/mac/guard_mac.h"
#include <pthread.h>
#include <unistd.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>

#include "core/log.h"
#include "core/log_clean.h"
void cinder_rest_poll_raw(int64_t* out, uint8_t* future, void* cx);   // platform/mac/http_mac.cpp
const void* cinder_bytes_static_vtable();
uint32_t cinder_rest_future_size();
bool cinder_rest_hooks_on();
void cinder_rest_future_drop_raw(uint8_t* future);
extern "C" void cinder_call_sret(void* fn, void* out, const uint8_t* a0, size_t a1);   // gateway_mac.cpp

namespace {
struct Handle { uint64_t tag; void* arc; };   // tokio runtime::Handle (tag 0/1 = flavour, 2 = none)

using RestRequest = uint8_t* (*)(void* client, void* method, const char* path, size_t len, void* json, void* opts);
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);

void* g_try_current = nullptr;   // try_current(out x8)
void* g_enter = nullptr;         // enter(&Handle x0, guard out x8)
RestRequest g_request = nullptr;
Dealloc g_dealloc = nullptr;
uint32_t g_future_size = 0;
bool g_get_only = false;         // CINDER_REST_GET_ONLY=1: Cinder's own requests are GET only (testing)

std::atomic<bool> g_ready{false};
std::atomic<bool> g_broken{false};
Handle g_handle = {2, nullptr};
std::atomic<void*> g_client{nullptr};
std::mutex g_capture_mu;

struct Job {
    int method;
    std::string path, body;
    RestDone done;
    std::string content_type;   // "" for JSON; read by Phoenix while the request runs
    uint64_t may_change = 0, asked_ms = 0;
};
std::mutex g_mu;
std::condition_variable g_cv;
std::deque<Job> g_jobs;
bool g_worker = false;

// ---- Waker: wake() sets a flag the worker waits on. data == vtable, so the RawWaker reads the
// same in either field order.
std::mutex g_wake_mu;
std::condition_variable g_wake_cv;
bool g_woken = false;

struct RawWakerC { const void* a; const void* b; };
void* g_vtable[4] = {};
RawWakerC waker_clone(const void*) { return {g_vtable, g_vtable}; }
void wake(const void*) {
    std::lock_guard<std::mutex> lk(g_wake_mu);
    g_woken = true;
    g_wake_cv.notify_all();
}
void drop_waker(const void*) {}
void* g_waker[2] = {};
void* g_cx[4] = {};   // Context {waker, local_waker, ext: None}

void make_waker() {
    g_vtable[0] = (void*)&waker_clone;
    g_vtable[1] = (void*)&wake;
    g_vtable[2] = (void*)&wake;
    g_vtable[3] = (void*)&drop_waker;
    g_waker[0] = g_vtable;
    g_waker[1] = g_vtable;
    g_cx[0] = g_waker;
    g_cx[1] = g_waker;
}

// ---- RequestOpts (0x2a0 bytes), defaults as Phoenix's own routes write them inline.
constexpr size_t kOptsSize = 0x2a0;
const char kJson[] = "application/json";

void default_opts(uint8_t* o) {
    memset(o, 0, kOptsSize);
    auto q = [o](size_t off, int64_t v) { memcpy(o + off, &v, 8); };
    auto d = [o](size_t off, int32_t v) { memcpy(o + off, &v, 4); };
    q(0x000, 2);
    q(0x0b0, -1);
    q(0x0d0, 0); q(0x0d8, 8); q(0x0e0, 0);
    q(0x0e8, 0); q(0x0f0, 8); q(0x0f8, 0);
    q(0x100, -1);
    q(0x148, -1);
    q(0x160, -1);
    q(0x178, -1);
    q(0x1b0, -1);
    q(0x1e0, -1);
    q(0x1f8, -1);
    d(0x218, -1); d(0x228, -1); d(0x238, -1);
}

bool set_body(uint8_t* o, const std::string& body, const std::string& content_type) {
    const void* vt = cinder_bytes_static_vtable();
    if (!vt) return false;
    auto q = [o](size_t off, uint64_t v) { memcpy(o + off, &v, 8); };
    // The content type is a String {cap 0 (never freed), ptr, len}: our static text, or the job's
    // own (it outlives the request).
    q(0x178, 0);
    if (content_type.empty()) {
        q(0x180, (uint64_t)kJson);
        q(0x188, sizeof kJson - 1);
    } else {
        q(0x180, (uint64_t)content_type.data());
        q(0x188, content_type.size());
    }
    q(0x190, (uint64_t)vt);
    q(0x198, (uint64_t)body.data());
    q(0x1a0, body.size());
    q(0x1a8, 0);
    return true;
}

void log_fault(const char* what) {
    int exc;
    unsigned long long pc, addr;
    mac_guard_last_fault(&exc, &pc, &addr);
    const unsigned long long lo = (unsigned long long)cinder_exe_base(), hi = (unsigned long long)cinder_exe_end();
    char at[32] = "outside Discord's program";
    if (lo && pc >= lo && pc < hi) snprintf(at, sizeof at, "at +%#llx", pc - lo);
    vp_log("rest: %s faulted (exception %d %s, %s), REST off", what, exc, at, addr < 0x10000 ? "near address 0" : "elsewhere");
}

// Err payload of an API error (variant 1): i64 code at +0x10, message String {cap, ptr, len} at
// +0x18, HTTP status u16 at +0x78 (Windows layout; every read is checked, see run()).
struct ApiErr { int status; int64_t code; char msg[256]; };
bool read_api_err(const int64_t* out, ApiErr* e) {
    if (out[1] != 1) return false;
    int status = *(const uint16_t*)((const uint8_t*)out + 0x78);
    size_t len = (size_t)out[5];
    if (status < 400 || status > 599 || len > 4096) return false;
    size_t n = len < sizeof e->msg - 1 ? len : sizeof e->msg - 1;
    if (!mac_safe_read(e->msg, (const void*)out[4], n)) return false;
    e->msg[n] = 0;
    e->status = status;
    e->code = out[2];
    return true;
}

std::string json_str(const char* s) {
    std::string o = "\"";
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
        else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
        else o += (char)c;
    }
    return o + "\"";
}

void finish(Job& j, int status, std::string body, std::string error) {
    if (j.done) j.done(status, std::move(body), std::move(error));
}
bool finished(Job& j, int status, std::string body, std::string error) {
    finish(j, status, std::move(body), std::move(error));
    return true;
}

// False: nothing was done, as an account began to sign in just now.
bool run(Job& j) {
    if (g_broken) return finished(j, 0, {}, "REST is off after an earlier failure");
    if (!g_client.load()) return finished(j, 0, {}, "Phoenix has not sent a request yet");
    if (g_get_only && j.method != 1) return finished(j, 0, {}, "only GET is allowed (CINDER_REST_GET_ONLY)");
    uint8_t method[24] = {};
    method[0] = (uint8_t)j.method;
    uint8_t* opts = (uint8_t*)malloc(kOptsSize);
    if (!opts) return finished(j, 0, {}, "out of memory");
    default_opts(opts);
    if (!j.body.empty() && !set_body(opts, j.body, j.content_type)) {
        free(opts);
        return finished(j, 0, {}, "no body support");
    }
    // What the request reads the client through (rest_request's &Client): it keeps this address, and reads it at every poll
    // and try. So each request has its own, which rest_capture doesn't change, and it lives as long as the request: that is
    // polled and freed here, and one that faulted is never touched again.
    void* client;
    ChangeTurn turn;
    {
        std::lock_guard<std::mutex> lk(g_capture_mu);
        client = g_client.load();
        turn = rest_turn(j, plat::now_ms());   // (it waited, and the accounts may have changed meanwhile)
    }
    if (turn != ChangeTurn::go) {
        free(opts);
        if (turn == ChangeTurn::wait) return false;
        return finished(j, 0, {}, kRestHeld);
    }
    uint8_t* fut = nullptr;
    if (!mac_guarded([&] { fut = g_request(&client, method, j.path.data(), j.path.size(), nullptr, opts); }) || !fut) {
        g_broken = true;
        log_fault("rest_request");
        return finished(j, 0, {}, "request failed");   // opts leaked on purpose: the future may hold it
    }
    int64_t out[0x12] = {};
    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    bool ok = true;
    for (;;) {
        {
            std::lock_guard<std::mutex> lk(g_wake_mu);
            g_woken = false;
        }
        if (!mac_guarded([&] { cinder_rest_poll_raw(out, fut, g_cx); })) { ok = false; break; }
        if (out[0] != -2) break;
        std::unique_lock<std::mutex> lk(g_wake_mu);
        if (!g_wake_cv.wait_until(lk, deadline, [] { return g_woken; })) break;
    }
    int status = 0;
    std::string body, error, detail;   // detail: numbers for the log. Never the message, which can be about a person
    if (!ok) {
        g_broken = true;
        error = "request faulted";
        log_fault("poll");
    } else if (out[0] == -2) {
        error = "timed out";
    } else if (out[0] == -1) {
        ApiErr e{};
        if (read_api_err(out, &e)) {
            status = e.status;
            body = "{\"code\":" + std::to_string(e.code) + ",\"message\":" + json_str(e.msg) + "}";
            error = "HTTP " + std::to_string(status);
            detail = ", Discord's code " + std::to_string(e.code);
        } else {
            // network error, rate limit, ...: not decoded, so the log has which kind of error it was. Only a small number:
            // what else is in there may be an address, and logs get shared.
            error = "request failed";
            detail = (uint64_t)out[1] < 256 ? ", kind " + std::to_string(out[1]) : std::string(", kind unknown");
        }
    } else {
        status = *(uint16_t*)((uint8_t*)out + 0x60);
        uint64_t* b = (uint64_t*)((uint8_t*)out + 0x68);
        size_t len = (size_t)b[2];
        if (status < 100 || status > 599 || len > (256u << 20)) {
            error = "unreadable response";   // layout differs from the one checked: leave it alone
            status = 0;
        } else {
            body.resize(len);
            if (!mac_safe_read(body.data(), (const void*)b[1], len)) {
                body.clear();
                error = "unreadable response";
            } else if (!mac_guarded([&] { ((BytesDrop)((void**)b[0])[4])((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]); })) {
                g_broken = true;
                log_fault("body drop");
            }
        }
        // The response's HeaderMap (out+0x00..0x60) is not freed: a small leak per request.
    }
    if (ok && !g_broken && !mac_guarded([&] { cinder_rest_future_drop_raw(fut); g_dealloc(fut, g_future_size, 8); })) {
        g_broken = true;
        log_fault("freeing a request");
    }
    if (ok && !g_broken) free(opts);   // after the future: it borrowed opts
    vp_log("rest: method %d %s -> %d, %zu bytes%s%s%s", j.method, cinder_log_route(j.path).c_str(), status, body.size(),
           error.empty() ? "" : ", ", error.c_str(), detail.c_str());
    return finished(j, status, std::move(body), std::move(error));
}

void worker() {
    pthread_setname_np("cinder-rest");
    bool guarded = mac_guard_thread();
    while (!g_client.load()) usleep(200 * 1000);
    mac_guard_log_handlers();
    if (!guarded) vp_log("rest: no fault guard on the REST thread");
    uint8_t guard[24] = {};
    if (!mac_guarded([&] { cinder_call_sret(g_enter, guard, (const uint8_t*)&g_handle, 0); })) {
        g_broken = true;
        log_fault("entering Phoenix's runtime");
    } else {
        vp_log("rest: ready%s", g_get_only ? " (GET only)" : "");
    }
    for (;;) {
        Job j;
        {
            std::unique_lock<std::mutex> lk(g_mu);
            size_t i;
            while (g_cv.wait(lk, [] { return !g_jobs.empty(); }), (i = rest_next(g_jobs, plat::now_ms())) == g_jobs.size())
                g_cv.wait_for(lk, std::chrono::milliseconds(50));   // all of them wait for a login
            j = std::move(g_jobs[i]);
            g_jobs.erase(g_jobs.begin() + (std::ptrdiff_t)i);
        }
        if (run(j)) continue;
        std::lock_guard<std::mutex> lk(g_mu);
        g_jobs.push_front(std::move(j));
    }
}

void* read_client(const uint8_t* future) {
    void* slot = nullptr;
    void* inner = nullptr;
    if (!mac_safe_read(&slot, future + 0x18, sizeof slot) || !slot) return nullptr;
    if (!mac_safe_read(&inner, slot, sizeof inner)) return nullptr;
    return inner;
}
}  // namespace

// From http_mac.cpp's poll hook, on a Phoenix tokio worker (see core/rest.cpp).
void rest_capture(const uint8_t* future) {
    if (!g_ready) return;
    const uint64_t accounts = cinder_js_accounts_epoch();
    void* inner = read_client(future);
    if (!inner) return;
    std::lock_guard<std::mutex> lk(g_capture_mu);   // the client and what is known about it change together (run)
    if (inner == g_client.load()) return cinder_js_rest_client_seen(accounts, inner);
    if (g_handle.tag == 2) {
        Handle h = {2, nullptr};
        cinder_call_sret(g_try_current, &h, nullptr, 0);
        if (h.tag > 1) { vp_log("rest: no tokio runtime on Phoenix's REST thread (tag %llu)", (unsigned long long)h.tag); return; }
        g_handle = h;   // a clone: that reference is ours to keep
    }
    __atomic_fetch_add((int64_t*)inner, 1, __ATOMIC_RELAXED);   // ArcInner strong count; never released
    void* was = g_client.exchange(inner);
    vp_log("rest: %s Phoenix's REST client", was ? "switched to another" : "captured");
    cinder_js_rest_client_seen(accounts, inner);
}

void rest_mac_install() {
    g_try_current = cinder_symbol("tokio_try_current");
    g_enter = cinder_symbol("tokio_enter");
    g_request = (RestRequest)cinder_symbol("rest_request");
    g_dealloc = (Dealloc)cinder_symbol("rust_dealloc");
    g_future_size = cinder_rest_future_size();
    if (!g_try_current || !g_enter || !g_request || !g_dealloc || !g_future_size || !cinder_rest_hooks_on() ||
        !cinder_bytes_static_vtable()) {
        vp_log("rest: symbols missing, RestAPI off");
        return;
    }
    const char* get_only = getenv("CINDER_REST_GET_ONLY");
    g_get_only = get_only && *get_only && *get_only != '0';
    make_waker();
    g_ready = true;
}

// Plain API paths only (see core/rest.cpp).
bool path_ok(const std::string& p) {
    if (p.size() < 2 || p.size() > 2048 || p[0] != '/' || p[1] == '/') return false;
    if (p.find("..") != std::string::npos) return false;
    static const char* extra = "-._~/@%?=&+,:;!*'()[]";
    for (unsigned char c : p)
        if (!isalnum(c) && !strchr(extra, c)) return false;
    return true;
}

void cinder_rest(int method, const std::string& path, const std::string& body, RestDone done,
                 const std::string& content_type, uint64_t may_change) {
    if (!g_ready || !path_ok(path)) {
        if (done) done(0, {}, g_ready ? "bad path" : "RestAPI is not available");
        return;
    }
    if (!rest_content_type_ok(content_type) || body.size() > kRestMaxBody) {
        if (done) done(0, {}, "bad content type or body too large");
        return;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_worker) {
        g_worker = true;
        plat::start_thread(8 << 20, worker);   // rest_request alone takes 0x3140 bytes of stack
    }
    if (g_jobs.size() >= 64) {
        if (done) done(0, {}, "too many requests queued");
        return;
    }
    g_jobs.push_back({method, path, body, std::move(done), content_type, may_change, plat::now_ms()});
    g_cv.notify_one();
}
