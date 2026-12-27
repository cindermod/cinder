// REST traffic hooks on Windows ARM64: the port of platform/mac/http_mac.cpp (read that and
// core/http.cpp first; the flow, the route format and the plugin API are the same). Checked against
// the stock win-arm64 2.0.101989 exe at the map's addresses, not run yet:
//   - rest_future_poll(x8 = out, x0 = self, x1 = cx) writes Poll<Result<Response>>; Pending = -2
//     and Err = -1 in qword 0 (as on Windows x64 and macOS).
//   - rest_encode_body(x8 = out, x0 = json, x1 = opts).
//   - rest_future_drop(x0 = self) is a plain call; it starts with `mov w8, #state`.
//   - rest_request builds the future on its stack: Method at +0x00, &Client at +0x18, path at
//     +0x20/+0x28, `strb wzr` of the state byte at the map's rest_future_size - 8 (0x1f08 here).
// The response's status (u16 at +0x60) and body (Bytes at +0x68) are the layout of Windows x64 and
// macOS, not a map field: passthru logs the statuses it reads, which shows whether they hold.
//
// CINDER_ARM64_HOOKS (abi_arm64.h): passthru hooks the same three functions, only forwards, and logs
// routes (ids stripped, as core/http.cpp), statuses and result tags; on lets JS plugins see, block
// and rewrite bodies.
#if defined(_M_ARM64)
#include "platform/win_arm64/abi_arm64.h"
#include "core/token_guard.h"
#include "core/hook_batch.h"
#include "core/js.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

#include "core/log.h"
#include "core/log_clean.h"

void rest_capture(const uint8_t* future);   // platform/win_arm64/rest_arm64.cpp

namespace {
using Poll = void (*)(int64_t* out, uint8_t* self, void* cx);    // Windows-shaped thunks
using Encode = void (*)(int64_t* out, void* json, void* opts);
using Drop = void (*)(uint8_t* self);
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
Poll g_poll = nullptr;
Encode g_encode = nullptr;
Drop g_drop = nullptr;
bool g_pass = false;
std::atomic<bool> g_response_on{false}, g_request_on{false};   // really on (core/js.cpp's hostInfo)
uint32_t g_state_off = 0;   // generator state byte of the request future (0 = not yet polled)
uint32_t g_future_size = 0;
std::atomic<bool> g_drop_in{false};   // rest_future_drop hooked: it forgets a future's entry (passthru may lack it)
const void* g_static_vtable = nullptr;

struct Req { std::string method, path, route; bool blocked = false; std::string upload_id; };
std::mutex g_mu;
std::unordered_map<uint8_t*, Req> g_reqs;
thread_local const Req* t_cur = nullptr;
std::atomic<int> g_logged{0};
constexpr int kLogLines = 80;   // routes logged per session (route only: ids and query stripped)
constexpr int kOddLines = 8;    // passthru: futures that don't read as {method, path}, logged per session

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
    BytesDrop drop = (BytesDrop)arm64_bytes_drop_checked(b);   // vtable and drop in Phoenix's image
    if (!drop) {
        static std::atomic<int> told{0};
        if (told.fetch_add(1) < 3) vp_log("http: body not rewritten, its Bytes vtable is not in Phoenix's image");
        return false;
    }
    uint8_t* buf = (uint8_t*)malloc(s.size() ? s.size() : 1);
    if (!buf) return false;
    memcpy(buf, s.data(), s.size());
    drop((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]);
    b[0] = (uint64_t)g_static_vtable;
    b[1] = (uint64_t)buf;
    b[2] = s.size();
    b[3] = 0;
    return true;
}

