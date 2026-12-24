// Gateway hooks on Windows ARM64: the port of platform/mac/gateway_mac.cpp (read that first; the
// symbols and their AArch64 shapes are the same). Checked against the stock win-arm64 2.0.101989
// Discord.exe (disassembly at the map's addresses), not run yet:
//   - gateway_parse_a/b(x8 = out, x0 = ptr, x1 = len): x8 is kept, x0/x1 go to from_utf8 untouched.
//   - ws_buffer_frame_a/b(x8 = out, x0 = &mut WebSocketContext, x1 = stream, x2 = &Frame).
//   - gateway_on_message(x8 = out, x0 = transport, x1 = ptr, x2 = nbytes, x3, x4), and
//     gateway_decode_text with the same arguments; gateway_ws_next(x8 = out, x0 = &state, x1 = cx).
//   - bytes_static_clone: here `adrp x9; add x9, x9, #o` come before the `stp x2, xzr, [x8, #0x10]`
//     (the other order on macOS); slot 0 of the decoded vtable is the clone itself.
// What differs from macOS besides that: SEH instead of the Mach guard, the PE image range, and the
// websocket message tag gateway_ws_next returns comes from the map (field ws_message_tag). Without it
// injected frames wait for the next real gateway message instead of waking the task.
//
// CINDER_ARM64_HOOKS (abi_arm64.h): off installs nothing; passthru hooks the same functions, only
// forwards, and logs counts and kinds (event names, op numbers, lengths, ws_next's result tags);
// on is the full behaviour. The IDENTIFY frame carries the account token: nothing here logs, stores
// or copies a payload anywhere but into Phoenix's own send path and Cinder's core, as on x64 and the Mac.
#if defined(_M_ARM64)
#include "platform/win_arm64/abi_arm64.h"
#include "platform/win_arm64/gateway_frame.h"
#include "core/gateway.h"
#include "core/gateway_events.h"
#include "core/gateway_main.h"
#include "core/identify_state.h"
#include "core/hook_batch.h"
#include "core/js.h"
#include "core/symbols.h"
#include "json.hpp"
#include <windows.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <deque>
#include <mutex>
#include <optional>
#include <string>

#include "core/log.h"

