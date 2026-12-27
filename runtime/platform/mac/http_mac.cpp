// REST traffic hooks on macOS/arm64: the counterpart of core/http.cpp (read that first; the flow,
// the route format and the plugin API are the same). What differs on arm64, from the disassembly
// of mac-2.0.101652 (see patcher/mac_symbols.py for how each symbol is found):
//   - rest_future_poll(self x0, cx x1) writes Poll<Result<Response>> (0x88 bytes) through x8
//     (Windows: poll(out, self, cx)). Pending = -2 and Err = -1 in qword 0, as on Windows.
//   - rest_encode_body(json x0, opts x1) writes its result through x8 (Windows: (out, json, opts)).
//   - rest_future_drop(self) and rest_request(client, &method, path, len, json, opts) -> x0:x1
//     (Pin<Box<dyn Future>>) are plain calls.
//   - The future's layout is Windows': Method at +0x00, &Client at +0x18, path at +0x20/+0x28,
//     the generator state byte at size - 8 (0x3130); the Response's status u16 at +0x60 and body
//     Bytes {vtable, ptr, len, data} at +0x68; Bytes' drop (vtable slot 4) takes the data word.
// The entry thunks below move x8 into the first argument, so the detours keep the Windows
// signatures. Pointer reads of Phoenix's memory on its threads go through mac_safe_read.
#include "core/js.h"
#include "core/symbols.h"
#include "core/token_guard.h"
#include "platform/mac/guard_mac.h"
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>

#include "core/log.h"
#include "core/log_clean.h"
void rest_capture(const uint8_t* future);   // platform/mac/rest_mac.cpp

extern "C" {
void* g_mac_http_poll_c = nullptr;
void* g_mac_http_encode_c = nullptr;
void cinder_http_poll_entry();
void cinder_http_encode_entry();
// platform/mac/gateway_mac.cpp: calls fn(a0, a1) with out in x8.
void cinder_call_sret(void* fn, void* out, const uint8_t* a0, size_t a1);
}

// (x8 = out, x0, x1) -> C (x0 = out, x1, x2), tail branch.
asm(R"(
.text
.p2align 2
.globl _cinder_http_poll_entry
_cinder_http_poll_entry:
    mov x2, x1
    mov x1, x0
    mov x0, x8
    adrp x16, _g_mac_http_poll_c@PAGE
    ldr x16, [x16, _g_mac_http_poll_c@PAGEOFF]
    br x16
.globl _cinder_http_encode_entry
_cinder_http_encode_entry:
    mov x2, x1
    mov x1, x0
    mov x0, x8
    adrp x16, _g_mac_http_encode_c@PAGE
    ldr x16, [x16, _g_mac_http_encode_c@PAGEOFF]
    br x16
)");