// nullptr when the future reads as {method, path}; else which check failed, as a fixed text that
// holds nothing of the request (never the path: it can hold ids, codes or a whole URL).
const char* read_req(const uint8_t* self, Req* r) {
    uint64_t head[6];
    if (!arm64_safe_read(head, self, sizeof head)) return "the future could not be read";
    uint8_t tag = (uint8_t)head[0];
    const char* p = (const char*)head[4];
    size_t n = (size_t)head[5];
    if (tag > 9) return "method tag above 9";
    if (!p) return "no path pointer";
    if (n == 0) return "empty path";
    if (n > 4096) return "path longer than 4096 bytes";
    std::string path(n, '\0');
    if (!arm64_safe_read(path.data(), p, n)) return "path could not be read";
    if (path[0] != '/') {
        const unsigned char c0 = (unsigned char)path[0];
        return (c0 | 0x20) >= 'a' && (c0 | 0x20) <= 'z' ? "path starts with a letter, not a slash"
                                                       : "path starts with another character, not a slash";
    }
    r->method = kMethods[tag];
    r->path = std::move(path);
    return nullptr;
}

bool copy_bytes(const uint64_t* b, std::string* s) {
    size_t n = (size_t)b[2];
    if (n > (256u << 20)) return false;
    s->resize(n);
    return arm64_safe_read(s->data(), (const void*)b[1], n);
}

void log_route(const char* what, const std::string& route, int status) {
    if (g_logged.load() >= kLogLines) return;
    int n = ++g_logged;
    if (n > kLogLines) return;
    // route: what core/log_clean.h makes of it (as core/http.cpp), so codes, tokens and names in a
    // path never reach the log, also where route_of keeps them for the plugins
    if (status)
        vp_log("http: %s%s %s -> %d%s", g_pass ? "passthru " : "", what, cinder_log_route(route).c_str(), status,
               n == kLogLines ? " (route log ends here)" : "");
    else
        vp_log("http: %s%s %s%s", g_pass ? "passthru " : "", what, cinder_log_route(route).c_str(),
               n == kLogLines ? " (route log ends here)" : "");
}

