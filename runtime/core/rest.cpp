#if !defined(_M_ARM64)   // Windows ARM64: platform/win_arm64/rest_arm64.cpp
// Cinder's own REST requests (Vencord's RestAPI), sent through Phoenix's own HTTP client so they
// carry Phoenix's headers, TLS, rate-limit gate, captcha handling and retries. No token is read.
// See docs/rest-client-research.md.
//
//   - rest_capture (from http.cpp's poll hook, on a Phoenix tokio worker): keeps a reference to
//     the account's REST client (future+0x18 points at an Arc<ClientInner> slot) and to the tokio
//     runtime handle (Handle::try_current).
//   - A Cinder worker thread enters that runtime once (Handle::enter), then for each request calls
//     rest_request(&client, &method, path, opts) and polls the future with its own waker until it
//     is ready. Polls go through the unhooked poll, so plugin HTTP handlers never see these.
//   - Nothing here runs on a Phoenix thread except the capture, and nothing blocks one.
//   - Linux builds have no rest_request, Handle::enter or Handle::try_current to call (inlined into
//     their callers): platform/linux/rest_request.h builds the future and reads the handle, and
//     tokio_enter is try_set_current, which enter() wraps.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include "core/js.h"
#include "core/request_opts.h"
#include "core/guarded.h"
#include "core/rest.h"
#include "core/rest_sent.h"
#include "core/http_url.h"
#include "core/platform.h"
#include "core/symbols.h"
#include "core/thread_name.h"
#include "core/log.h"
#include "core/log_clean.h"
#ifdef __linux__
#include "platform/linux/rest_request.h"
#endif
void* cinder_rest_poll_raw(int64_t* out, uint8_t* future, void* cx);
const void* cinder_bytes_static_vtable();
uint32_t cinder_rest_future_size();
bool cinder_rest_hooks_on();
void cinder_rest_future_drop_raw(uint8_t* future);   // rest_future_drop is hooked by http.cpp
void* cinder_bytes_drop_checked(const uint64_t* b);   // core/http.cpp: null unless it is Phoenix's code

namespace {
#ifdef __linux__
using linux_rest::Handle;
#else
struct Handle { uint64_t tag; void* arc; };   // tokio runtime::Handle (tag 0/1 = flavour, 2 = none)
#endif

using TryCurrent = Handle* (*)(Handle* out);
using Enter = void* (*)(void* guard /*24 bytes*/, const Handle* h);
using RestRequest = uint8_t* (*)(void* client, void* method, const char* path, size_t len, void* json, void* opts);
using FutureDrop = void (*)(uint8_t* future);
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);

TryCurrent g_try_current = nullptr;
Enter g_enter = nullptr;
RestRequest g_request = nullptr;
FutureDrop g_future_drop = nullptr;
Dealloc g_dealloc = nullptr;
uint32_t g_future_size = 0;
#ifdef __linux__
int64_t g_tokio_context = 0;              // tokio's thread-local Context, from the thread pointer

Handle* linux_try_current(Handle* out) {
    linux_rest::current_handle((const uint8_t*)__builtin_thread_pointer() + g_tokio_context, out);
    return out;
}

uint8_t* linux_request(void* client, void* method, const char* path, size_t len, void* /*json: none*/, void* opts) {
    return linux_rest::new_request(g_future_size, client, method, path, len, opts);
}
#endif

std::atomic<bool> g_ready{false};         // symbols found
std::atomic<bool> g_broken{false};        // a request faulted: no more requests this session
bool g_get_only = false;                  // CINDER_REST_GET_ONLY=1: Cinder's own requests are GET only (testing)
Handle g_handle = {2, nullptr};           // captured once, one strong ref kept forever
std::atomic<void*> g_client{nullptr};     // ArcInner<ClientInner>*, one strong ref kept forever
std::mutex g_capture_mu;

