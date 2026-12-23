// Gateway hooks on macOS/arm64 (symbols: patcher/mac_symbols.py gateway_parsers, and
// patcher/mac_ui_symbols.py's gateway section; ABI notes in docs/mac-ui-abi.md, "Gateway"):
//   - inbound: the two text-frame parsers. On Windows they are fn(out, ptr, len); on arm64 Rust
//     returns the parsed value through x8 (sret) and takes ptr, len in x0, x1. The thunks below
//     move x8 into the first argument, so the detours share the Windows signature and
//     core/gateway_events.cpp's pipeline.
//   - outgoing: tungstenite's WebSocketContext::buffer_frame, as core/gateway_out.cpp on Windows:
//     JS plugins' `gatewaySend` handlers may replace a command sent to the main gateway.
//   - injection: frames handed to Phoenix's own decode_text on the gateway task (inside
//     on_message), woken right away through the task's select poll, as core/vpcore.cpp on Windows.
//
// The IDENTIFY frame carries the account token: nothing here logs, stores or copies a payload
// anywhere but into Phoenix's own send path. Logs hold the op, lengths and capability bits only.
#include "core/gateway.h"
#include "core/gateway_events.h"
#include "core/gateway_main.h"
#include "core/js.h"
#include "core/symbols.h"
#include "json.hpp"
#include "platform/mac/guard_mac.h"
#include "platform/mac/native_page_mac.h"
#include <MinHook.h>
#include <mach-o/loader.h>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <pthread.h>
#include <string>
#include <time.h>

#include "core/log.h"

extern "C" {
void* g_mac_parse_a_c = nullptr;   // C detours, called by the entry thunks
void* g_mac_parse_b_c = nullptr;
// call_sret(fn, out, ptr, len): calls fn(ptr, len) with out in x8.
void cinder_call_sret(void* fn, void* out, const uint8_t* ptr, size_t len);
void cinder_parse_a_entry();
void cinder_parse_b_entry();
}

// Entry thunks: (x8 = out, x0 = ptr, x1 = len) -> C (x0 = out, x1 = ptr, x2 = len). A tail branch,
// so the C detour returns straight to Phoenix.
asm(R"(
.text
.p2align 2
.globl _cinder_parse_a_entry
_cinder_parse_a_entry:
    mov x2, x1
    mov x1, x0
    mov x0, x8
    adrp x16, _g_mac_parse_a_c@PAGE
    ldr x16, [x16, _g_mac_parse_a_c@PAGEOFF]
    br x16
.globl _cinder_parse_b_entry
_cinder_parse_b_entry:
    mov x2, x1
    mov x1, x0
    mov x0, x8
    adrp x16, _g_mac_parse_b_c@PAGE
    ldr x16, [x16, _g_mac_parse_b_c@PAGEOFF]
    br x16
.globl _cinder_call_sret
_cinder_call_sret:
    mov x16, x0
    mov x8, x1
    mov x0, x2
    mov x1, x3
    br x16
)");

