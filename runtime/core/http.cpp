// REST traffic: lets JS plugins see and change request and response bodies (docs/http-hooks-research.md).
//
// Every REST call goes through rest_request(), which boxes a future; Phoenix polls it through the
// future's vtable (rest_future_poll). The executor runs inside that poll, and encodes the body with
// encode_body() once per attempt. So:
//   - first poll of a future: read method and path from it (still in place before the first poll),
//   - encode_body (same thread, inside the poll): the request body, replaceable,
//   - poll returns Ready(Ok): the complete response body, before Phoenix parses it, replaceable.
// The URL can be replaced only on the first poll, before the request starts ("url:" handlers, see
// rewrite_url).
// Routes are matched as "METHOD /path" with every all-digit segment written as ":id" (and an
// invite code, the segment after /invites/, as ":code").
#include <windows.h>
#include "core/seh.h"
#include "core/json_head.h"
#include <cctype>
#include <cstdint>
#include <atomic>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>
#include "core/guarded.h"
#include "core/js.h"
#include "core/http_guard.h"
#include "core/http_refuse.h"
#include "core/http_url.h"
#include "core/platform.h"
#include "core/request_opts.h"
#include "core/rest_hold.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/token_guard.h"
#include "core/volume_limit.h"
#include "plugins/messageLogger/logger.h"
#include "core/log.h"
#include "core/log_clean.h"
#ifdef __linux__
#include "core/owned_body.h"
#include "platform/linux/rest_request.h"
#endif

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
bool g_can_fail = false;   // encode_body()'s error is where core/http_refuse.h says
uint32_t g_state_off = 0;   // generator state byte of the request future (0 = not yet polled)

// `path` is Phoenix's path; `url` adds its query (?k=v&...) for the plugins (see read_query).
// asked: Phoenix's own `url` when a "url:" handler replaced it ("" otherwise); the response
// handlers get it as req.askedPath, beside the URL that was sent.
// limit_from: the `limit` Phoenix asked for when a "url:" handler raised it (0 otherwise); the
// response is cut back to that many items here, whatever the JS response handlers did in time:
// its first items, or with limit_tail (the request had `after`) its last, the ones next to the
// message it's after (Discord's pages are newest first; core/json_head.h).
struct Req { std::string method, path, url, route, asked; bool blocked = false, limit_tail = false; long limit_from = 0; std::string request_id; };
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
// no safe moment to free it. Only bodies Cinder replaced cost memory this way: those a plugin
// changed, and pages cut back to the limit Phoenix asked for (a "url:" handler raised it).
// (A refcounted vtable of our own crashed only because its drop expected &data, see BytesDrop.)
// Linux: a Bytes of Cinder's own that is freed with its last holder (core/owned_body.h), where the static one's code
// shows how a vtable is called; else as above.
const void* g_static_vtable = nullptr;

