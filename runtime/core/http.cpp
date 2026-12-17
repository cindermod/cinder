// REST traffic: lets JS plugins see and change request and response bodies (docs/http-hooks-research.md).
//
// Every REST call goes through rest_request(), which boxes a future; Phoenix polls it through the
// future's vtable (rest_future_poll). The executor runs inside that poll, and encodes the body with
// encode_body() once per attempt. So:
//   - first poll of a future: read method and path from it (still in place before the first poll),
//   - encode_body (same thread, inside the poll): the request body, replaceable,
//   - poll returns Ready(Ok): the complete response body, before Phoenix parses it, replaceable.
// Routes are matched as "METHOD /path" with every all-digit segment written as ":id" (and an
// invite code, the segment after /invites/, as ":code").
#include <windows.h>
#include "core/seh.h"
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "core/js.h"
#include "core/symbols.h"
#include "plugins/messageLogger/logger.h"
extern void vp_log(const char* fmt, ...);

void rest_capture(const uint8_t* future);   // core/rest.cpp

namespace {
using Poll = void* (__fastcall*)(int64_t* out, uint8_t* self, void* cx);
using Drop = void (__fastcall*)(uint8_t* self);
using Encode = void* (__fastcall*)(int64_t* out, void* json, void* opts);
// Phoenix's bytes calls drop with the `data` word itself (its SHARED drop does `lock dec [rcx+0x10]`
// on it), not with &data as bytes' Rust signature reads. Passing &data corrupted the heap.
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
Poll g_poll = nullptr;
Drop g_drop = nullptr;
Encode g_encode = nullptr;
uint32_t g_state_off = 0;   // generator state byte of the request future (0 = not yet polled)

struct Req { std::string method, path, route; bool blocked = false; };
std::mutex g_mu;
std::unordered_map<uint8_t*, Req> g_reqs;   // future -> request, from its first poll until it ends
thread_local const Req* t_cur = nullptr;     // the request whose poll is running on this thread

const char* kMethods[] = {"OPTIONS", "GET", "POST", "PUT", "DELETE", "HEAD", "TRACE", "CONNECT", "PATCH", "QUERY"};

std::string route_of(const std::string& path) {
    std::string out;
    size_t i = 0;
    while (i < path.size()) {
        size_t j = path.find('/', i + 1);
        if (j == std::string::npos) j = path.size();
        std::string seg = path.substr(i, j - i);   // "/123"
        bool digits = seg.size() > 1;
        for (size_t k = 1; k < seg.size() && digits; k++) digits = seg[k] >= '0' && seg[k] <= '9';
        bool code = out.size() >= 8 && out.compare(out.size() - 8, 8, "/invites") == 0 && seg.size() > 1;
        out += digits ? "/:id" : code ? "/:code" : seg;
        i = j;
    }
    size_t q = out.find('?');
    return q == std::string::npos ? out : out.substr(0, q);
}

// ---- Replacement bodies are Bytes with bytes' own STATIC_VTABLE (clone and drop do nothing)
// over a buffer that is never freed: Phoenix may keep a body (response cache, retries), so there is
// no safe moment to free it. Only bodies a plugin actually changed cost memory this way.
// (A refcounted vtable of our own crashed only because its drop expected &data, see BytesDrop.)
const void* g_static_vtable = nullptr;

bool set_bytes(uint64_t* b, const std::string& s) {
    if (!g_static_vtable) return false;
    uint8_t* buf = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, s.size() ? s.size() : 1);
    if (!buf) return false;
    memcpy(buf, s.data(), s.size());
    ((BytesDrop)((void**)b[0])[4])((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]);
    b[0] = (uint64_t)g_static_vtable;
    b[1] = (uint64_t)buf;
    b[2] = s.size();
    b[3] = 0;
    return true;
}