namespace {
using Parse = void (*)(void* out, const uint8_t* ptr, size_t len);   // Windows-shaped thunks
Parse g_parse_a_orig = nullptr;
Parse g_parse_b_orig = nullptr;
bool g_pass = false;
// Which parts really run (on, not passthru): for core/js.cpp's hostInfo, so a plugin that needs one
// shows as not available instead of looking as if it worked.
std::atomic<bool> g_events_on{false}, g_send_on{false};
std::atomic<int> g_send_in{0};   // send paths hooked (install_out)

// ---- passthru: what each hook saw, logged at 1..5, then 10, 100, 1000, ...
enum Count { kParseA, kParseB, kSend, kOnMessage, kWsNext, kCounts };
const char* kCountNames[kCounts] = {"parse_a", "parse_b", "buffer_frame", "on_message", "ws_next"};
std::atomic<uint64_t> g_count[kCounts];

bool milestone(uint64_t n) {
    if (n <= 5) return true;
    while (n % 10 == 0) n /= 10;
    return n == 1;
}
void note(Count c, const char* fmt, ...) {
    uint64_t n = ++g_count[c];
    if (!milestone(n)) return;
    char detail[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(detail, sizeof detail, fmt, ap);
    va_end(ap);
    vp_log("arm64 passthru: %s #%llu: %s", kCountNames[c], (unsigned long long)n, detail);
}

// Once per thread: where this parser runs (stack size matters: plugins run on it).
void note_thread(const char* which) {
    static thread_local bool seen = false;
    if (seen) return;
    seen = true;
    ULONG_PTR lo = 0, hi = 0;
    GetCurrentThreadStackLimits(&lo, &hi);
    vp_log("gateway: %s runs on thread %lu, stack %#llx-%#llx (%llu KB, %llu KB left)", which, GetCurrentThreadId(),
           (unsigned long long)lo, (unsigned long long)hi, (unsigned long long)(hi - lo) >> 10,
           (unsigned long long)((ULONG_PTR)&lo - lo) >> 10);
}

void parse(Parse orig, Count c, void* out, const uint8_t* ptr, size_t len) {
    note_thread(kCountNames[c]);
    if (g_pass) {
        note(c, "%zu bytes, %s", len, cinder_gateway_event_name(ptr, len).c_str());
        return orig(out, ptr, len);
    }
    if (const std::string* r = cinder_gateway_frame(ptr, len)) return orig(out, (const uint8_t*)r->data(), r->size());
    orig(out, ptr, len);
}
void parse_a_c(void* out, const uint8_t* ptr, size_t len) { parse(g_parse_a_orig, kParseA, out, ptr, len); }
void parse_b_c(void* out, const uint8_t* ptr, size_t len) { parse(g_parse_b_orig, kParseB, out, ptr, len); }

// ------------------------------------------------------------------ outgoing frames
// The Frame's payload is bytes::Bytes {vtable, ptr, len, data} at +0, unmasked. A replaced payload
// is a Bytes over our own buffer with bytes' STATIC_VTABLE (its drop does nothing). Phoenix's Bytes
// drop (vtable slot 4) takes the data word itself, as on Windows x64 and macOS.
using BufferFrame = void (*)(void* out, void* self, void* stream, uint64_t* frame);   // through a sret thunk
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
BufferFrame g_bf_orig[2] = {};
const void* g_static_vtable = nullptr;
MainGateway g_main;   // which websocket is the main gateway (core/gateway_main.h)
// Replacement payloads stay alive for a while after the call: tungstenite hands the frame back
// inside a WriteBufferFull error (to retry later) instead of copying it. Wiped when dropped.
std::mutex g_sent_mu;
std::deque<std::string> g_sent;
constexpr size_t kSentKept = 8;

// What gateway_frame_out (platform/win_arm64/gateway_frame.h) calls, for one frame.
struct FrameCalls {
    uint64_t* frame;
    BytesDrop drop = nullptr;
    void closed(void* ws) { cinder_js_gateway_closed(ws); }
    void sent(void* ws, int op, const uint8_t* text, size_t len) { cinder_js_gateway_sent(ws, op, text, len); }
    // The old payload is dropped through its own vtable only when that and its drop are in
    // Phoenix's image (as core/gateway_out.cpp on x64): a frame layout that moved leaves it alone.
    bool replaceable() {
        if (!g_static_vtable) return false;
        drop = (BytesDrop)arm64_bytes_drop_checked(frame);
        if (!drop) {
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 3) vp_log("gateway out: a payload's Bytes vtable is not in Phoenix's image, not rewritten");
        }
        return drop != nullptr;
    }
    void presence_unchecked(int op, const char* why) { cinder_js_presence_unchecked(op, why); }
    void identify_sent(const uint8_t* text, size_t len) { cinder_gateway_identify_sent(text, len); }
    std::string out(int op, const uint8_t* text, size_t len) { return cinder_js_gateway_out(op, text, len); }
};

void buffer_frame(int which, void* out, void* self, void* stream, uint64_t* frame) {
    BufferFrame orig = g_bf_orig[which];
    uint64_t f[3];
    uint8_t head[10];
    // (a close frame has 2 bytes and more)
    if (!arm64_safe_read(f, frame, sizeof f) || !f[1] || f[2] < 2 || !arm64_safe_read(head, (void*)f[1], f[2] < sizeof head ? f[2] : sizeof head)) {
        if (g_pass) note(kSend, "path %c: frame not readable as Bytes", 'a' + which);
        return orig(out, self, stream, frame);
    }
    const uint8_t* ptr = (const uint8_t*)f[1];
    size_t len = (size_t)f[2];
    if (g_pass) {
        note(kSend, "path %c, op %d, %zu bytes", 'a' + which, gateway_frame_op(head, len < sizeof head ? len : sizeof head), len);
        return orig(out, self, stream, frame);
    }
    FrameCalls calls{frame};
    int op = -1;
    bool began = false;
    std::string res = gateway_frame_out(g_main, calls, self, head, ptr, len, &op, &began);
    if (began) vp_log("gateway out: main gateway is %p (op %d, %zu bytes)", self, op, len);
    if (res.empty()) return orig(out, self, stream, frame);
    if (op == 2) {
        const unsigned long long changed = identify_capabilities({(const char*)ptr, len}) ^ identify_capabilities(res);   // (0: none)
        vp_log("gateway out: op 2 rewritten, %zu -> %zu bytes, capability bits changed: %#llx", len, res.size(), changed);
    } else {
        vp_log("gateway out: op %d rewritten, %zu -> %zu bytes", op, len, res.size());
    }
    {
        std::lock_guard<std::mutex> lk(g_sent_mu);
        g_sent.push_back(std::move(res));
        const uint8_t* buf = (const uint8_t*)g_sent.back().data();
        size_t n = g_sent.back().size();
        calls.drop((void*)frame[3], ptr, len);   // drop the old payload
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

// ------------------------------------------------------------------ injection
// Queued frames are decoded inside on_message (on the gateway task, with that call's transport and
// trailing arguments; gateway_poll passes the same ones to both).
using OnMessage = void (*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
using DecodeText = void (*)(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6);
using WsNext = void (*)(void* out, void* state, void* cx);
OnMessage g_on_message_orig = nullptr;
DecodeText g_decode_text = nullptr;
WsNext g_ws_next_orig = nullptr;
std::mutex g_inject_mu;
std::deque<std::string> g_inject_queue;

bool inject_pending() { std::lock_guard<std::mutex> lk(g_inject_mu); return !g_inject_queue.empty(); }

bool decode_one(void* transport, const std::string* f, uint64_t a5, uint64_t a6) {
    alignas(16) static thread_local uint8_t out[0x400];
    memset(out, 0, sizeof out);
    cinder_gateway_set_injecting(true);
    bool ok = arm64_guarded([&] { g_decode_text(out, transport, (const uint8_t*)f->data(), f->size(), a5, a6); });
    cinder_gateway_set_injecting(false);
    return ok;
}

void drain_injected(void* transport, uint64_t a5, uint64_t a6) {
    std::deque<std::string> q;
    { std::lock_guard<std::mutex> lk(g_inject_mu); q.swap(g_inject_queue); }
    for (std::string& f : q) {
        // the decoded event may borrow from the text, so it lives in the same ring as rewrites
        const std::string* kept = cinder_gateway_keep(std::move(f));
        bool ok = decode_one(transport, kept, a5, a6);
        vp_log("inject: %s %zu bytes%s", cinder_gateway_event_name((const uint8_t*)kept->data(), kept->size()).c_str(), kept->size(),
               ok ? "" : " FAILED");
    }
}

// ---- instant delivery: as on macOS and Windows x64 (core/vpcore.cpp). When frames are queued and
// ws_next has nothing (Pending), it returns an empty binary websocket message instead; on_message
// recognises it by its data pointer, decodes the queued frames and reports "no event". The result's
// message tag is the map's ws_message_tag; kind Binary 3, then the message's Vec<u8> {cap, ptr, len}.
constexpr int64_t kWsPending = -2, kMsgBinary = 3;
int64_t g_ws_message = kNoField;
const uint8_t kEmptyMessage[1] = {0};   // dangling-but-valid pointer of the empty message
std::atomic<bool> g_empty_sent{false};
// The map's tag is used only once this session has shown it: a real Ready(message) result of
// ws_next with q[0] == g_ws_message and a Text (2) or Binary (3) message. Until then no instant
// delivery (injected events wait for the next gateway message, as without the field).
std::atomic<bool> g_tag_seen{false};
std::atomic<uint64_t> g_empty_at{0};
uint8_t* g_exe_lo = nullptr;
uint8_t* g_exe_hi = nullptr;

// Our own reference to the task's waker (RawWakerVTable { clone, wake, wake_by_ref, drop }), so
// waking it later from another thread can never touch a freed task. The (tokio) clone returns the
// RawWaker in x0:x1 with its vtable in x0 (macOS, same compiler); any other waker is not woken.
// Every read of the waker and every call into its vtable is guarded (as the SEH blocks on x64): a
// fault rejects that waker kind for good and turns instant delivery off for the session.
std::mutex g_wake_mu;
void* g_wake_data = nullptr;
void** g_wake_vt = nullptr;
void** g_wake_rejected = nullptr;    // a waker kind that faulted or whose clone did not behave
std::atomic<bool> g_wake_off{false};  // a call into a waker faulted: no instant delivery any more

bool in_exe(void* p) { return (uint8_t*)p >= g_exe_lo && (uint8_t*)p < g_exe_hi; }

bool read_waker(void* cx, void*& data, void**& vt) {
    void** waker = nullptr;   // &Waker = RawWaker { data, vtable } in some order
    void* w[2];
    if (!arm64_safe_read(&waker, cx, sizeof waker) || !waker || !arm64_safe_read(w, waker, sizeof w)) return false;
    if (in_exe(w[1]) && !in_exe(w[0])) { data = w[0]; vt = (void**)w[1]; return true; }
    if (in_exe(w[0]) && !in_exe(w[1])) { data = w[1]; vt = (void**)w[0]; return true; }
    return false;
}

// One slot of the vtable (0 clone, 2 wake_by_ref, 3 drop), read and called under the guard.
bool waker_slot(void** vt, int i, void*& fn) {
    return arm64_safe_read(&fn, vt + i, sizeof fn) && in_exe(fn);
}

// Under g_wake_mu: after a fault, forget the waker without calling into it again.
void waker_faulted(void** vt, const char* what) {
    g_wake_rejected = vt;
    g_wake_data = nullptr;
    g_wake_vt = nullptr;
    g_wake_off = true;
    vp_log("inject: the gateway waker faulted (%s), instant delivery off", what);
}

void capture_waker(void* cx) {
    if (g_wake_off) return;
    void* data;
    void** vt;
    if (!read_waker(cx, data, vt)) return;
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if (g_wake_off || (data == g_wake_data && vt == g_wake_vt) || vt == g_wake_rejected) return;
    void* clone = nullptr;
    void* got = nullptr;
    if (!waker_slot(vt, 0, clone) || !arm64_guarded([&] { got = ((void* (*)(void*))clone)(data); }))
        return waker_faulted(vt, "clone");
    if (got != (void*)vt) {   // a reference may have leaked; never try this kind again
        g_wake_rejected = vt;
        vp_log("inject: gateway waker not recognised, instant delivery off");
        return;
    }
    if (g_wake_vt) {
        void** old = g_wake_vt;
        void* old_data = g_wake_data;
        void* drop = nullptr;
        if (!waker_slot(old, 3, drop) || !arm64_guarded([&] { ((void (*)(void*))drop)(old_data); })) {
            waker_faulted(old, "drop");   // the new clone stays unreleased: a leak, never a second call
            return;
        }
    }
    g_wake_data = data;
    g_wake_vt = vt;
}

void wake_gateway() {
    std::lock_guard<std::mutex> lk(g_wake_mu);
    if (!g_wake_vt || g_wake_off) return;
    void** vt = g_wake_vt;
    void* data = g_wake_data;
    void* wake = nullptr;
    if (!waker_slot(vt, 2, wake) || !arm64_guarded([&] { ((void (*)(void*))wake)(data); }))
        waker_faulted(vt, "wake_by_ref");
}

// passthru: the distinct result tags ws_next returned (the first 8), logged when new, and the last
// one on this thread: on_message logs it, which shows the websocket message's tag (ws_message_tag
// is not proven offline: the select stores the message in its state and on_message runs later).
thread_local int64_t t_last_tag = kNoField;
std::mutex g_tags_mu;
int64_t g_tags[8];
int g_ntags = 0;

void ws_next_c(void* out, void* state, void* cx) {
    g_ws_next_orig(out, state, cx);
    int64_t* q = (int64_t*)out;
    if (g_pass) {
        int64_t tag = q[0];
        t_last_tag = tag;
        bool fresh = false;
        {
            std::lock_guard<std::mutex> lk(g_tags_mu);
            int i = 0;
            while (i < g_ntags && g_tags[i] != tag) i++;
            if (i == g_ntags && g_ntags < 8) { g_tags[g_ntags++] = tag; fresh = true; }
        }
        if (fresh) vp_log("arm64 passthru: ws_next returned tag %lld (new)", (long long)tag);
        note(kWsNext, "tag %lld", (long long)tag);
        return;
    }
    if (!g_tag_seen && q[0] == g_ws_message && (q[1] == 2 || q[1] == 3)) {   // Text or Binary: the tag holds
        g_tag_seen = true;
        vp_log("inject: ws_next's message tag %lld seen, instant delivery on", (long long)g_ws_message);
    }
    if (!g_tag_seen) return;   // the waker too: nothing of it is read or called before the tag is proven
    capture_waker(cx);
    // (no decoder: on_message's hook didn't go in after all, nothing injected may be handed out)
    if (q[0] != kWsPending || !g_tag_seen || g_wake_off || !g_decode_text || !inject_pending()) return;
    if (g_empty_sent && GetTickCount64() - g_empty_at < 5000) return;   // one in flight
    q[0] = g_ws_message; q[1] = kMsgBinary;                              // Ready(message: Binary(Vec { cap, ptr, len }))
    q[2] = 0; q[3] = (int64_t)(uintptr_t)kEmptyMessage; q[4] = 0; q[5] = 0;   // cap 0: never freed
    g_empty_sent = true;
    g_empty_at = GetTickCount64();
}

void on_message_c(void* out, void* transport, const uint8_t* p, size_t n, uint64_t a5, uint64_t a6) {
    if (g_pass) {
        if (t_last_tag == kNoField) note(kOnMessage, "%zu bytes", n);
        else note(kOnMessage, "%zu bytes, after ws_next tag %lld on this thread", n, (long long)t_last_tag);
        return g_on_message_orig(out, transport, p, n, a5, a6);
    }
    if (inject_pending() && g_decode_text) drain_injected(transport, a5, a6);
    if (p == kEmptyMessage) {   // ours (see ws_next_c): nothing of its own to decode
        g_empty_sent = false;
        *(int64_t*)out = -1;    // None
        return;
    }
    g_on_message_orig(out, transport, p, n, a5, a6);
}

void install_inject() {
    uint8_t* decode = cinder_symbol_opt("gateway_decode_text");
    if (!decode || !cinder_symbol_opt("gateway_on_message")) {
        vp_log("inject: gateway_decode_text or gateway_on_message missing, injection off");
        return;
    }
    g_decode_text = g_pass ? nullptr : (DecodeText)arm64_sret_thunk(decode);
    if ((!g_pass && !g_decode_text) || !arm64_hook_sret("gateway_on_message", (void*)&on_message_c, (void**)&g_on_message_orig)) {
        g_decode_text = nullptr;
        vp_log("inject: on_message not hooked, injection off");
        return;
    }
    // queued and then not written: injection off again, or injected events would pile up
    cinder_hooks_when_out(cinder_symbol("gateway_on_message"), [] { g_decode_text = nullptr; });
    g_ws_message = cinder_field_opt("ws_message_tag", kNoField);
    const bool range = arm64_exe_range(&g_exe_lo, &g_exe_hi);
    if (!cinder_symbol_opt("gateway_ws_next") || (!g_pass && (g_ws_message == kNoField || !range))) {
        vp_log("inject: no instant delivery (%s), injected events wait for the next gateway message",
               g_ws_message == kNoField ? "no ws_message_tag in the map" : "gateway_ws_next or the image range missing");
        return;
    }
    if (!arm64_hook_sret("gateway_ws_next", (void*)&ws_next_c, (void**)&g_ws_next_orig))
        vp_log("inject: no instant delivery, injected events wait for the next gateway message");
}

void install_out() {
    // From here an IDENTIFY that doesn't pass the hook (not in yet, or not made) leaves unchanged:
    // the READY after it is partial (core/ready_watch.h).
    cinder_gateway_identify_watched();
    g_static_vtable = arm64_bytes_static_vtable();
    if (!g_static_vtable && !g_pass) { vp_log("gateway out: bytes STATIC_VTABLE not found, outgoing rewrites off"); return; }
    if (g_pass) vp_log("arm64 passthru: bytes STATIC_VTABLE %s", g_static_vtable ? "found (slot 0 is the clone)" : "NOT found");
    void* fns[2] = {(void*)&buffer_frame_a, (void*)&buffer_frame_b};
    const char* names[2] = {"ws_buffer_frame_a", "ws_buffer_frame_b"};
    int n = 0;
    for (int i = 0; i < 2; i++) {
        if (!cinder_symbol_opt(names[i])) { vp_log("gateway out: %s missing", names[i]); continue; }
        if (arm64_hook_sret(names[i], fns[i], (void**)&g_bf_orig[i])) n++;
    }
    vp_log("gateway out: %d of 2 websocket send paths hooked", n);
    g_send_in = n;
    g_send_on = !g_pass && g_static_vtable && n > 0;
    // a send path queued and then not written: on only while one is in
    auto out = [] { if (--g_send_in <= 0) g_send_on = false; };
    for (int i = 0; i < 2; i++)
        if (g_bf_orig[i]) cinder_hooks_when_out(cinder_symbol(names[i]), out);
}
}  // namespace

bool gateway_can_inject() { return g_on_message_orig && g_decode_text; }
bool gateway_arm64_events_on() { return g_events_on; }
bool gateway_arm64_send_on() { return g_send_on; }
bool gateway_arm64_inject_on() { return !g_pass && gateway_can_inject(); }

void gateway_inject(std::string frame) {
    { std::lock_guard<std::mutex> lk(g_inject_mu); g_inject_queue.push_back(std::move(frame)); }
    wake_gateway();
}

void gateway_arm64_install() {
    const Arm64Hooks mode = arm64_hooks_mode();
    if (mode == Arm64Hooks::off) return;
    g_pass = mode == Arm64Hooks::passthru;
    vp_log("gateway: Windows ARM64 hooks, %s", g_pass ? "passthru (forward and count only)" : "on");
    bool a = false, b = false;
    {
        // each event passes one or the other: both or neither. Passthru only forwards and counts, so
        // each hook goes in on its own there and reports for itself (the first runs on a device).
        std::optional<HookUnit> unit;
        if (!g_pass) unit.emplace();
        a = arm64_hook_sret("gateway_parse_a", (void*)&parse_a_c, (void**)&g_parse_a_orig);
        b = arm64_hook_sret("gateway_parse_b", (void*)&parse_b_c, (void**)&g_parse_b_orig);
    }
    g_events_on = !g_pass && a && b;   // events come through both parse paths
    // queued and then not written (with its partner): events off again
    if (a && b) cinder_hooks_when_out(cinder_symbol("gateway_parse_a"), [] { g_events_on = false; });
    install_out();
    install_inject();
}
#endif
