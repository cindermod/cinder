// Cinder's own REST requests (Vencord's RestAPI) on Windows ARM64: the port of core/rest.cpp, the
// way platform/mac/rest_mac.cpp ports it to macOS arm64 (read core/rest.cpp first; the design is
// the same: capture Phoenix's client and tokio handle on its first REST poll, then a Cinder worker
// thread enters the runtime and drives rest_request futures with its own waker). No token is read.
// What differs from Windows x64 (the AArch64 Rust ABI, as on the Mac):
//   - Handle::try_current() returns Result<Handle, TryCurrentError> (16 bytes) through x8, and
//     Handle::enter(&Handle) writes its 24-byte guard through x8: both through cinder_call_sret.
//   - rest_request(&Client, &Method, path ptr, path len, Option<&Value>, &RequestOpts) returns
//     Pin<Box<dyn Future>> in x0:x1; x0 is the future, so a plain call returning a pointer.
//   - The waker's clone returns RawWaker {data, vtable} in x0:x1: a plain C function returning a
//     16-byte struct (MSVC ARM64 returns it in x0:x1 too), no code stub.
//   - The future is polled and dropped through http_arm64.cpp's unhooked originals, so plugin HTTP
//     handlers never see these requests.
// RequestOpts' size is the map's field rest_opts_size (patcher/winarm64_symbols.py), its defaults
// core/request_opts.h's. Starts only with CINDER_ARM64_HOOKS=on: in passthru nothing of Cinder's
// own reaches Phoenix. Not run on a device yet. Checked against the stock win-arm64 2.0.102170 exe
// at the map's addresses:
//   - tokio_try_current keeps x8 as its out and writes {tag, ..} there (tag 2: none);
//   - tokio_enter keeps x8, passes x0 (&Handle) on and writes 24 bytes through it;
//   - rest_request's callers pass x0 &Client, x1 &Method, x2/x3 the path, x4 the JSON (xzr), x5 the
//     options; rust_dealloc takes (x0 ptr, x1 size, x2 align);
//   - the built DLL's waker_clone returns {vtable, vtable} in x0:x1.
#if defined(_M_ARM64)
#include <windows.h>
#include "platform/win_arm64/abi_arm64.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include "core/js.h"
#include "core/request_opts.h"
#include "core/rest.h"
#include "core/http_url.h"
#include "core/platform.h"
#include "core/symbols.h"
#include "core/log.h"
#include "core/log_clean.h"

// platform/win_arm64/http_arm64.cpp
bool http_arm64_poll_raw(int64_t* out, uint8_t* future, void* cx);
bool http_arm64_future_drop_raw(uint8_t* future);
uint32_t http_arm64_future_size();
bool http_arm64_response_on();

namespace {
struct Handle { uint64_t tag; void* arc; };   // tokio runtime::Handle (tag 0/1 = flavour, 2 = none)

using RestRequest = uint8_t* (*)(void* client, void* method, const char* path, size_t len, void* json, void* opts);
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);

void* g_try_current = nullptr;   // try_current(x8 = out)
void* g_enter = nullptr;         // enter(x8 = guard, x0 = &Handle)
RestRequest g_request = nullptr;
Dealloc g_dealloc = nullptr;
uint32_t g_future_size = 0;
size_t g_opts_size = 0;
const void* g_static_vtable = nullptr;