struct Job {
    int method;
    std::string path, body;
    RestDone done;
    std::string content_type;   // "" for JSON; read by Phoenix while the request runs
    uint64_t may_change = 0, asked_ms = 0;
};
// Never freed: a detached thread still waits on the condition variable when the process exits,
// and on Linux exit() runs static destructors; destroying a condition variable that has a waiter
// blocks forever on newer glibc (pthread_cond_destroy waits for its waiters).
struct JobQueue {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<Job> jobs;
    bool worker = false;
};
JobQueue& jobq() {
    static JobQueue* q = new JobQueue;
    return *q;
}
HANDLE g_wake = nullptr;   // set by the waker

// ---- Waker. Rust's RawWaker is {data, vtable} returned in rax:rdx by clone; using the vtable
// address as the data pointer makes both orders read the same. The waker lives forever, so
// clones tokio keeps only cause spurious wake-ups.
void wake(void*) { SetEvent(g_wake); }
void drop_waker(void*) {}
void* g_vtable[4] = {};
void* g_waker[2] = {};
void* g_cx[3] = {};
#ifdef __linux__
struct RawWaker { void *a, *b; };   // 16 bytes: SysV returns it in rax:rdx, as Rust does
RawWaker g_clone(void* data) { return {data, data}; }
#else
uint8_t* g_clone = nullptr;   // mov rax, rcx; mov rdx, rcx; ret
#endif

bool make_waker() {
#ifndef __linux__
    g_clone = (uint8_t*)VirtualAlloc(nullptr, 64, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!g_clone) return false;
    static const uint8_t code[] = {0x48, 0x89, 0xC8, 0x48, 0x89, 0xCA, 0xC3};
    memcpy(g_clone, code, sizeof code);
    DWORD old;
    VirtualProtect(g_clone, 64, PAGE_EXECUTE_READ, &old);
    FlushInstructionCache(GetCurrentProcess(), g_clone, 64);
#endif
    g_vtable[0] = (void*)g_clone;
    g_vtable[1] = (void*)&wake;
    g_vtable[2] = (void*)&wake;
    g_vtable[3] = (void*)&drop_waker;
    g_waker[0] = g_vtable;   // {vtable, data} (rustc's field order; data == vtable anyway)
    g_waker[1] = g_vtable;
    g_cx[0] = g_waker;       // Context {waker, local_waker, ext}
    g_cx[1] = g_waker;
    g_cx[2] = nullptr;
    return true;
}

// ---- RequestOpts: the defaults for each size are in core/request_opts.h. The size comes from the map (field
// rest_opts_size, from the routes' copies).
size_t g_opts_size = 0;
const char kJson[] = "application/json";

void default_opts(uint8_t* o) { request_opts::defaults(o, g_opts_size); }