namespace {
using Drop = void (*)(uint8_t* self);
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
void* g_poll = nullptr;     // originals (trampolines), called through cinder_call_sret
void* g_encode = nullptr;
Drop g_drop = nullptr;
uint32_t g_state_off = 0;   // generator state byte of the request future (0 = not yet polled)
uint32_t g_future_size = 0;
const void* g_static_vtable = nullptr;

struct Req { std::string method, path, route; bool blocked = false; std::string upload_id; };
std::mutex g_mu;
std::unordered_map<uint8_t*, Req> g_reqs;
thread_local const Req* t_cur = nullptr;
std::atomic<int> g_logged{0};
constexpr int kLogLines = 80;   // routes logged per session (route only: ids and query stripped)

const char* kMethods[] = {"OPTIONS", "GET", "POST", "PUT", "DELETE", "HEAD", "TRACE", "CONNECT", "PATCH", "QUERY"};

std::string route_of(const std::string& path) {
    std::string out;
    size_t i = 0;
    while (i < path.size()) {
        size_t j = path.find('/', i + 1);
        if (j == std::string::npos) j = path.size();
        std::string seg = path.substr(i, j - i);
        bool digits = seg.size() > 1;
        for (size_t k = 1; k < seg.size() && digits; k++) digits = seg[k] >= '0' && seg[k] <= '9';
        bool code = out.size() >= 8 && out.compare(out.size() - 8, 8, "/invites") == 0 && seg.size() > 1;
        out += digits ? "/:id" : code ? "/:code" : seg;
        i = j;
    }
    size_t q = out.find('?');
    return q == std::string::npos ? out : out.substr(0, q);
}

// Replacement bodies: Bytes with bytes' STATIC_VTABLE over a buffer that is never freed (see
// core/http.cpp).
bool set_bytes(uint64_t* b, const std::string& s) {
    if (!g_static_vtable) return false;
    uint8_t* buf = (uint8_t*)malloc(s.size() ? s.size() : 1);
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
    uint64_t head[6];
    if (!mac_safe_read(head, self, sizeof head)) return false;
    uint8_t tag = (uint8_t)head[0];
    const char* p = (const char*)head[4];
    size_t n = (size_t)head[5];
    if (tag > 9 || !p || n == 0 || n > 4096) return false;
    std::string path(n, '\0');
    if (!mac_safe_read(path.data(), p, n) || path[0] != '/') return false;
    r->method = kMethods[tag];
    r->path = std::move(path);
    return true;
}

bool copy_bytes(const uint64_t* b, std::string* s) {
    size_t n = (size_t)b[2];
    if (n > (256u << 20)) return false;
    s->resize(n);
    return mac_safe_read(s->data(), (const void*)b[1], n);
}

void log_route(const char* what, const std::string& route, int status) {
    if (g_logged.load() >= kLogLines) return;
    int n = ++g_logged;
    if (n > kLogLines) return;
    if (status) vp_log("http: %s %s -> %d%s", what, cinder_log_route(route).c_str(), status, n == kLogLines ? " (route log ends here)" : "");
    else vp_log("http: %s %s%s", what, cinder_log_route(route).c_str(), n == kLogLines ? " (route log ends here)" : "");
}

void hook_poll(int64_t* out, uint8_t* self, void* cx) {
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
            if (r.route == "POST /channels/:id/attachments") {
                static std::atomic<uint64_t> next_upload{0};
                r.upload_id = std::to_string(++next_upload);
            }
            std::string bkey = "block:" + r.route;
            r.blocked = cinder_js_wants(bkey) && cinder_js_http(bkey, r.path, 0, std::string()) == "BLOCK";
            log_route(r.blocked ? "blocked" : "request", r.route, 0);
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_reqs.size() < 4096) req = &(g_reqs[self] = std::move(r));
        }
    }
    // A blocked request is never started: Pending with no waker registered (see core/http.cpp).
    if (req && req->blocked) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_reqs.erase(self);
        out[0] = -2;
        return;
    }
    const Req* prev = t_cur;
    t_cur = req;
    cinder_call_sret(g_poll, out, self, (size_t)cx);
    t_cur = prev;
    if (!req || out[0] == -2) return;   // Pending

    if (out[0] != -1) {   // Ready(Ok(response))
        int status = *(uint16_t*)((uint8_t*)out + 0x60);
        log_route("response", req->route, status);
        std::string key = "res:" + req->route;
        if (cinder_js_wants(key) && !token_guard::key_is_private(key, req->path) && status >= 100 && status <= 599) {
            uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
            std::string text;
            if (copy_bytes(body, &text)) {
                std::string res = cinder_js_http(key, req->path, status, text, {}, req->upload_id);
                if (!res.empty()) set_bytes(body, res);
            }
        }
    }
    std::lock_guard<std::mutex> lk(g_mu);
    g_reqs.erase(self);
}

void hook_drop(uint8_t* self) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_reqs.erase(self);
    }
    g_drop(self);
}

void hook_encode(int64_t* out, void* json, void* opts) {
    cinder_call_sret(g_encode, out, (const uint8_t*)json, (size_t)opts);
    const Req* req = t_cur;
    if (!req || out[0] != -1) return;
    std::string key = "req:" + req->route;
    if (!cinder_js_wants(key)) return;
    const bool logout = token_guard::key_is_logout(key, req->path);   // told, without its body
    if (!logout && token_guard::key_is_private(key, req->path)) return;   // (its body isn't even copied)
    if ((uint8_t)out[1] != 1 || logout) {   // no body (or a stream): handlers only observe the request
        cinder_js_http(key, req->path, 0, std::string());
        return;
    }
    uint64_t* body = (uint64_t*)(out + 2);
    std::string text;
    if (!copy_bytes(body, &text)) return;
    std::string res = cinder_js_http(key, req->path, 0, text, {}, req->upload_id);
    if (!res.empty()) set_bytes(body, res);
}