std::atomic<bool> g_ready{false};         // symbols found, hooks asked for
std::atomic<bool> g_broken{false};        // a call faulted: no more requests this session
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
struct JobQueue {               // never freed (see core/rest.cpp)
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

// ---- Waker: data == vtable, so the RawWaker reads the same in either field order. It lives
// forever, so clones tokio keeps only cause spurious wake-ups.
struct RawWakerC { const void* a; const void* b; };
void* g_vtable[4] = {};
RawWakerC waker_clone(const void*) { return {g_vtable, g_vtable}; }
void wake(const void*) { SetEvent(g_wake); }
void drop_waker(const void*) {}
void* g_waker[2] = {};
void* g_cx[4] = {};   // Context {waker, local_waker, ext: None}, and a spare zero word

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

const char kJson[] = "application/json";

// Raw body, as core/rest.cpp: the content type String {cap 0, ptr, len} at +0x178, Bytes over our
// buffer with bytes' STATIC_VTABLE at +0x190.
void set_body(uint8_t* o, const std::string& body, const std::string& content_type) {
    auto q = [o](size_t off, uint64_t v) { memcpy(o + off, &v, 8); };
    q(0x178, 0);
    if (content_type.empty()) {
        q(0x180, (uint64_t)kJson);
        q(0x188, sizeof kJson - 1);
    } else {
        q(0x180, (uint64_t)content_type.data());
        q(0x188, content_type.size());
    }
    q(0x190, (uint64_t)g_static_vtable);
    q(0x198, (uint64_t)body.data());
    q(0x1a0, body.size());
    q(0x1a8, 0);
}

// Err payload of an API error (variant 1): i64 code at +0x10, message String {cap, ptr, len} at
// +0x18, HTTP status u16 at +0x78 (the Windows x64 layout; out is run()'s own buffer, the message
// is read with arm64_safe_read).
struct ApiErr { int status; int64_t code; char msg[256]; };
bool read_api_err(const int64_t* out, ApiErr* e) {
    if (out[1] != 1) return false;
    int status = *(const uint16_t*)((const uint8_t*)out + 0x78);
    size_t len = (size_t)out[5];
    if (status < 400 || status > 599 || len > 4096) return false;
    size_t n = len < sizeof e->msg - 1 ? len : sizeof e->msg - 1;
    if (!arm64_safe_read(e->msg, (const void*)out[4], n)) return false;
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

constexpr size_t kMaxAnswer = size_t(256) << 20;
// The response's body, a Bytes {vtable, ptr, len, data} at out+0x68, copied and then freed with
// Phoenix's own drop. One whose vtable isn't Phoenix's is left alone: a small leak instead of a call
// to somewhere.
bool take_body(int64_t* out, std::string* body) {
    const uint64_t* b = (const uint64_t*)((const uint8_t*)out + 0x68);
    BytesDrop drop = (BytesDrop)arm64_bytes_drop_checked(b);
    const size_t len = (size_t)b[2];
    if (!drop || len > kMaxAnswer) return false;
    body->resize(len);
    if (!arm64_safe_read(body->data(), (const void*)b[1], len)) {
        body->clear();
        return false;
    }
    if (!arm64_guarded([&] { drop((void*)b[3], (const uint8_t*)b[1], len); })) {
        g_broken = true;
        vp_log("rest: freeing an answer faulted, REST off");
    }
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
bool run(Job& j) {
    if (g_broken) return finished(j, 0, {}, "REST is off after an earlier failure");
    if (!g_client.load()) return finished(j, 0, {}, "Phoenix has not sent a request yet");
    if (!http_arm64_response_on()) return finished(j, 0, {}, "RestAPI is not available");   // the poll hook went out
    if (g_get_only && j.method != 1) return finished(j, 0, {}, "only GET is allowed (CINDER_REST_GET_ONLY)");
    uint8_t method[24] = {};
    method[0] = (uint8_t)j.method;
    uint8_t* opts = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, g_opts_size);
    if (!opts) return finished(j, 0, {}, "out of memory");
    request_opts::defaults(opts, g_opts_size);
    if (!j.body.empty()) set_body(opts, j.body, j.content_type);
    // Each request reads the client through its own slot (see core/rest.cpp), which lives as long
    // as the request: polled and freed here, and one that faulted is never touched again.
    void* client;
    ChangeTurn turn;
    {
        std::lock_guard<std::mutex> lk(g_capture_mu);
        client = g_client.load();
        turn = rest_turn(j, plat::now_ms());
    }
    if (turn != ChangeTurn::go) {
        HeapFree(GetProcessHeap(), 0, opts);
        if (turn == ChangeTurn::wait) return false;
        return finished(j, 0, {}, kRestHeld);
    }
    uint8_t* fut = nullptr;
    if (!arm64_guarded([&] { fut = g_request(&client, method, j.path.data(), j.path.size(), nullptr, opts); }) || !fut) {
        g_broken = true;
        vp_log("rest: rest_request faulted, REST off");
        return finished(j, 0, {}, "request failed");   // opts leaked on purpose: the future may hold it
    }
    int64_t out[0x12] = {};
    ULONGLONG deadline = GetTickCount64() + 30000;
    bool ok = true;
    for (;;) {
        ResetEvent(g_wake);
        if (!http_arm64_poll_raw(out, fut, g_cx)) { ok = false; break; }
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
        if (status < 100 || status > 599 || !take_body(out, &body)) {
            error = "unreadable response";   // a layout other than the one checked: left alone
            status = 0;
        }
        // The response's HeaderMap (out+0x00..0x60) is not freed: a small leak per request.
    }
    bool freed = false;
    if (ok && !g_broken) {
        freed = http_arm64_future_drop_raw(fut) && arm64_guarded([&] { g_dealloc(fut, g_future_size, 8); });
        if (!freed) { g_broken = true; vp_log("rest: freeing a request faulted, REST off"); }
    }
    if (freed) HeapFree(GetProcessHeap(), 0, opts);   // after the future: it borrowed opts
    vp_log("rest: method %d %s -> %d, %zu bytes%s%s%s", j.method, cinder_log_route(j.path).c_str(), status, body.size(),
           error.empty() ? "" : ", ", error.c_str(), detail.c_str());
    return finished(j, status, std::move(body), std::move(error));
}

DWORD WINAPI worker(LPVOID) {
    while (!g_client.load()) Sleep(200);
    uint8_t guard[24] = {};
    if (!arm64_guarded([&] { arm64_call_sret(g_enter, guard, &g_handle); })) {
        g_broken = true;
        vp_log("rest: entering Phoenix's runtime faulted, REST off");
    } else {
        vp_log("rest: ready%s", g_get_only ? " (GET only)" : "");
    }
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

void* read_client(const uint8_t* future) {
    void* slot = nullptr;
    void* inner = nullptr;
    if (!arm64_safe_read(&slot, future + 0x18, sizeof slot) || !slot) return nullptr;
    if (!arm64_safe_read(&inner, slot, sizeof inner)) return nullptr;
    return inner;
}

// One more strong reference to the client, when `inner` looks like an ArcInner {strong, weak, ..} in
// use (see core/rest.cpp).
bool take_client_ref(void* inner) {
    uint64_t n[2];
    constexpr uint64_t kMost = 1ull << 32;
    if (((uintptr_t)inner & 7) || !arm64_safe_read(n, inner, sizeof n)) return false;
    if (n[0] == 0 || n[0] > kMost || n[1] == 0 || n[1] > kMost) return false;
    // guarded like x64's: the page can go between the read and the increment
    return arm64_guarded([&] { _InterlockedIncrement64((volatile LONG64*)inner); });
}
}  // namespace

bool rest_arm64_on() { return g_ready && !g_broken && http_arm64_response_on(); }

// From http_arm64.cpp's poll hook, on a Phoenix tokio worker, for a request future it sees first.
void rest_capture(const uint8_t* future) {
    if (!g_ready) return;
    const uint64_t accounts = cinder_js_accounts_epoch();
    void* inner = read_client(future);
    if (!inner) return;
    std::lock_guard<std::mutex> lk(g_capture_mu);   // the client and what is known about it change together (run)
    if (inner == g_client.load()) return cinder_js_rest_client_seen(accounts, inner);
    if (g_handle.tag == 2) {
        Handle h = {2, nullptr};
        if (!arm64_guarded([&] { arm64_call_sret(g_try_current, &h); })) h.tag = 2;
        if (h.tag > 1) { vp_log("rest: no tokio runtime on Phoenix's REST thread (tag %llu)", (unsigned long long)h.tag); return; }
        g_handle = h;   // try_current returned a clone: that reference is ours to keep
    }
    if (!take_client_ref(inner)) {   // never released
        static bool told = false;    // under g_capture_mu
        if (!told) { told = true; vp_log("rest: Phoenix's REST client is not where it is expected on this build, RestAPI waits for one that is"); }
        return;
    }
    void* was = g_client.exchange(inner);
    vp_log("rest: %s Phoenix's REST client", was ? "switched to another" : "captured");
    cinder_js_rest_client_seen(accounts, inner);
}

// After http_arm64_install, in the same batch: needs its poll and drop hooks.
void rest_arm64_install() {
    if (arm64_hooks_mode() != Arm64Hooks::on) return;
    g_try_current = cinder_symbol("tokio_try_current");
    g_enter = cinder_symbol("tokio_enter");
    g_request = (RestRequest)cinder_symbol("rest_request");
    g_dealloc = (Dealloc)cinder_symbol("rust_dealloc");
    g_future_size = http_arm64_future_size();
    g_static_vtable = arm64_bytes_static_vtable();
    if (!g_try_current || !g_enter || !g_request || !g_dealloc || !g_future_size || !g_static_vtable ||
        !http_arm64_response_on()) {
        vp_log("rest: symbols or REST hooks missing, RestAPI off");
        return;
    }
    // No default here: on ARM64 the size is known only from the map (0x2a0 would be too short on
    // 0x2b8/0x2e0 builds, and Phoenix would read past Cinder's buffer).
    int64_t opts_size = cinder_field_opt("rest_opts_size", kNoField);
    if (!request_opts::known(opts_size)) {
        vp_log("rest: RequestOpts size %s (known: 0x2a0, 0x2b8, 0x2e0), RestAPI off",
               opts_size == kNoField ? "not in the map" : "unknown on this build");
        return;
    }
    g_opts_size = (size_t)opts_size;
    const char* get_only = getenv("CINDER_REST_GET_ONLY");
    g_get_only = get_only && *get_only && *get_only != '0';
    g_wake = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!g_wake) return;
    make_waker();
    g_ready = true;
    vp_log("rest: RestAPI on (RequestOpts %#zx bytes)%s", g_opts_size, g_get_only ? ", GET only" : "");
}

// Plain API paths only (core/http_url.h).
bool path_ok(const std::string& p) { return api_path_ok(p); }

void cinder_rest(int method, const std::string& path, const std::string& body, RestDone done,
                 const std::string& content_type, uint64_t may_change) {
    if (!rest_arm64_on() || !path_ok(path)) {
        if (done) done(0, {}, rest_arm64_on() ? "bad path" : "RestAPI is not available");
        return;
    }
    if (!rest_content_type_ok(content_type) || body.size() > kRestMaxBody) {
        if (done) done(0, {}, "bad content type or body too large");
        return;
    }
    std::lock_guard<std::mutex> lk(jobq().mu);
    if (!jobq().worker) {
        jobq().worker = true;
        // rest_request alone takes 0x3140 bytes of stack on the Mac: room to spare
        if (HANDLE t = CreateThread(nullptr, 8 << 20, worker, nullptr, STACK_SIZE_PARAM_IS_A_RESERVATION, nullptr)) CloseHandle(t);
    }
    if (jobq().jobs.size() >= 64) {
        if (done) done(0, {}, "too many requests queued");
        return;
    }
    jobq().jobs.push_back({method, path, body, std::move(done), content_type, may_change, plat::now_ms()});
    jobq().cv.notify_one();
}

// core/rest.cpp's rest_install (vp_main never reaches it on ARM64; rest_arm64_install runs instead).
void rest_install() {}
#endif