namespace {
void* g_parse_a_orig = nullptr;
void* g_parse_b_orig = nullptr;
bool g_passthru = false;   // CINDER_GW_PASSTHRU=1: hooks only forward (diagnostics)

// Once per thread: where this parser runs (stack size matters: plugins run on it).
void note_thread(const char* which) {
    static thread_local bool seen = false;
    if (seen) return;
    seen = true;
    pthread_t t = pthread_self();
    char name[64] = {};
    pthread_getname_np(t, name, sizeof name);
    uint8_t* top = (uint8_t*)pthread_get_stackaddr_np(t);
    size_t size = pthread_get_stacksize_np(t);
    vp_log("gateway: %s runs on thread '%s', sp %p, stack %p-%p (%zu KB, %zu KB left)", which, name, (void*)&name,
           (void*)(top - size), (void*)top, size >> 10, (size_t)((uint8_t*)&name - (top - size)) >> 10);
}

void parse_a_c(void* out, const uint8_t* ptr, size_t len) {
    note_thread("parse_a");
    if (g_passthru) return cinder_call_sret(g_parse_a_orig, out, ptr, len);
    if (const std::string* r = cinder_gateway_frame(ptr, len)) return cinder_call_sret(g_parse_a_orig, out, (const uint8_t*)r->data(), r->size());
    cinder_call_sret(g_parse_a_orig, out, ptr, len);
}
void parse_b_c(void* out, const uint8_t* ptr, size_t len) {
    note_thread("parse_b");
    if (g_passthru) return cinder_call_sret(g_parse_b_orig, out, ptr, len);
    if (const std::string* r = cinder_gateway_frame(ptr, len)) return cinder_call_sret(g_parse_b_orig, out, (const uint8_t*)r->data(), r->size());
    cinder_call_sret(g_parse_b_orig, out, ptr, len);
}

// A hook on a function that returns through x8, entered as c_fn(out, x0, x1, ...); *orig becomes
// a thunk calling the original the same way. The thunk exists before the hook is enabled (Phoenix
// may call it right away on another thread).
bool hook_sret(const char* name, void* c_fn, void** orig) {
    uint8_t* target = cinder_symbol(name);
    void* entry = target ? mac_sret_entry(c_fn) : nullptr;
    if (!entry) return false;
    void* tramp = nullptr;
    MH_STATUS st = MH_CreateHook(target, entry, &tramp);
    if (st == MH_OK) {
        *orig = mac_sret_thunk(tramp);
        st = *orig ? MH_EnableHook(target) : MH_ERROR_MEMORY_ALLOC;
        if (st != MH_OK) MH_RemoveHook(target);
    }
    vp_log("hook %s @ +%#llx: %s", name, (unsigned long long)(target - cinder_exe_base()), MH_StatusToString(st));
    if (st != MH_OK) *orig = nullptr;
    return st == MH_OK;
}

// ------------------------------------------------------------------ outgoing frames
// buffer_frame(x8 = out, x0 = &mut WebSocketContext, x1 = stream, x2 = &Frame). The Frame's payload
// is bytes::Bytes {vtable, ptr, len, data} at +0, unmasked. A replaced payload is a Bytes over our
// own buffer with bytes' STATIC_VTABLE (its drop is a bare `ret`). Phoenix's Bytes drop takes the
// data word itself (Bytes::drop does `ldr x0, [x0]` first), as on Windows.
using BufferFrame = void (*)(void* out, void* self, void* stream, uint64_t* frame);   // through a sret thunk
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
BufferFrame g_bf_orig[2] = {};
const void* g_static_vtable = nullptr;
MainGateway g_main;
// Replacement payloads stay alive for a while after the call: tungstenite hands the frame back
// inside a WriteBufferFull error (to retry later) instead of copying it. Wiped when dropped.
std::mutex g_sent_mu;
std::deque<std::string> g_sent;
constexpr size_t kSentKept = 8;

// "{"op":N," -> N, or -1.
int op_of(const uint8_t* p, size_t n) {
    if (n < 8 || memcmp(p, "{\"op\":", 6) != 0) return -1;
    int op = 0;
    size_t i = 6;
    for (; i < n && i < 10 && p[i] >= '0' && p[i] <= '9'; i++) op = op * 10 + (p[i] - '0');
    return (i > 6 && i < n && p[i] == ',') ? op : -1;
}

// Which bits of d.capabilities a rewrite changed (0: none or no capabilities). Never logs text.
unsigned long long capability_change(const uint8_t* before, size_t n, const std::string& after) {
    using nlohmann::json;
    json a = json::parse(before, before + n, nullptr, false), b = json::parse(after, nullptr, false);
    auto caps = [](const json& f) -> unsigned long long {
        if (!f.is_object() || !f.contains("d") || !f["d"].is_object()) return 0;
        const json& c = f["d"].value("capabilities", json());
        return c.is_number_integer() ? c.get<unsigned long long>() : 0;
    };
    return caps(a) ^ caps(b);
}

void buffer_frame(int which, void* out, void* self, void* stream, uint64_t* frame) {
    BufferFrame orig = g_bf_orig[which];
    uint64_t f[3];
    uint8_t head[10];
    if (!mac_safe_read(f, frame, sizeof f) || !f[1] || f[2] < 2 || !mac_safe_read(head, (void*)f[1], f[2] < sizeof head ? f[2] : sizeof head))
        return orig(out, self, stream, frame);
    if (gateway_close_code(head[0], f[2])) cinder_js_gateway_closed(self);
    const uint8_t* ptr = (const uint8_t*)f[1];
    size_t len = (size_t)f[2];
    int op = op_of(head, len < sizeof head ? len : sizeof head);
    if (op < 0) return orig(out, self, stream, frame);
    cinder_js_gateway_sent(self, op, ptr, len);
    bool began = false;
    const bool main = g_main.sends(self, op, ptr, len, &began);
    if (began) vp_log("gateway out: main gateway is %p (op %d, %zu bytes)", self, op, len);
    if (!main) return orig(out, self, stream, frame);
    if (!g_static_vtable) {
        if (op == 2 || op == 3) cinder_js_presence_unchecked(op, "a payload can't be replaced on this build");
        if (op == 2) cinder_gateway_identify_sent(ptr, len);   // left as it was
        return orig(out, self, stream, frame);
    }

    std::string res = cinder_js_gateway_out(op, ptr, len);
    if (op == 2) cinder_gateway_identify_sent(res.empty() ? ptr : (const uint8_t*)res.data(), res.empty() ? len : res.size());
    if (res.empty()) return orig(out, self, stream, frame);
    if (op == 2) {
        unsigned long long changed = capability_change(ptr, len, res);
        vp_log("gateway out: op 2 rewritten, %zu -> %zu bytes, capability bits changed: %#llx", len, res.size(), changed);
    } else {
        vp_log("gateway out: op %d rewritten, %zu -> %zu bytes", op, len, res.size());
    }
    const uint8_t* buf;
    {
        std::lock_guard<std::mutex> lk(g_sent_mu);
        g_sent.push_back(std::move(res));
        buf = (const uint8_t*)g_sent.back().data();
        size_t n = g_sent.back().size();
        ((BytesDrop)((void**)frame[0])[4])((void*)frame[3], ptr, len);   // drop the old payload
        frame[0] = (uint64_t)g_static_vtable;
        frame[1] = (uint64_t)buf;
        frame[2] = n;
        frame[3] = 0;
        while (g_sent.size() > kSentKept) {
            std::string& old = g_sent.front();
            volatile char* p = old.data();
            for (size_t i = 0; i < old.size(); i++) p[i] = 0;
            g_sent.pop_front();
        }
    }
    orig(out, self, stream, frame);
}
void buffer_frame_a(void* out, void* self, void* stream, uint64_t* frame) { buffer_frame(0, out, self, stream, frame); }
void buffer_frame_b(void* out, void* self, void* stream, uint64_t* frame) { buffer_frame(1, out, self, stream, frame); }

// bytes' STATIC_VTABLE, from static_clone: `stp x2, xzr, [x8, #0x10]; adrp x9, P; add x9, x9, #O`.
const void* static_vtable() {
    const uint32_t* c = (const uint32_t*)cinder_symbol("bytes_static_clone");
    if (!c || c[0] != 0xa9017d02u) return nullptr;   // stp x2, xzr, [x8, #0x10]
    uint32_t adrp = c[1], add = c[2];
    if ((adrp & 0x9f00001fu) != 0x90000009u || (add & 0xffc003ffu) != 0x91000129u) return nullptr;
    int64_t pages = (int64_t)(((adrp >> 29) & 3) | (((adrp >> 5) & 0x7ffff) << 2));
    if (pages & (1 << 20)) pages -= 1 << 21;
    uint64_t base = ((uint64_t)(c + 1) & ~0xfffull) + (uint64_t)(pages << 12);
    return (const void*)(base + ((add >> 10) & 0xfff));
}

// ------------------------------------------------------------------ injection
// on_message(x8 = out, x0 = transport, x1 = ptr, x2 = nbytes, x3 = a5, x4 = a6) runs on the
// gateway task for every inbound websocket message; decode_text(x8 = out, x0 = transport, x1 = ptr,
// x2 = len, x3 = a5, x4 = a6) decodes one uncompressed text frame into the transport's event
// queue. Queued frames are decoded inside on_message with that call's transport and trailing
// arguments (gateway_poll passes the same a5/a6 to both).
using OnMessage = void (*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
using DecodeText = void (*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
using WsNext = void (*)(void* out, void* state, void* cx);
OnMessage g_on_message_orig = nullptr;
DecodeText g_decode_text = nullptr;
WsNext g_ws_next_orig = nullptr;
std::mutex g_inject_mu;
std::deque<std::string> g_inject_queue;
bool g_probe = false;   // CINDER_GW_PROBE=1: log on_message's first calls (pointer and length only)

bool inject_pending() { std::lock_guard<std::mutex> lk(g_inject_mu); return !g_inject_queue.empty(); }

void decode_one(void* transport, const std::string* f, uint64_t a5, uint64_t a6, bool* ok) {
    alignas(16) static thread_local uint8_t out[0x400];
    memset(out, 0, sizeof out);
    cinder_gateway_set_injecting(true);
    *ok = mac_guarded([&] { g_decode_text(out, transport, (const uint8_t*)f->data(), f->size(), a5, a6); });
    cinder_gateway_set_injecting(false);
}

void drain_injected(void* transport, uint64_t a5, uint64_t a6) {
    std::deque<std::string> q;
    { std::lock_guard<std::mutex> lk(g_inject_mu); q.swap(g_inject_queue); }
    for (std::string& f : q) {
        // the decoded event may borrow from the text, so it lives in the same ring as rewrites
        const std::string* kept = cinder_gateway_keep(std::move(f));
        bool ok = false;
        decode_one(transport, kept, a5, a6, &ok);
        vp_log("inject: %s %zu bytes%s", cinder_gateway_event_name((const uint8_t*)kept->data(), kept->size()).c_str(), kept->size(),
               ok ? "" : " FAILED");
    }
}

// ---- instant delivery. Queued frames are decoded inside on_message, which only runs when the
// gateway task receives a websocket message. gateway_ws_next(x8 = out, x0 = &state, x1 = cx) is the
// task's select poll over its merged input (the websocket and internal commands). When frames are
// queued and it has nothing, it returns an empty binary message instead; on_message recognises it
// by its data pointer, decodes the queued frames and reports "no event", so the task processes
// them exactly as if they had arrived with a real message. The task is woken through its Waker
// (Context's first field -> Waker), see capture_waker. The result layout is the Windows one
// (docs/mac-ui-abi.md, Gateway): Pending -2; Ready(websocket message) 26, kind Binary 3, then the
// message's Vec<u8> {cap, ptr, len}.
constexpr int64_t kWsPending = -2, kWsMessage = 26, kMsgBinary = 3;
static const uint8_t kEmptyMessage[1] = {0};      // dangling-but-valid pointer of the empty message
std::atomic<bool> g_empty_sent{false};
std::atomic<uint64_t> g_empty_at{0};
uint8_t* g_exe_lo = nullptr;
uint8_t* g_exe_hi = nullptr;

uint64_t now_ms() { return clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000000; }

// We keep our own reference to the task's waker (RawWakerVTable { clone, wake, wake_by_ref, drop }),
// so waking it later from another thread can never touch a freed task. Phoenix's (tokio) waker
// clone returns RawWaker in x0:x1 as (its own vtable, the same data pointer); any other waker is
// not owned and not woken (the frames then wait for the next real message).
std::mutex g_wake_mu;
void* g_wake_data = nullptr;
void** g_wake_vt = nullptr;

bool in_exe(void* p) { return (uint8_t*)p >= g_exe_lo && (uint8_t*)p < g_exe_hi; }

bool read_waker(void* cx, void*& data, void**& vt) {
    void** waker = *(void***)cx;   // &Waker = RawWaker { data, vtable } in some order
    if (!waker) return false;
    void* a = waker[0];
    void* b = waker[1];
    if (in_exe(b) && !in_exe(a)) { data = a; vt = (void**)b; return true; }
    if (in_exe(a) && !in_exe(b)) { data = b; vt = (void**)a; return true; }
    return false;
}

void capture_waker(void* cx) {
    void* data;
    void** vt;
    if (!read_waker(cx, data, vt)) return;
    static void** rejected = nullptr;   // a waker kind whose clone did not behave as expected
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if ((data == g_wake_data && vt == g_wake_vt) || vt == rejected) return;
    if (((void** (*)(void*))vt[0])(data) != vt) {   // a reference may have leaked; never try this kind again
        rejected = vt;
        vp_log("inject: gateway waker not recognised, instant delivery off");
        return;
    }
    if (g_wake_vt) ((void (*)(void*))g_wake_vt[3])(g_wake_data);
    g_wake_data = data;
    g_wake_vt = vt;
}

void wake_gateway() {
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if (g_wake_vt) ((void (*)(void*))g_wake_vt[2])(g_wake_data);
}

std::atomic<int> g_probe_msgs{0};

void ws_next_c(void* out, void* state, void* cx) {
    g_ws_next_orig(out, state, cx);
    capture_waker(cx);
    int64_t* q = (int64_t*)out;
    if (q[0] != kWsPending || !inject_pending()) return;
    if (g_empty_sent && now_ms() - g_empty_at < 5000) return;   // one in flight
    q[0] = kWsMessage; q[1] = kMsgBinary;                       // Ready(message: Binary(Vec { cap, ptr, len }))
    q[2] = 0; q[3] = (int64_t)(uintptr_t)kEmptyMessage; q[4] = 0; q[5] = 0;   // cap 0: never freed
    g_empty_sent = true;
    g_empty_at = now_ms();
}

void on_message_c(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6) {
    if (g_probe && g_probe_msgs.fetch_add(1) < 12) vp_log("gateway probe: on_message ptr %#llx, %zu bytes", (unsigned long long)p, n);
    if (inject_pending() && g_decode_text) drain_injected(transport, a5, a6);
    if (p == kEmptyMessage) {   // ours (see ws_next_c): nothing of its own to decode
        g_empty_sent = false;
        *(int64_t*)out = -1;    // None
        return;
    }
    g_on_message_orig(out, transport, p, n, a5, a6);
}

// The executable's address range (its segments), for telling a waker's vtable from its data.
void exe_range() {
    const mach_header_64* h = (const mach_header_64*)cinder_exe_base();
    if (!h || h->magic != MH_MAGIC_64) return;
    const uint8_t* lc = (const uint8_t*)(h + 1);
    uint64_t text_vm = 0, lo = UINT64_MAX, hi = 0;
    for (uint32_t i = 0; i < h->ncmds; i++, lc += ((const load_command*)lc)->cmdsize) {
        const load_command* c = (const load_command*)lc;
        if (c->cmd != LC_SEGMENT_64) continue;
        const segment_command_64* s = (const segment_command_64*)c;
        if (strcmp(s->segname, "__PAGEZERO") == 0) continue;
        if (strcmp(s->segname, "__TEXT") == 0) text_vm = s->vmaddr;
        if (s->vmaddr < lo) lo = s->vmaddr;
        if (s->vmaddr + s->vmsize > hi) hi = s->vmaddr + s->vmsize;
    }
    if (hi <= lo) return;
    g_exe_lo = (uint8_t*)h + (lo - text_vm);
    g_exe_hi = (uint8_t*)h + (hi - text_vm);
}

void install_inject() {
    uint8_t* decode = cinder_symbol_opt("gateway_decode_text");
    if (!decode || !cinder_symbol_opt("gateway_on_message")) {
        vp_log("inject: gateway_decode_text or gateway_on_message missing, injection off");
        return;
    }
    exe_range();
    g_decode_text = (DecodeText)mac_sret_thunk(decode);
    if (!g_decode_text || !hook_sret("gateway_on_message", (void*)&on_message_c, (void**)&g_on_message_orig)) {
        g_decode_text = nullptr;
        vp_log("inject: on_message not hooked, injection off");
        return;
    }
    if (!g_exe_lo || !cinder_symbol_opt("gateway_ws_next") ||
        !hook_sret("gateway_ws_next", (void*)&ws_next_c, (void**)&g_ws_next_orig))
        vp_log("inject: no instant delivery, injected events wait for the next gateway message");
}
}  // namespace

bool gateway_can_inject() { return g_on_message_orig && g_decode_text; }

void gateway_inject(std::string frame) {
    { std::lock_guard<std::mutex> lk(g_inject_mu); g_inject_queue.push_back(std::move(frame)); }
    wake_gateway();
}

void gateway_out_install() {
    static bool done = false;   // (early, before the plugins are loaded: platform/mac/main_mac.cpp)
    if (done) return;
    done = true;
    // From here an IDENTIFY that doesn't pass the hook (not in yet, or not made) leaves unchanged:
    // the READY after it is partial (core/ready_watch.h).
    cinder_gateway_identify_watched();
    g_static_vtable = static_vtable();
    if (!g_static_vtable) { vp_log("gateway out: bytes STATIC_VTABLE not found, outgoing rewrites off"); return; }
    void* fns[2] = {(void*)&buffer_frame_a, (void*)&buffer_frame_b};
    const char* names[2] = {"ws_buffer_frame_a", "ws_buffer_frame_b"};
    int n = 0;
    for (int i = 0; i < 2; i++) {
        if (!cinder_symbol_opt(names[i])) { vp_log("gateway out: %s missing", names[i]); continue; }
        if (hook_sret(names[i], fns[i], (void**)&g_bf_orig[i])) n++;
    }
    vp_log("gateway out: %d of 2 websocket send paths hooked", n);
}

void gateway_mac_install() {
    const char* mode = getenv("CINDER_GW_PASSTHRU");
    g_passthru = mode != nullptr;
    g_probe = getenv("CINDER_GW_PROBE") != nullptr;
    g_mac_parse_a_c = (void*)&parse_a_c;
    g_mac_parse_b_c = (void*)&parse_b_c;
    cinder_hook("gateway_parse_a", (void*)&cinder_parse_a_entry, &g_parse_a_orig);
    cinder_hook("gateway_parse_b", (void*)&cinder_parse_b_entry, &g_parse_b_orig);
    if (g_passthru) return;
    gateway_out_install();
    install_inject();
}