// adrp xN, page; add xN, xN, #lo within the first instructions of fn: the address it forms.
const uint8_t* adrp_add_target(const uint8_t* fn, int max_ins) {
    for (int i = 0; i + 1 < max_ins; i++) {
        uint32_t a, b;
        memcpy(&a, fn + 4 * i, 4);
        if ((a & 0x9f000000u) != 0x90000000u) continue;   // adrp
        unsigned rd = a & 31;
        int64_t imm = (int64_t)((((uint64_t)((a >> 5) & 0x7ffff) << 2) | ((a >> 29) & 3)) << 43) >> 31;   // sext(immhi:immlo) << 12
        uint64_t page = ((uint64_t)(fn + 4 * i) & ~0xfffull) + imm;
        for (int j = i + 1; j < max_ins && j <= i + 3; j++) {
            memcpy(&b, fn + 4 * j, 4);
            if ((b & 0xffc00000u) == 0x91000000u && (b & 31) == rd && ((b >> 5) & 31) == rd)   // add xN, xN, #imm12
                return (const uint8_t*)(page + ((b >> 10) & 0xfff));
        }
    }
    return nullptr;
}

// The future's state offset: rest_request writes it with `mov wN, #off` ... `strb wzr, [xM, xN]`;
// rest_future_drop starts with the same `mov w8, #off`. Both must agree with the map's size - 8.
uint32_t movz_w_imm(const uint8_t* fn, int max_ins, uint32_t min) {
    for (int i = 0; i < max_ins; i++) {
        uint32_t w;
        memcpy(&w, fn + 4 * i, 4);
        if ((w & 0xffe00000u) == 0x52800000u) {   // movz wN, #imm16
            uint32_t v = (w >> 5) & 0xffff;
            if (v >= min) return v;
        }
    }
    return 0;
}
}  // namespace

// For rest_mac.cpp: polls a request future without the plugin hooks (Cinder's own requests).
void cinder_rest_poll_raw(int64_t* out, uint8_t* future, void* cx) { cinder_call_sret(g_poll, out, future, (size_t)cx); }
const void* cinder_bytes_static_vtable() { return g_static_vtable; }
uint32_t cinder_rest_future_size() { return g_future_size; }
bool cinder_rest_hooks_on() { return g_poll != nullptr && g_drop != nullptr; }
void cinder_rest_future_drop_raw(uint8_t* future) { g_drop(future); }

void http_mac_install() {
    // bytes' STATIC_VTABLE, from static_clone's adrp/add; slot 0 of the vtable is static_clone.
    if (uint8_t* clone = cinder_symbol("bytes_static_clone")) {
        const uint8_t* vt = adrp_add_target(clone, 6);
        if (vt && *(void* const*)vt == (void*)clone) g_static_vtable = vt;
    }
    int64_t size = cinder_field("rest_future_size", 0);
    uint8_t* req = cinder_symbol("rest_request");
    uint8_t* drop = cinder_symbol("rest_future_drop");
    if (size > 8 && size < 0x10000 && req && drop) {
        uint32_t want = (uint32_t)size - 8;
        if (movz_w_imm(req, 24, 0x100) == want && movz_w_imm(drop, 2, 0x100) == want) {
            g_state_off = want;
            g_future_size = (uint32_t)size;
        }
    }
    if (!g_static_vtable || !g_state_off) {
        vp_log("http: %s not found, REST hooks off", g_static_vtable ? "request future state" : "bytes STATIC_VTABLE");
        return;
    }
    // The originals are written by MH_CreateHook before the hooks go live.
    g_mac_http_poll_c = (void*)&hook_poll;
    g_mac_http_encode_c = (void*)&hook_encode;
    if (!cinder_hook("rest_future_drop", (void*)&hook_drop, (void**)&g_drop)) return;
    if (!cinder_hook("rest_future_poll", (void*)&cinder_http_poll_entry, &g_poll)) return;
    cinder_hook("rest_encode_body", (void*)&cinder_http_encode_entry, &g_encode);
    vp_log("http: REST hooks on (future %#x bytes, state at +%#x)", g_future_size, g_state_off);
}