bool read_req(const uint8_t* self, Req* r) {
    SEH_TRY {
        uint8_t tag = self[0];
        const char* p = *(const char* const*)(self + 0x20);
        size_t n = *(const size_t*)(self + 0x28);
        if (tag > 9 || !p || n == 0 || n > 4096 || p[0] != '/') return false;
        r->method = kMethods[tag];
        r->path.assign(p, n);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool copy_bytes(const uint64_t* b, std::string* s) {
    SEH_TRY {
        s->assign((const char*)b[1], (size_t)b[2]);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void* __fastcall hook_poll(int64_t* out, uint8_t* self, void* cx) {
    const Req* req = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_reqs.find(self);
        if (it != g_reqs.end()) req = &it->second;
    }
    if (!req && self[g_state_off] == 0) {
        rest_capture(self);
        Req r;
        if (read_req(self, &r)) {
            r.route = r.method + " " + route_of(r.path);
            std::string bkey = "block:" + r.route;
            r.blocked = cinder_js_wants(bkey) && cinder_js_http(bkey, r.path, 0, std::string()) == "BLOCK";
            static int logged = 0;
            if (r.blocked && logged++ < 3) vp_log("http: blocked %s", r.route.c_str());
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_reqs.size() < 4096)   // (unordered_map nodes stay put, so `req` survives other inserts)
                req = &(g_reqs[self] = std::move(r));
        }
    }
    // A blocked request is never started: it stays Pending with no waker registered, so it is not
    // polled again. Phoenix keeps such a future (fire-and-forget requests are never dropped), so
    // each blocked request costs its future's memory (~12 KB) until Phoenix exits. It is not kept
    // in g_reqs: should it be polled again, it is still unstarted and gets blocked again.
    if (req && req->blocked) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_reqs.erase(self);
        out[0] = -2;
        return out;
    }
    const Req* prev = t_cur;
    t_cur = req;
    void* r = g_poll(out, self, cx);
    t_cur = prev;
    if (!req || out[0] == -2) return r;   // Pending

    if (out[0] != -1) {   // Ready(Ok(response))
        std::string key = "res:" + req->route;
        if (cinder_js_wants(key)) {
            uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
            int status = *(uint16_t*)((uint8_t*)out + 0x60);
            std::string text;
            if (copy_bytes(body, &text)) {
                std::string res = cinder_js_http(key, req->path, status, text);
                if (!res.empty()) set_bytes(body, res);
            }
        }
    }
    std::lock_guard<std::mutex> lk(g_mu);
    g_reqs.erase(self);
    return r;
}

void __fastcall hook_drop(uint8_t* self) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_reqs.erase(self);
    }
    g_drop(self);
}

void* __fastcall hook_encode(int64_t* out, void* json, void* opts) {
    void* r = g_encode(out, json, opts);
    const Req* req = t_cur;
    if (!req || out[0] != -1) return r;
    std::string key = "req:" + req->route;
    // A message sent or edited: checked by MessageLogger's guard even when no plugin listens.
    bool message = req->route == "PATCH /channels/:id/messages/:id" || req->route == "POST /channels/:id/messages";
    bool js = cinder_js_wants(key);
    if (!js && !message) return r;
    if ((uint8_t)out[1] != 1) {   // no body (or a stream): handlers only observe the request
        if (js) cinder_js_http(key, req->path, 0, std::string());
        return r;
    }
    uint64_t* body = (uint64_t*)(out + 2);
    std::string text;
    if (!copy_bytes(body, &text)) return r;
    std::string res = js ? cinder_js_http(key, req->path, 0, text) : std::string();
    // Last word: no history text Cinder wrote into a message may reach Discord (logger.cpp).
    if (message) {
        std::string clean = msglog_guard_outgoing(req->method, req->path, res.empty() ? text : res);
        if (!clean.empty()) res = std::move(clean);
    }
    if (!res.empty()) set_bytes(body, res);
    return r;
}
}  // namespace

// For core/rest.cpp: polls a request future without the plugin hooks (Cinder's own requests),
// and the pieces it needs to build and free one.
void* cinder_rest_poll_raw(int64_t* out, uint8_t* future, void* cx) { return g_poll(out, future, cx); }
const void* cinder_bytes_static_vtable() { return g_static_vtable; }
uint32_t cinder_rest_future_size() { return g_state_off ? g_state_off + 8 : 0; }
bool cinder_rest_hooks_on() { return g_poll != nullptr && g_drop != nullptr; }
void cinder_rest_future_drop_raw(uint8_t* future) { g_drop(future); }

void http_install() {
    if (uint8_t* clone = cinder_symbol("bytes_static_clone")) {
        // the lea follows the zeroing of the fourth field: at +16 (`and`, 5 bytes) or +19 (`mov`, 8 bytes)
        for (int at : {16, 19}) {
            if (clone[at] == 0x48 && clone[at + 1] == 0x8D && clone[at + 2] == 0x0D) {
                int32_t disp;
                memcpy(&disp, clone + at + 3, 4);
                g_static_vtable = clone + at + 7 + disp;
                break;
            }
        }
    }
    // The future's state offset: rest_request sets it to 0 with `mov byte [rax+off], 0` (C6 80 off32 00).
    if (uint8_t* req = cinder_symbol("rest_request")) {
        for (int i = 0; i < 0x70 && !g_state_off; i++)
            if (req[i] == 0xC6 && req[i + 1] == 0x80 && req[i + 6] == 0x00) memcpy(&g_state_off, req + i + 2, 4);
    }
    if (!g_static_vtable || !g_state_off) {
        vp_log("http: %s not found, REST hooks off", g_static_vtable ? "request future state" : "bytes STATIC_VTABLE");
        return;
    }
    cinder_hook("rest_future_poll", (void*)&hook_poll, (void**)&g_poll);
    cinder_hook("rest_future_drop", (void*)&hook_drop, (void**)&g_drop);
    cinder_hook("rest_encode_body", (void*)&hook_encode, (void**)&g_encode);
}