// A Bytes' vtable is static data in Phoenix's image, and its drop (slot 4) is Phoenix code. Both
// are checked before the old body is dropped through them: the response and encode offsets these
// Bytes are read at are only checked on the builds they were found on, and a wrong offset must
// leave the body alone rather than call through a stray pointer.
BytesDrop bytes_drop(const uint64_t* b) {
#ifdef __linux__
    if (owned_body::is_one(b)) return (BytesDrop)&owned_body::drop;
#endif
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
#ifdef __linux__
    uint64_t own[4];
    if (owned_body::make(own, s.data(), s.size())) {
        drop((void*)b[3], (const uint8_t*)b[1], (size_t)b[2]);
        memcpy(b, own, sizeof own);
        return true;
    }
#endif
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
// {cap, ptr, len} of 0x30-byte pairs of Strings {cap, ptr, len} in the route's RequestOpts, at +0xd0:
// the routes' query helper allocates both Strings and pushes the pair onto that Vec (disassembled on
// 2.0.101321, 2.0.101652 and 2.0.101989; RequestOpts is 0x2a0 bytes on the first two, 0x2b8 on
// 101989, the query at +0xd0 on all three and in every layout of core/request_opts.h). The unstarted future holds only a pointer to the
// RequestOpts (rest_request's 6th argument, at +0x30): everything past +0x40 in it is still
// uninitialised before the first poll, so the query is read through that pointer. Where it is comes
// from rest_request on Windows (http_install) and from cinder-scan on Linux, which inlines
// rest_request into every route (it reads the poll instead); both leave this off when it differs.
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

// The pairs of the Vec at base+off (at most 32): false when it is not a query Vec (an empty one
// is true, with *count 0). No C++ objects here: it reads under SEH.
bool query_raw(const uint8_t* base, size_t off, RawStr* keys, RawStr* vals, size_t* count) {
    SEH_TRY {
        const uint64_t* v = (const uint64_t*)(base + off);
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

std::string url_encode(const std::string& s) {
    static const char* hex = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : s) {
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') out += (char)c;
        else { out += '%'; out += hex[c >> 4]; out += hex[c & 15]; }
    }
    return out;
}

// "?k=v&..." for n pairs ("" for none).
std::string query_text(const RawStr* keys, const RawStr* vals, size_t n) {
    std::string out;
    for (size_t i = 0; i < n; i++)
        out += (i ? "&" : "?") + url_encode(std::string(keys[i].p, keys[i].n)) + "=" + url_encode(std::string(vals[i].p, vals[i].n));
    return out;
}

constexpr size_t kOptsQuery = 0xd0;   // RequestOpts' query Vec (see above)
size_t g_opts_off = 0;                // &RequestOpts in the unstarted future; 0: not checked, no query

// The RequestOpts of the unstarted future at self, when its query Vec reads as one (else nullptr).
uint8_t* opts_of(const uint8_t* self) {
    if (!g_opts_off) return nullptr;
    uint8_t* o = (uint8_t*)read_u64(self + g_opts_off);
    if ((uintptr_t)o < 0x10000 || ((uintptr_t)o & 7) || IsBadWritePtr(o + kOptsQuery, 24)) return nullptr;
    // Empty: {0, dangling (8), 0} as Rust leaves a Vec never pushed to (Phoenix's defaults and the
    // search route write that), or an allocated one emptied.
    uint64_t cap = read_u64(o + kOptsQuery), ptr = read_u64(o + kOptsQuery + 8), len = read_u64(o + kOptsQuery + 16);
    if (len == 0) return (cap == 0 ? ptr == 8 : cap <= 4096 && ptr >= 0x10000) ? o : nullptr;
    RawStr keys[32], vals[32];
    size_t n = 0;
    return query_raw(o, kOptsQuery, keys, vals, &n) ? o : nullptr;
}

// "?k=v&..." for the request at `self` ("" when it has none or it cannot be read). *opts gets its
// RequestOpts when the query Vec there reads as one, empty or not.
std::string read_query(const uint8_t* self, uint8_t** opts = nullptr) {
    uint8_t* o = opts_of(self);
    if (opts) *opts = o;
    RawStr keys[32], vals[32];
    size_t n = 0;
    if (!o || read_u64(o + kOptsQuery + 16) == 0 || !query_raw(o, kOptsQuery, keys, vals, &n)) return std::string();
    return query_text(keys, vals, n);
}

// A body that says it is bigger than this is not one: the Bytes is not where it is read on this build.
constexpr size_t kMaxBody = size_t(256) << 20;
bool copy_bytes(const uint64_t* b, std::string* s) {
    uint64_t v[3];   // vtable, ptr, len
    return guarded_copy(v, b, sizeof v) && guarded_string((const void*)v[1], (size_t)v[2], kMaxBody, s);
}

// ---- A new URL for a GET request ("url:GET /route" handlers), on its first poll: the request has
// not started, and Phoenix builds its URL from the future's path and its RequestOpts' query then.
//   - path: the future holds it as a borrowed &str (ptr at +0x20, len at +0x28, checked per build in
//     http_install). A new path is put there as Cinder's own copy, leaked on purpose (the future may
//     read it on every attempt, and nothing says when it is done with it). It never holds a query.
//   - query: RequestOpts' Vec<(String, String)> (+0xd0) is replaced by a new one built with Phoenix's
//     own allocator (rust_alloc), exactly as its query helper builds one, so Phoenix drops it as its
//     own. The old Vec and its Strings are left alone, leaked: Phoenix memory is never freed here.
// The same method and the account's API host: the path is appended to Phoenix's API base, and url_ok
// allows only an API path. Anything doubtful leaves the request as it was.
using RustAlloc = void* (*)(size_t size, size_t align);
RustAlloc g_rust_alloc = nullptr;
bool g_url_rewrites = false;   // http_install: the offsets above checked, rust_alloc found

// A String {cap, ptr, len} of s in Phoenix's heap (as its query helper allocates one: align 1).
bool rust_string(const std::string& s, uint64_t* out) {
    out[0] = s.size(); out[2] = s.size();
    if (s.empty()) { out[1] = 1; return true; }   // dangling, never freed (cap 0)
    void* p = g_rust_alloc(s.size(), 1);
    if (!p) return false;
    memcpy(p, s.data(), s.size());
    out[1] = (uint64_t)p;
    return true;
}

// The new query Vec {cap, ptr, len} of 0x30-byte (key, value) pairs, in Phoenix's heap.
bool rust_query(const std::vector<std::pair<std::string, std::string>>& pairs, uint64_t* vec) {
    vec[0] = 0; vec[1] = 8; vec[2] = 0;   // empty: dangling, never freed
    if (pairs.empty()) return true;
    uint64_t* e = (uint64_t*)g_rust_alloc(pairs.size() * 48, 8);
    if (!e) return false;
    for (size_t i = 0; i < pairs.size(); i++)
        if (!rust_string(pairs[i].first, e + i * 6) || !rust_string(pairs[i].second, e + i * 6 + 3)) return false;   // (leaks on OOM)
    vec[0] = pairs.size(); vec[1] = (uint64_t)e; vec[2] = pairs.size();
    return true;
}

// Points the future's path at path/len (when path) and puts vec in its RequestOpts' query (when
// opts). No C++ objects here.
bool set_url(uint8_t* self, const char* path, size_t len, uint8_t* opts, const uint64_t* vec) {
    SEH_TRY {
        if (path) {
            *(const char**)(self + 0x20) = path;
            *(size_t*)(self + 0x28) = len;
        }
        if (opts) memcpy(opts + kOptsQuery, vec, 24);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Asks the "url:" handlers about r (r->url is what they are shown: its path and the query read from
// opts, nullptr when it could not be read) and puts their URL in the request.
void rewrite_url(uint8_t* self, Req* r, const std::string& key, uint8_t* opts) {
    std::string url = cinder_js_http(key, r->url, 0, std::string());
    if (url.empty() || url == r->url) return;
    static std::atomic<int> logged{0};   // Phoenix's HTTP tasks run on several threads
    auto refuse = [&](const char* why) { if (logged++ < 10) vp_log("http: %s: URL not replaced (%s)", cinder_log_route(r->route).c_str(), why); };
    if (!url_ok(url)) return refuse("not an API path");
    size_t q = url.find('?');
    std::string path = url.substr(0, q), query = q == std::string::npos ? std::string() : url.substr(q);
    size_t oq = r->url.find('?');
    std::string old_query = oq == std::string::npos ? std::string() : r->url.substr(oq);
    bool new_path = path != r->path, new_query = query != old_query;
    if (token_guard::route_is_private(r->method, path)) return refuse("a sign-in route");
    std::vector<std::pair<std::string, std::string>> pairs;
    if (new_query && !opts) return refuse("its query could not be read");
    // RequestOpts has a flag for adding the query to the URL at all (+0x295 on 2.0.101321, not
    // followed further): a request that had none may not have it set, so none is added.
    if (new_query && old_query.empty()) return refuse("it had no query");
    if (new_query && !parse_query(query, &pairs)) return refuse("query not representable");
    // The request still holds what the handlers were shown.
    Req now;
    if (!read_req(self, &now) || now.path != r->path || (opts && read_query(self) != old_query))
        return refuse("the request changed");
    uint64_t vec[3] = {0, 8, 0};
    if (new_query && !rust_query(pairs, vec)) return refuse("out of memory");
    char* buf = nullptr;
    if (new_path) {
        buf = (char*)HeapAlloc(GetProcessHeap(), 0, path.size());
        if (!buf) return refuse("out of memory");
        memcpy(buf, path.data(), path.size());
    }
    if (!set_url(self, buf, path.size(), new_query ? opts : nullptr, vec)) {
        if (buf) HeapFree(GetProcessHeap(), 0, buf);
        return refuse("write failed");
    }
    if (logged++ < 10) vp_log("http: %s: URL replaced (%s%s)", cinder_log_route(r->route).c_str(), new_path ? "path" : "", new_query ? (new_path ? ", query" : "query") : "");
    // A raised limit: the response is cut back to the old one (hook_poll).
    long from = query_limit(old_query), to = query_limit(query);
    std::string after;
    if (new_query && from && to > from) {
        r->limit_from = from;
        r->limit_tail = query_value(old_query, "after", &after);
    }
    r->asked = r->url;
    r->url = url;
    r->path = path;
}

constexpr uint32_t kRestHoldMs = 10000;   // as long as a READY waits for the plugins (core/js_lock.h)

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
            r.request_id = cinder_http_request_id(r.route);
            // A request that a protecting plugin guards, while the plugins still start: it waits for
            // them (at most kRestHoldMs), and is blocked if they still haven't started by then.
            // Only this Phoenix worker waits, holding no lock of Cinder's (core/rest_hold.h).
            bool held_back = false;
            if (rest_hold_for(r.route, [](const char* n) { return cinder_plugin_enabled(n, false); }) && cinder_js_starting()) {
                const uint64_t t0 = plat::now_ms();
                held_back = !cinder_js_wait_started(kRestHoldMs);
                vp_log("http: %s held %llu ms for the plugins to start%s", cinder_log_route(r.route).c_str(),
                       (unsigned long long)(plat::now_ms() - t0), held_back ? "; they haven't: blocked" : "");
            }
            std::string bkey = "block:" + r.route;
            // URL rewrites: GET only (the only use; other methods carry Phoenix's body to the path).
            std::string ukey = "url:" + r.route;
            bool rewrite = g_url_rewrites && r.method == "GET" && cinder_js_wants(ukey);
            bool hooked = rewrite || cinder_js_wants(bkey) || cinder_js_wants("req:" + r.route) || cinder_js_wants("res:" + r.route);
            // Only GETs carry a query here; other hooked requests (a message sent) skip it.
            uint8_t* opts = nullptr;
            r.url = hooked && r.method == "GET" ? r.path + read_query(self, &opts) : r.path;
            r.blocked = held_back || (cinder_js_wants(bkey) && cinder_js_http(bkey, r.url, 0, std::string()) == "BLOCK");
            static std::atomic<int> logged{0};
            if (r.blocked && logged++ < 3) vp_log("http: blocked %s", cinder_log_route(r.route).c_str());
            Req* kept = nullptr;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (g_reqs.size() < 4096)   // (unordered_map nodes stay put, so `req` survives other inserts)
                    kept = &(g_reqs[self] = std::move(r));
            }
            req = kept;
            // Only a request that is kept: its response is cut back here if the URL raised its
            // limit, so with the table full the URL stays as Phoenix built it. Only this poll uses
            // the entry until it ends, so it is changed outside the lock.
            if (rewrite && kept && !kept->blocked) rewrite_url(self, kept, ukey, opts);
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
        bool js = cinder_js_wants(key) && !token_guard::key_is_private(key, req->url);   // (not even copied then)
        if (js || req->limit_from) {
            uint64_t* body = (uint64_t*)((uint8_t*)out + 0x68);
            int status = *(uint16_t*)((uint8_t*)out + 0x60);
            std::string text;
            if (copy_bytes(body, &text)) {
                std::string res = js ? cinder_js_http(key, req->url, status, text, req->asked, req->request_id) : std::string();
                // A raised limit: Phoenix gets no more than it asked for, even when the handlers
                // timed out or their plugin stopped (the first items: the page it asked for).
                std::string cut;
                if (req->limit_from && json_array_cut(res.empty() ? text : res, (size_t)req->limit_from, req->limit_tail, &cut)) {
                    static std::atomic<int> clogged{0};
                    if (clogged++ < 5)
                        vp_log("http: %s page cut back to limit=%ld%s", cinder_log_route(req->route).c_str(), req->limit_from, req->limit_tail ? " (oldest)" : "");
                    res = std::move(cut);
                }
                if (!res.empty() && !set_bytes(body, res)) {
                    static std::atomic<int> failed{0};
                    if (failed++ < 5) vp_log("http: ERROR %s: the answer Cinder said could not be put in; Phoenix gets it as it came", cinder_log_route(req->route).c_str());
                }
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
    // A message sent or edited, or a new post: checked by MessageLogger's guard even when no plugin listens.
    bool message = req->route == "PATCH /channels/:id/messages/:id" || req->route == "POST /channels/:id/messages" ||
                   req->route == "POST /channels/:id/threads";   // (a forum post brings its first message)
    bool js = cinder_js_wants(key);
    if (js && token_guard::key_is_private(key, req->url)) {   // its body isn't even copied; that somebody logs out is told
        if (token_guard::key_is_logout(key, req->url)) cinder_js_http(key, req->url, 0, std::string());
        js = false;
    }
    const bool volumes = volume_limit::is_settings(req->method, req->path);
    if (!js && !message && !volumes) return r;
    if ((uint8_t)out[1] != 1) {   // no body (or a stream): handlers only observe the request
        if (js) cinder_js_http(key, req->url, 0, std::string(), {}, req->request_id);
        return r;
    }
    uint64_t* body = (uint64_t*)(out + 2);
    std::string text;
    if (!copy_bytes(body, &text)) return r;
    std::string res = js ? cinder_js_http(key, req->url, 0, text, {}, req->request_id) : std::string();
    // Refused: no request at all, where encode_body() can be made to fail. Else "{}" goes, which Discord turns down.
    if (res == "{}" && g_can_fail && http_guard_user_sent(key)) {
        if (BytesDrop drop = bytes_drop(body)) {
            drop((void*)body[3], (const uint8_t*)body[1], (size_t)body[2]);
            http_refuse::make_error(out);
            static std::atomic<int> refused{0};
            if (refused++ < 5) vp_log("http: %s refused, no request was made", cinder_log_route(req->route).c_str());
            return r;
        }
    }
    // Last word: no history text Cinder wrote into a message may reach Discord (logger.cpp).
    if (message) {
        std::string clean = msglog_guard_outgoing(req->method, req->path, res.empty() ? text : res);
        if (!clean.empty()) res = std::move(clean);
    }
    // No volume over 200 reaches Discord, also when JavaScript was cut off or VolumeBooster is off (core/volume_limit.h).
    if (volumes) {
        volume_limit::Answer limited = volume_limit::last(req->method, req->path, text, res);
        static std::atomic<int> told{0};
        if ((limited.changed || limited.unread) && told++ < 20) {
            if (limited.unread) vp_log("http: settings whose volumes can't be read, sent as they are");
            else vp_log("http: %d volume(s) over 200%% sent as 200%%", limited.changed);
        }
        if (limited.changed) res = std::move(limited.body);
    }
    // (not replaced: the request goes as Phoenix built it. Rare (set_bytes logs why); an error in
    // the log, never silent.)
    if (!res.empty() && !set_bytes(body, res)) {
        static std::atomic<int> failed{0};
        if (failed++ < 5) vp_log("http: ERROR %s: the body Cinder said could not be put in; it goes as Phoenix built it", cinder_log_route(req->route).c_str());
    }
    return r;
}
}  // namespace

// For core/rest.cpp: polls a request future without the plugin hooks (Cinder's own requests),
// and the pieces it needs to build and free one.
void* cinder_rest_poll_raw(int64_t* out, uint8_t* future, void* cx) { return g_poll(out, future, cx); }
const void* cinder_bytes_static_vtable() { return g_static_vtable; }
// The drop function of a Bytes {vtable, ptr, len, data}, or null when its vtable or drop is not in
// Phoenix's image (core/gateway_out.cpp checks a frame's payload with it before dropping it).
void* cinder_bytes_drop_checked(const uint64_t* b) { return (void*)bytes_drop(b); }
#ifdef __linux__
void cinder_http_diag_report() {
    vp_log("diag:   %zu changed HTTP bodies held by Discord, %.1f MB", owned_body::g_bodies.load(), (double)owned_body::g_bytes.load() / 1e6);
}
#endif
uint32_t cinder_rest_future_size() { return g_state_off ? g_state_off + 8 : 0; }
bool cinder_url_rewrites_on() { return g_url_rewrites; }
bool cinder_rest_hooks_on() { return g_poll != nullptr && g_drop != nullptr; }
// The body of a request passes here too: without it a message goes out as it was typed.
bool cinder_rest_bodies_on() { return cinder_rest_hooks_on() && g_encode != nullptr; }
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
    // cinder-scan gives rest_opts_size only when an unstarted future holds its path and &RequestOpts
    // where read_req and linux_rest::new_request have them.
    int64_t opts_size = cinder_field("rest_opts_size", 0);   // unsized: no query, no rewrites
    if (g_state_off && request_opts::known(opts_size)) g_opts_off = linux_rest::kFutureOpts;
    g_rust_alloc = (RustAlloc)cinder_symbol_opt("rust_alloc");
    g_url_rewrites = g_opts_off && g_rust_alloc;
    vp_log("http: request options at future+%#zx (%#llx bytes), URL rewrites %s", g_opts_off,
           (long long)(opts_size > 0 ? opts_size : 0), g_url_rewrites ? "on" : "off");
#else
    // The future's state offset: rest_request sets it to 0 with `mov byte [rax+off], 0` (C6 80 off32 00).
    // rest_request is a 0x5c-byte shim on 2.0.101321, 101652 and 101989, ending in `add rsp, imm32;
    // ret` (48 81 C4 imm32 C3): both scans stay inside it, up to that ret (0x70 bytes at most).
    if (uint8_t* req = cinder_symbol("rest_request")) {
        int len = 0;
        for (int i = 0; i + 8 <= 0x70 && !len; i++)
            if (req[i] == 0x48 && req[i + 1] == 0x81 && req[i + 2] == 0xC4 && req[i + 7] == 0xC3) len = i + 8;
        if (!len) vp_log("http: rest_request does not end where its shim does, request state not read");
        for (int i = 0; i + 7 <= len && !g_state_off; i++)
            if (req[i] == 0xC6 && req[i + 1] == 0x80 && req[i + 6] == 0x00) memcpy(&g_state_off, req + i + 2, 4);
        // Where it puts its arguments in the future (2.0.101321, 101652, 101989):
        //   path ptr and len (r8, r9) at +0x20 and +0x28; Option<&Value> (r11) at +0x38 and &RequestOpts
        //   (r10) at +0x30, both loaded from the stack arguments first.
        // &RequestOpts is the 6th argument, the higher stack slot. The query and URL rewrites need all of
        // it as read_req reads it; anything else turns them off.
        int32_t d10 = 0, d11 = 0;
        int s8 = -1, s9 = -1, s10 = -1, s11 = -1;
        for (int i = 0; i + 8 <= len; i++) {
            if (req[i] == 0x4C && req[i + 1] == 0x8B && req[i + 3] == 0x24 && (req[i + 2] == 0x94 || req[i + 2] == 0x9C))
                if (!(req[i + 2] == 0x94 ? d10 : d11)) memcpy(req[i + 2] == 0x94 ? &d10 : &d11, req + i + 4, 4);
            if (req[i] == 0x4C && req[i + 1] == 0x89) {
                int* at = req[i + 2] == 0x40 ? &s8 : req[i + 2] == 0x48 ? &s9 : req[i + 2] == 0x50 ? &s10 : req[i + 2] == 0x58 ? &s11 : nullptr;
                if (at && *at == -1) *at = req[i + 3];
            }
        }
        int opts = d10 > d11 ? s10 : s11;
        int64_t opts_size = cinder_field("rest_opts_size", 0);   // unsized: no rewrites
        if (s8 == 0x20 && s9 == 0x28 && d10 && d11 && d10 != d11 && opts >= 0x08 && opts < 0x40 && !(opts & 7) &&
            opts != 0x20 && opts != 0x28 && request_opts::known(opts_size))
            g_opts_off = (size_t)opts;
        g_rust_alloc = (RustAlloc)cinder_symbol_opt("rust_alloc");
        g_url_rewrites = g_opts_off && g_rust_alloc;
        vp_log("http: request options at future+%#zx (path +%#x/+%#x, options %#llx bytes), URL rewrites %s",
               g_opts_off, s8, s9, (long long)opts_size, g_url_rewrites ? "on" : "off");
    }
#endif
    if (!g_static_vtable || !g_state_off) {
        vp_log("http: %s not found, REST hooks off", g_static_vtable ? "request future state" : "bytes STATIC_VTABLE");
        return;
    }
#ifdef __linux__
    vp_log("http: a changed body is %s", owned_body::learn(g_static_vtable) ? "freed when Discord is done with it" : "never freed (the static Bytes' code is new)");
#endif
#ifndef __linux__
    // (read before the hook below changes its first bytes)
    if (const uint8_t* encode = cinder_symbol("rest_encode_body")) {
        g_can_fail = http_refuse::has_text_error(encode, http_refuse::kCodeSize);
        vp_log("http: a refused message %s", g_can_fail ? "makes no request" : "goes out as an empty one (encode's error is new)");
    }
#endif
    cinder_hook("rest_future_poll", (void*)&hook_poll, (void**)&g_poll);
    cinder_hook("rest_future_drop", (void*)&hook_drop, (void**)&g_drop);
    cinder_hook("rest_encode_body", (void*)&hook_encode, (void**)&g_encode);
}