void hook_poll(int64_t* out, uint8_t* self, void* cx) {
    const Req* req = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_reqs.find(self);
        if (it != g_reqs.end()) req = &it->second;
    }
    uint8_t state = 1;
    // Without the drop hook (passthru: each hook on its own) an entry stays when its future is dropped
    // unfinished, and a new future may later sit at the same address: one that was never polled
    // (state 0) is that new one.
    if (req && !g_drop_in && arm64_safe_read(&state, self + g_state_off, 1) && state == 0) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_reqs.erase(self);
        req = nullptr;
    }
    if (!req && arm64_safe_read(&state, self + g_state_off, 1) && state == 0) {
        if (!g_pass) rest_capture(self);   // Cinder's own requests use Phoenix's client (rest_arm64.cpp)
        Req r;
        const char* why = read_req(self, &r);
        if (!why) {
            r.route = r.method + " " + route_of(r.path);
            if (r.route == "POST /channels/:id/attachments") {
                static std::atomic<uint64_t> next_upload{0};
                r.upload_id = std::to_string(++next_upload);
            }
            if (!g_pass) {
                std::string bkey = "block:" + r.route;
                r.blocked = cinder_js_wants(bkey) && cinder_js_http(bkey, r.path, 0, std::string()) == "BLOCK";
            }
            log_route(r.blocked ? "blocked" : "request", r.route, 0);
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_reqs.size() < 4096) req = &(g_reqs[self] = std::move(r));
        } else if (g_pass) {   // the first kOddLines only: one line per request could flood the log
            static std::atomic<int> odd{0};
            const int k = ++odd;
            if (k <= kOddLines)
                vp_log("http: passthru: a request future did not read as {method, path}: %s%s", why,
                       k == kOddLines ? " (no more of these lines)" : "");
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
    g_poll(out, self, cx);
    t_cur = prev;
    if (!req || out[0] == -2) return;   // Pending

    if (out[0] != -1) {   // Ready(Ok(response))
        int status = *(uint16_t*)((uint8_t*)out + 0x60);
        log_route("response", req->route, status);
        std::string key = "res:" + req->route;
        // (a private one's body isn't even copied, as on x64 and the Mac)
        if (!g_pass && cinder_js_wants(key) && !token_guard::key_is_private(key, req->path) && status >= 100 && status <= 599) {
            uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
            std::string text;
            if (copy_bytes(body, &text)) {
                std::string res = cinder_js_http(key, req->path, status, text, {}, req->upload_id);
                if (!res.empty()) set_bytes(body, res);
            }
        }
    } else if (g_pass) {
        log_route("error", req->route, 0);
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
    g_encode(out, json, opts);
    const Req* req = t_cur;
    if (!req || out[0] != -1 || g_pass) return;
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

bool http_arm64_request_on() { return g_request_on; }

// For rest_arm64.cpp: Phoenix's own poll and drop, not the hooks (plugin HTTP handlers never see
// Cinder's own requests). False if it faulted or isn't there.
bool http_arm64_poll_raw(int64_t* out, uint8_t* future, void* cx) {
    Poll poll = g_poll;
    return poll && arm64_guarded([&] { poll(out, future, cx); });
}
bool http_arm64_future_drop_raw(uint8_t* future) {
    Drop drop = g_drop_in ? g_drop : (Drop)cinder_symbol("rest_future_drop");   // not hooked: the function itself
    return drop && arm64_guarded([&] { drop(future); });
}
uint32_t http_arm64_future_size() { return g_future_size; }
bool http_arm64_response_on() { return g_response_on; }

void http_arm64_install() {
    const Arm64Hooks mode = arm64_hooks_mode();
    if (mode == Arm64Hooks::off) return;
    g_pass = mode == Arm64Hooks::passthru;
    g_static_vtable = arm64_bytes_static_vtable();
    int64_t size = cinder_field_opt("rest_future_size", kNoField);
    uint8_t* req = cinder_symbol("rest_request");
    uint8_t* drop = cinder_symbol("rest_future_drop");
    if (size != kNoField && size > 8 && size < 0x10000 && req && drop) {
        uint32_t want = (uint32_t)size - 8;
        if (movz_w_imm(req, 24, 0x100) == want && movz_w_imm(drop, 2, 0x100) == want) {
            g_state_off = want;
            g_future_size = (uint32_t)size;
        }
    }
    if ((!g_static_vtable && !g_pass) || !g_state_off) {
        vp_log("http: %s not found, REST hooks off",
               !g_state_off ? "request future state (map field rest_future_size and the code's offset)" : "bytes STATIC_VTABLE");
        return;
    }
    {
        // a future polled through the hook is dropped through the hook: both or neither. Passthru: each
        // on its own, so each reports for itself (hook_poll copes without the drop hook).
        std::optional<HookUnit> unit;
        if (!g_pass) unit.emplace();
        g_drop_in = cinder_hook("rest_future_drop", (void*)&hook_drop, (void**)&g_drop);
        if (!g_drop_in && !g_pass) return;
        if (g_drop_in) cinder_hooks_when_out(cinder_symbol("rest_future_drop"), [] { g_drop_in = false; });
        if (!arm64_hook_sret("rest_future_poll", (void*)&hook_poll, (void**)&g_poll)) return;
    }
    bool encode = arm64_hook_sret("rest_encode_body", (void*)&hook_encode, (void**)&g_encode);
    g_response_on = !g_pass;
    g_request_on = !g_pass && encode;
    // queued and then not written: off again (hostInfo is read again after the batch, core/js.cpp)
    cinder_hooks_when_out(cinder_symbol("rest_future_poll"), [] { g_response_on = false; g_request_on = false; });
    if (encode) cinder_hooks_when_out(cinder_symbol("rest_encode_body"), [] { g_request_on = false; });
    vp_log("http: REST hooks %s (future %#x bytes, state at +%#x)", g_pass ? "in passthru" : "on", g_future_size, g_state_off);
}
#endif