// Raw body: the branch encode_body takes for Phoenix's raw-JSON routes. The content type String
// {cap 0 (never freed), "application/json" or a multipart form's} at +0x178, Bytes at +0x190 over
// our buffer with bytes' STATIC_VTABLE (its clone and drop do nothing). Checked live with a
// multipart message send (one PNG file and payload_json).
bool set_body(uint8_t* o, const std::string& body, const std::string& content_type) {
    const void* vt = cinder_bytes_static_vtable();
    if (!vt) return false;
    auto q = [o](size_t off, uint64_t v) { memcpy(o + off, &v, 8); };
    // The content type is a String {cap 0 (never freed), ptr, len}: our static text, or the job's
    // own (send() keeps it, and the body, as long as Discord may read them).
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

// ---- Calls into Phoenix, each guarded: a Rust panic or fault must not take Discord down.
uint8_t* safe_request(void** client, void* method, const std::string& path, uint8_t* opts) {
    SEH_TRY {
        return g_request(client, method, path.data(), path.size(), nullptr, opts);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

bool safe_poll(int64_t* out, uint8_t* fut) {
    SEH_TRY {
        cinder_rest_poll_raw(out, fut, g_cx);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool safe_free(uint8_t* fut) {
    SEH_TRY {
        g_future_drop(fut);
        g_dealloc(fut, g_future_size, 8);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool safe_enter(void* guard) {
    SEH_TRY {
        g_enter(guard, &g_handle);
#ifdef __linux__
        int64_t depth;   // try_set_current: -1 when the thread's Context is gone (enter() panics)
        memcpy(&depth, guard, 8);
        return depth != -1;
#else
        return true;
#endif
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Err payload of an API error (variant 1, seen for 404s): i64 Discord error code at +0x10, message
// String {cap, ptr, len} at +0x18, HTTP status u16 at +0x78. Other variants (network, rate limit)
// are reported as status 0. The payload is not freed (no drop fn located yet): a small leak.
struct ApiErr { int status; int64_t code; char msg[256]; };
bool read_api_err(const int64_t* out, ApiErr* e) {
    SEH_TRY {
        if (out[1] != 1) return false;
        int status = *(const uint16_t*)((const uint8_t*)out + 0x78);
        size_t len = (size_t)out[5];
        if (status < 400 || status > 599 || len > 4096) return false;
        e->status = status;
        e->code = out[2];
        size_t n = len < sizeof e->msg - 1 ? len : sizeof e->msg - 1;
        memcpy(e->msg, (const void*)out[4], n);
        e->msg[n] = 0;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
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

void drop_body(BytesDrop drop, const uint64_t* b) {
    SEH_TRY { drop((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
}

constexpr size_t kMaxAnswer = size_t(256) << 20;
// The response's body, a Bytes {vtable, ptr, len, data}, copied and then freed with Phoenix's own drop.
// One that does not read as a Bytes is left alone: a small leak instead of a call to somewhere.
bool take_body(int64_t* out, std::string* body) {
    const uint64_t* b = (const uint64_t*)((const uint8_t*)out + 0x68);   // in run()'s own buffer
    BytesDrop drop = (BytesDrop)cinder_bytes_drop_checked(b);
    if (!drop || !guarded_string((const void*)b[1], (size_t)b[2], kMaxAnswer, body)) return false;
    drop_body(drop, b);
    return true;
}

void finish(Job& j, int status, std::string body, std::string error) {
    if (j.done) j.done(status, std::move(body), std::move(error));
}
bool finished(Job& j, int status, std::string body, std::string error) {
    finish(j, status, std::move(body), std::move(error));
    return true;
}

// False: nothing was done, as an account began to sign in just now.
bool send(Job& j) {
    if (g_broken) return finished(j, 0, {}, "REST is off after an earlier failure");
    if (!g_client.load()) return finished(j, 0, {}, "Phoenix has not sent a request yet");
    if (g_get_only && j.method != 1) return finished(j, 0, {}, "only GET is allowed (CINDER_REST_GET_ONLY)");
    uint8_t method[24] = {};
    method[0] = (uint8_t)j.method;
    uint8_t* opts = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, g_opts_size);
    if (!opts) return finished(j, 0, {}, "out of memory");
    default_opts(opts);
    auto sent = std::make_unique<RestSent>(RestSent{std::move(j.body), std::move(j.content_type)});
    if (!sent->body.empty() && !set_body(opts, sent->body, sent->content_type)) {
        HeapFree(GetProcessHeap(), 0, opts);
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
        HeapFree(GetProcessHeap(), 0, opts);
        if (turn == ChangeTurn::wait) {
            j.body = std::move(sent->body);
            j.content_type = std::move(sent->content_type);
            return false;
        }
        return finished(j, 0, {}, kRestHeld);
    }
    static RestSentKept& kept = *new RestSentKept;   // (the worker's only. Never freed, as the queue)
    uint8_t* fut = safe_request(&client, method, j.path, opts);
    if (!fut) {
        g_broken = true;
        kept.over(std::move(sent), 0, GetTickCount64());
        vp_log("rest: rest_request faulted, REST off");
        return finished(j, 0, {}, "request failed");
    }
    int64_t out[0x12] = {};
    ULONGLONG deadline = GetTickCount64() + 30000;
    bool ok = true;
    for (;;) {
        ResetEvent(g_wake);
        if (!safe_poll(out, fut)) { ok = false; break; }
        if (out[0] != -2) break;
        ULONGLONG now = GetTickCount64();
        if (now >= deadline) break;
        WaitForSingleObject(g_wake, (DWORD)(deadline - now));
    }
    int status = 0;
    std::string body, error, detail;   // detail: numbers for the log. Never the message, which can be about a person
    if (!ok) {
        g_broken = true;
        error = "request faulted";
        vp_log("rest: poll faulted, REST off");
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
        if (!take_body(out, &body)) error = "unreadable response";
        // The response's HeaderMap (out+0x00..0x60) is not freed yet: a small leak per request.
    }
    if (ok && !safe_free(fut)) { g_broken = true; vp_log("rest: freeing a request faulted, REST off"); }
    HeapFree(GetProcessHeap(), 0, opts);   // after the future: it borrowed opts
    kept.over(std::move(sent), status, GetTickCount64());
    vp_log("rest: method %d %s -> %d, %zu bytes%s%s%s", j.method, cinder_log_route(j.path).c_str(), status, body.size(),
           error.empty() ? "" : ", ", error.c_str(), detail.c_str());
    return finished(j, status, std::move(body), std::move(error));
}

bool run(Job& j) {
#ifdef __linux__
    // What the guards around Phoenix's functions don't see (core/seh.h stops a panic in those).
    try {
        return send(j);
    } catch (...) {
        cinder_exception_stopped(__builtin_return_address(0));
        g_broken = true;
        vp_log("rest: a request ended with an exception, REST off");
    }
    finish(j, 0, {}, "request failed");
    return true;
#else
    return send(j);
#endif
}

[[noreturn]] void serve() {
    for (;;) {
        Job j;
        {
            std::unique_lock<std::mutex> lk(jobq().mu);
            std::deque<Job>& jobs = jobq().jobs;
            size_t i;
            while (jobq().cv.wait(lk, [&] { return !jobs.empty(); }), (i = rest_next(jobs, plat::now_ms())) == jobs.size())
                jobq().cv.wait_for(lk, std::chrono::milliseconds(50));   // all of them wait for a login
            j = std::move(jobs[i]);
            jobs.erase(jobs.begin() + (std::ptrdiff_t)i);
        }
        if (run(j)) continue;
        std::lock_guard<std::mutex> lk(jobq().mu);
        jobq().jobs.push_front(std::move(j));
    }
}

DWORD WINAPI worker(LPVOID) {
    cinder_thread_name("cinder-rest");
    // Wait for the runtime handle (captured on Phoenix's first REST poll), then enter it for good.
    while (!g_client.load()) Sleep(200);
    uint8_t guard[24] = {};
    if (!safe_enter(guard)) {
        g_broken = true;
        vp_log("rest: entering Phoenix's runtime faulted, REST off");
    } else {
        vp_log("rest: ready%s", g_get_only ? " (GET only)" : "");
    }
    serve();
}

void* read_client(const uint8_t* future) {
    SEH_TRY {
        void* const* slot = *(void* const* const*)(future + 0x18);
        return slot ? *slot : nullptr;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

// One more strong reference to the client, when `inner` looks like an ArcInner {strong, weak, ..} in
// use. future+0x18 is not checked per build: on one where it is something else, adding to it would
// change memory that isn't ours.
bool take_client_ref(void* inner) {
    SEH_TRY {
        const uint64_t* n = (const uint64_t*)inner;
        constexpr uint64_t kMost = 1ull << 32;
        if (((uintptr_t)inner & 7) || n[0] == 0 || n[0] > kMost || n[1] == 0 || n[1] > kMost) return false;
        _InterlockedIncrement64((volatile LONG64*)inner);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void safe_try_current(Handle* h) {
    SEH_TRY { g_try_current(h); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { h->tag = 2; }
}
}  // namespace

void rest_capture(const uint8_t* future) {
    if (!g_ready) return;
    const uint64_t accounts = cinder_js_accounts_epoch();
    void* inner = read_client(future);
    if (!inner) return;
    std::lock_guard<std::mutex> lk(g_capture_mu);   // the client and what is known about it change together (run)
    if (inner == g_client.load()) return cinder_js_rest_client_seen(accounts, inner);
    if (g_handle.tag == 2) {
        Handle h = {2, nullptr};
        safe_try_current(&h);
        if (h.tag > 1) { vp_log("rest: no tokio runtime on Phoenix's REST thread (tag %llu)", (unsigned long long)h.tag); return; }
        g_handle = h;   // try_current returned a clone: that reference is ours to keep
    }
    if (!take_client_ref(inner)) {   // never released
        static bool told = false;   // under g_capture_mu
        if (!told) { told = true; vp_log("rest: Phoenix's REST client is not where it is expected on this build, RestAPI waits for one that is"); }
        return;
    }
    void* was = g_client.exchange(inner);
    vp_log("rest: %s Phoenix's REST client", was ? "switched to another" : "captured");
    cinder_js_rest_client_seen(accounts, inner);
}

void rest_install() {
    g_enter = (Enter)cinder_symbol("tokio_enter");
#ifdef __linux__
    g_tokio_context = cinder_field("tokio_context", 0);
    // the main program's thread-local block lies just below the thread pointer
    if (g_tokio_context < 0 && g_tokio_context > -0x100000 && !(g_tokio_context & 7)) g_try_current = &linux_try_current;
    g_request = &linux_request;
#else
    g_try_current = (TryCurrent)cinder_symbol("tokio_try_current");
    g_request = (RestRequest)cinder_symbol("rest_request");
#endif
    g_future_drop = &cinder_rest_future_drop_raw;
    g_dealloc = (Dealloc)cinder_symbol("rust_dealloc");
    g_future_size = cinder_rest_future_size();
    if (!g_try_current || !g_enter || !g_request || !g_future_drop || !g_dealloc || !g_future_size ||
        !cinder_rest_hooks_on() || !cinder_bytes_static_vtable()) {
        vp_log("rest: symbols missing, RestAPI off");
        return;
    }
    int64_t opts_size = cinder_field("rest_opts_size", (int64_t)request_opts::kOld);
    if (!request_opts::known(opts_size)) {
        vp_log("rest: RequestOpts is %#llx bytes on this build (known: 0x2a0, 0x2b8, 0x2e0), RestAPI off",
               (unsigned long long)opts_size);
        return;
    }
    g_opts_size = (size_t)opts_size;
    const char* get_only = getenv("CINDER_REST_GET_ONLY");
    g_get_only = get_only && *get_only && *get_only != '0';
    g_wake = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!g_wake || !make_waker()) return;
    g_ready = true;
}

// The path is appended to Phoenix's API base and the request carries the account's token, so only
// plain API paths are allowed (core/http_url.h).
bool path_ok(const std::string& p) { return api_path_ok(p); }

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
    std::lock_guard<std::mutex> lk(jobq().mu);
    if (!jobq().worker) {
        jobq().worker = true;
        if (HANDLE t = CreateThread(nullptr, 0, worker, nullptr, 0, nullptr)) CloseHandle(t);
    }
    if (jobq().jobs.size() >= 64) {
        if (done) done(0, {}, "too many requests queued");
        return;
    }
    jobq().jobs.push_back({method, path, body, std::move(done), content_type, may_change, plat::now_ms()});
    jobq().cv.notify_one();
}
#endif
