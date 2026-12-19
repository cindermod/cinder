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
void* native_alloc(size_t align, size_t size);   // ui/native_page.cpp: Phoenix's allocator (null before it is ready)

#include "core/json_head.h"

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

// `path` is Phoenix's path; `url` adds its query (?k=v&...) for the plugins (see read_query).
// limit_from: the `limit` Phoenix asked for when a plugin's httpQuery raised it (0 otherwise); the
// response is cut back to that many items here, whatever the JS response handlers did in time.
struct Req { std::string method, path, url, route; bool blocked = false; long limit_from = 0; };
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

// A Bytes' vtable is static data in Phoenix's image, and its drop (slot 4) is Phoenix code. Both
// are checked before the old body is dropped through them: the response and encode offsets these
// Bytes are read at are only checked on the builds they were found on, and a wrong offset must
// leave the body alone rather than call through a stray pointer.
BytesDrop bytes_drop(const uint64_t* b) {
    const uint8_t *lo = cinder_exe_base(), *hi = cinder_exe_end();
    if (!lo || !hi) return nullptr;
    auto inside = [&](uint64_t p) { return p >= (uint64_t)lo && p < (uint64_t)hi; };
    SEH_TRY {
        uint64_t vt = b[0];
        if (!inside(vt) || (vt & 7) || !inside(vt + 5 * 8)) return nullptr;
        uint64_t drop = ((const uint64_t*)vt)[4];
        return inside(drop) ? (BytesDrop)drop : nullptr;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

bool set_bytes(uint64_t* b, const std::string& s) {
    if (!g_static_vtable) return false;
    BytesDrop drop = bytes_drop(b);
    if (!drop) {
        static int logged = 0;
        if (logged++ < 3) vp_log("http: body not replaced, its Bytes vtable is not in Phoenix's image");
        return false;
    }
    uint8_t* buf = (uint8_t*)HeapAlloc(GetProcessHeap(), 0, s.size() ? s.size() : 1);
    if (!buf) return false;
    memcpy(buf, s.data(), s.size());
    drop((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]);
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


// ---- The query. Phoenix keeps a request's query apart from its path, as a Vec<(String, String)>
// inside the request future (at +0x2d10 on 2.0.101652: q, media_format, locale for /gifs/search).
// The offset moves between builds, so it is found by its shape: a Vec {cap, ptr, len} of 1..32 pairs
// of Strings {cap, ptr, len}, keys lowercase parameter names, values printable. It is looked for only
// in requests a plugin hooks, and once found it is kept per route (each call site builds its own
// future, so the offset differs: 0x2d48 for /gifs/trending, 0x2d10 for /gifs/search), and checked
// again on every request.
struct RawStr { const char* p; size_t n; };

// One String {cap, ptr, len}: true when it reads and its bytes fit (keys: lowercase parameter names).
bool query_str(const uint64_t* s, size_t max, bool key, RawStr* out) {
    const char* p = (const char*)s[1];
    size_t n = (size_t)s[2];
    if (s[0] < n || n > max || (n && (uintptr_t)p < 0x10000) || (key && n == 0)) return false;
    if (n && IsBadReadPtr(p, n)) return false;
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)p[i];
        bool ok = key ? (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.'
                      : c >= 0x20 && c != 0x7f;   // values: printable ASCII or UTF-8
        if (!ok) return false;
    }
    *out = {p, n};
    return true;
}

// The pairs of the Vec at future+off (at most 32): false when it is not a query Vec (an empty one
// is true, with *count 0). No C++ objects here: it reads under SEH.
bool query_raw(const uint8_t* self, size_t off, RawStr* keys, RawStr* vals, size_t* count) {
    SEH_TRY {
        const uint64_t* v = (const uint64_t*)(self + off);
        size_t cap = (size_t)v[0], n = (size_t)v[2];
        const uint64_t* e = (const uint64_t*)v[1];
        *count = 0;
        if (n > 32 || cap < n || cap > 4096 || !e || (uintptr_t)e < 0x10000) return false;
        if (n == 0) return true;
        if (IsBadReadPtr(e, n * 48)) return false;
        for (size_t i = 0; i < n; i++)
            if (!query_str(e + i * 6, 64, true, &keys[i]) || !query_str(e + i * 6 + 3, 2048, false, &vals[i])) return false;
        *count = n;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

uint64_t read_u64(const uint8_t* p) {
    SEH_TRY { return *(const uint64_t*)p; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

std::mutex g_query_mu;
std::unordered_map<std::string, size_t> g_query_off;   // route -> offset of its query Vec

std::string url_encode(const std::string& s) {
    static const char* hex = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : s) {
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') out += (char)c;
        else { out += '%'; out += hex[c >> 4]; out += hex[c & 15]; }
    }
    return out;
}

// ---- Changing a query value ("query:METHOD /route" hooks): only values of keys the request already
// has, short printable ASCII. A value is written into its String's own buffer when it fits (Rust's
// number formatting leaves room for 8 bytes), else into a new buffer from Phoenix's allocator
// (Phoenix frees it with the request; the old one is left, a few bytes). Otherwise left as it is.
bool write_value(uint64_t* s, const char* v, size_t n) {
    SEH_TRY {
        // In place only when the String looks like a small owned one (its length within its
        // capacity, which is under 4 KiB); anything else gets a new buffer.
        if ((size_t)s[0] >= n && (size_t)s[0] <= 4096 && (size_t)s[2] <= (size_t)s[0]) {
            memcpy((char*)s[1], v, n);
            s[2] = n;
            return true;
        }
        char* buf = (char*)native_alloc(1, n);
        if (!buf) return false;
        memcpy(buf, v, n);
        s[1] = (uint64_t)buf;
        s[0] = n;
        s[2] = n;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// A decimal 1..100000, or 0.
long small_number(const char* p, size_t n) {
    if (!n || n > 6) return 0;
    long v = 0;
    for (size_t i = 0; i < n; i++) {
        if (p[i] < '0' || p[i] > '9') return 0;
        v = v * 10 + (p[i] - '0');
    }
    return v;
}

// "k=v&k2=v2" (or with a leading "?"): the request's values of those keys replaced. Returns how many.
// When `limit` is raised, *limit_from gets the old value.
int query_rewrite(uint8_t* self, const std::string& route, const std::string& q, long* limit_from) {
    size_t off = 0;
    {
        std::lock_guard<std::mutex> lk(g_query_mu);
        auto it = g_query_off.find(route);
        if (it != g_query_off.end()) off = it->second;
    }
    RawStr keys[32], vals[32];
    size_t n = 0;
    if (!off || !query_raw(self, off, keys, vals, &n) || !n) return 0;
    uint64_t* e = (uint64_t*)read_u64(self + off + 8);
    int done = 0;
    size_t i = q.size() && q[0] == '?' ? 1 : 0;
    while (i < q.size()) {
        size_t amp = q.find('&', i);
        if (amp == std::string::npos) amp = q.size();
        std::string pair = q.substr(i, amp - i);
        i = amp + 1;
        size_t eq = pair.find('=');
        if (eq == std::string::npos) continue;
        std::string k = pair.substr(0, eq), v = pair.substr(eq + 1);
        bool ok = !v.empty() && v.size() <= 64;
        for (char c : v) ok = ok && c > 0x20 && c < 0x7f && c != '&';
        if (!ok) continue;
        for (size_t j = 0; j < n; j++) {
            if (keys[j].n != k.size() || memcmp(keys[j].p, k.data(), k.size()) != 0) continue;
            if (vals[j].n == v.size() && memcmp(vals[j].p, v.data(), v.size()) == 0) break;
            long from = k == "limit" ? small_number(vals[j].p, vals[j].n) : 0;
            if (write_value(e + j * 6 + 3, v.data(), v.size())) {
                done++;
                if (from && small_number(v.data(), v.size()) > from) *limit_from = from;
            }
            break;
        }
    }
    return done;
}

// "?k=v&..." for the request at `self` ("" when it has no query or it cannot be found).
std::string read_query(const uint8_t* self, const std::string& route) {
    RawStr keys[32], vals[32];
    size_t n = 0, off = 0;
    {
        std::lock_guard<std::mutex> lk(g_query_mu);
        auto it = g_query_off.find(route);
        if (it != g_query_off.end()) off = it->second;
    }
    bool found = off && query_raw(self, off, keys, vals, &n);
    if (!found) {
        // Look for it: the first non-empty query Vec in the future (an empty one says nothing).
        size_t size = g_state_off ? g_state_off : 0x400;
        for (size_t o = 0x30; o + 24 <= size; o += 8) {
            if (read_u64(self + o + 16) == 0) continue;
            if (query_raw(self, o, keys, vals, &n) && n) {
                {
                    std::lock_guard<std::mutex> lk(g_query_mu);
                    if (g_query_off.size() < 256) g_query_off[route] = o;
                }
                vp_log("http: %s query at future+%#zx", route.c_str(), o);
                found = true;
                break;
            }
        }
    }
    if (!found || !n) return std::string();
    std::string out;
    for (size_t i = 0; i < n; i++)
        out += (i ? "&" : "?") + url_encode(std::string(keys[i].p, keys[i].n)) + "=" + url_encode(std::string(vals[i].p, vals[i].n));
    return out;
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
            bool hooked = cinder_js_wants(bkey) || cinder_js_wants("req:" + r.route) || cinder_js_wants("res:" + r.route);
            // Only GETs carry a query here; other hooked requests (a message sent) skip the search.
            std::string qkey = "query:" + r.route;
            bool query_hook = r.method == "GET" && cinder_js_wants(qkey);
            r.url = (hooked || query_hook) && r.method == "GET" ? r.path + read_query(self, r.route) : r.path;
            // A plugin's query values (the url plugins see stays the one Phoenix asked for).
            if (query_hook) {
                std::string q = cinder_js_http(qkey, r.url, 0, std::string());
                if (!q.empty()) {
                    int n = query_rewrite(self, r.route, q, &r.limit_from);
                    static int qlogged = 0;
                    if (qlogged++ < 5) vp_log("http: %s query %s (%d value%s changed)", r.route.c_str(), q.c_str(), n, n == 1 ? "" : "s");
                }
            }
            r.blocked = cinder_js_wants(bkey) && cinder_js_http(bkey, r.url, 0, std::string()) == "BLOCK";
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
        bool js = cinder_js_wants(key);
        if (js || req->limit_from) {
            uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
            int status = *(uint16_t*)((uint8_t*)out + 0x60);
            std::string text;
            if (copy_bytes(body, &text)) {
                std::string res = js ? cinder_js_http(key, req->url, status, text) : std::string();
                // A raised limit: Phoenix gets no more than it asked for, even when the handlers
                // timed out or their plugin stopped (the first items: the page it asked for).
                std::string cut;
                if (req->limit_from && json_array_head(res.empty() ? text : res, (size_t)req->limit_from, &cut)) {
                    static int clogged = 0;
                    if (clogged++ < 5) vp_log("http: %s page cut back to limit=%ld", req->route.c_str(), req->limit_from);
                    res = std::move(cut);
                }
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
        if (js) cinder_js_http(key, req->url, 0, std::string());
        return r;
    }
    uint64_t* body = (uint64_t*)(out + 2);
    std::string text;
    if (!copy_bytes(body, &text)) return r;
    std::string res = js ? cinder_js_http(key, req->url, 0, text) : std::string();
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
#ifdef __linux__
    // Linux inlines rest_request into every route: the patcher gives the future's size, and the
    // state byte (its last field) must be what drop and poll switch on first:
    // drop `movzx eax, byte [rdi+off]` (0F B6 87 off32), poll `movzx eax, byte [rsi+off]` (0F B6 86).
    if (g_static_vtable && *(void* const*)g_static_vtable != (const void*)cinder_symbol("bytes_static_clone"))
        g_static_vtable = nullptr;   // slot 0 of STATIC_VTABLE is static_clone
    int64_t size = cinder_field("rest_future_size", 0);
    uint8_t* drop = cinder_symbol("rest_future_drop");
    uint8_t* poll = cinder_symbol("rest_future_poll");
    if (size > 8 && size < 0x10000 && drop && poll) {
        uint32_t want = (uint32_t)size - 8;
        auto reads = [want](const uint8_t* f, uint8_t modrm, int within) {
            for (int i = 0; i + 7 <= within; i++)
                if (f[i] == 0x0F && f[i + 1] == 0xB6 && (f[i + 2] & 0xC7) == modrm && !memcmp(f + i + 3, &want, 4))
                    return true;
            return false;
        };
        if (reads(drop, 0x87, 16) && reads(poll, 0x86, 0x40)) g_state_off = want;
    }
#else
    // The future's state offset: rest_request sets it to 0 with `mov byte [rax+off], 0` (C6 80 off32 00).
    if (uint8_t* req = cinder_symbol("rest_request")) {
        for (int i = 0; i < 0x70 && !g_state_off; i++)
            if (req[i] == 0xC6 && req[i + 1] == 0x80 && req[i + 6] == 0x00) memcpy(&g_state_off, req + i + 2, 4);
    }
#endif
    if (!g_static_vtable || !g_state_off) {
        vp_log("http: %s not found, REST hooks off", g_static_vtable ? "request future state" : "bytes STATIC_VTABLE");
        return;
    }
    cinder_hook("rest_future_poll", (void*)&hook_poll, (void**)&g_poll);
    cinder_hook("rest_future_drop", (void*)&hook_drop, (void**)&g_drop);
    cinder_hook("rest_encode_body", (void*)&hook_encode, (void**)&g_encode);
}
