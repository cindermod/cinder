// Outgoing gateway frames: tungstenite's WebSocketContext::buffer_frame(out, &mut self, stream, Frame)
// sees every frame a websocket sends, before masking. For JSON text frames to the main gateway the
// JS plugins' `gatewaySend` handlers may replace the payload.
//
// Frame layout (rustc reordered): payload bytes::Bytes {vtable, ptr, len, data} at +0, header after.
// A replaced payload is a Bytes over our own buffer with bytes' STATIC_VTABLE (drop is a no-op).
// FrameCodec::buffer_frame copies the payload into its out buffer before it returns, unless that is
// full: then it hands the frame back to be sent later, so our buffer stays a while (core/sent_frames.h).
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include "core/gateway_events.h"
#include "core/gateway_main.h"
#include "core/js.h"
#include "core/sent_frames.h"
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
#include "core/log.h"
void* cinder_bytes_drop_checked(const uint64_t* b);   // core/http.cpp

namespace {
using BufferFrame = void* (__fastcall*)(void* out, void* self, void* stream, uint64_t* frame);
// Phoenix's bytes calls drop with the `data` word itself (its SHARED drop does `lock dec [rcx+0x10]`
// on it), not with &data as bytes' Rust signature reads.
using BytesDrop = void (*)(void* data, const uint8_t* ptr, size_t len);
BufferFrame g_orig_a = nullptr, g_orig_b = nullptr;
const void* g_static_vtable = nullptr;
std::atomic<bool> g_own{false};   // Cinder can send a presence update of its own (core/own_presence.h)
MainGateway g_main;
SentFrames& g_sent = *new SentFrames;   // (never destroyed: Phoenix may still send at exit)

// "{"op":N," -> N, or -1.
int op_of(const uint8_t* p, size_t n) {
    if (n < 8 || memcmp(p, "{\"op\":", 6) != 0) return -1;
    int op = 0;
    size_t i = 6;
    for (; i < n && i < 10 && p[i] >= '0' && p[i] <= '9'; i++) op = op * 10 + (p[i] - '0');
    return (i > 6 && i < n && p[i] == ',') ? op : -1;
}

bool read_payload(const uint64_t* frame, const uint8_t** ptr, size_t* len, int* op, bool* close) {
    SEH_TRY {
        *ptr = (const uint8_t*)frame[1];
        *len = (size_t)frame[2];
        *close = *len >= 2 && gateway_close_code((*ptr)[0], *len);
        *op = op_of(*ptr, *len);
        return *op >= 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// buffer_frame's result, a tungstenite Result<(), Error>: its first byte (cinder-scan's ws_frame_header checks the first).
constexpr uint8_t kSentOk = 0xff, kSentIo = 2;

// A presence update of Cinder's own (core/own_presence.h), if one waits, behind the command of Phoenix's that just went over
// self. header: that command's, before it was masked: ours is a whole text frame as well, and gets a mask of its own.
void send_own(BufferFrame orig, void* self, void* stream, const uint64_t* header) {
    std::string text;
    if (!cinder_js_presence_take(self, &text)) return;
    const std::string& kept = g_sent.keep(std::move(text));
    alignas(16) uint64_t frame[6] = {(uint64_t)g_static_vtable, (uint64_t)kept.data(), kept.size(), 0, header[0], header[1]};
    alignas(16) uint8_t out[0x100] = {};
    orig(out, self, stream, frame);
    static std::atomic<unsigned> sent{0};
    const unsigned n = ++sent;
    if (out[0] == kSentOk) {
        if (n <= 3 || (n & (n - 1)) == 0) vp_log("gateway out: a presence update of Cinder's own (#%u)", n);
        return;
    }
    // Nothing of it was freed: an error's box, a few dozen bytes. With an Io error it can be in the buffer all the same, and
    // the connection is about to end.
    vp_log("gateway out: Cinder's own presence update wasn't taken (%u)", out[0]);
    if (out[0] != kSentIo) cinder_js_presence_lost();
}

void* call(BufferFrame orig, void* out, void* self, void* stream, uint64_t* frame) {
    const uint8_t* ptr = nullptr;
    size_t len = 0;
    int op = -1;
    bool close = false;
    if (!read_payload(frame, &ptr, &len, &op, &close)) {
        if (close) cinder_js_gateway_closed(self);
        return orig(out, self, stream, frame);
    }
    cinder_js_gateway_sent(self, op, ptr, len);
    bool began = false;
    const bool main = g_main.sends(self, op, ptr, len, &began);
    if (began) vp_log("gateway out: main gateway is %p (op %d)", self, op);
    else if (op == 6) vp_log("gateway out: resumed over the same websocket address, %p", self);
    if (!main) return orig(out, self, stream, frame);
    // The header of Phoenix's frame, for one of ours: a whole text frame. Taken before the mask goes in. (own is asked for
    // once: a hook that goes out meanwhile must not leave us without a header.)
    const bool own = g_own;
    const uint64_t header[2] = {own ? frame[4] : 0, own ? frame[5] : 0};
    // Phoenix's command goes, and a presence that waits right behind it: in the same call, so it is in the same buffer when
    // Phoenix writes that out. Not behind a presence or a sign-in: what waited was made before that.
    const bool presence = op == 2 || op == 3 || op == 6;
    auto go = [&] {
        void* r = orig(out, self, stream, frame);
        if (own && !presence && *(const uint8_t*)out == kSentOk) send_own(orig, self, stream, header);
        return r;
    };
    // Goes as it came. An IDENTIFY as it leaves: what it asks for (core/gateway_events.cpp tells a partial READY by it).
    // unchecked: although it should have been looked at or changed, why.
    auto as_is = [&](const char* unchecked = nullptr) {
        if (unchecked && (op == 2 || op == 3)) cinder_js_presence_unchecked(op, unchecked);
        if (op == 2) cinder_gateway_identify_sent(ptr, len);
        if (own && presence) cinder_js_presence_sent(self, op, {(const char*)ptr, len}, {(const char*)ptr, len});
        return go();
    };
    if (!g_static_vtable) return as_is("a payload can't be replaced on this build");

    std::string res = cinder_js_gateway_out(op, ptr, len);
    if (res.empty()) return as_is();
    // The old payload is dropped through its own vtable: only one in Phoenix's image is called, so
    // a frame layout that moved on some build leaves the frame as it is instead of jumping astray.
    BytesDrop drop = (BytesDrop)cinder_bytes_drop_checked(frame);
    if (!drop) {
        static std::atomic<int> logged{0};
        if (logged.fetch_add(1) < 3) vp_log("gateway out: op %d not rewritten, its payload's Bytes vtable is not in Phoenix's image", op);
        return as_is("its payload can't be replaced on this build");
    }

    const std::string& kept = g_sent.keep(std::move(res));
    if (op == 2) cinder_gateway_identify_sent((const uint8_t*)kept.data(), kept.size());
    if (own && presence) cinder_js_presence_sent(self, op, {(const char*)ptr, len}, kept);
    drop((void*)frame[3], ptr, len);   // drop the old payload
    frame[0] = (uint64_t)g_static_vtable;
    frame[1] = (uint64_t)kept.data();
    frame[2] = kept.size();
    frame[3] = 0;
    return go();
}

void* __fastcall hook_a(void* out, void* self, void* stream, uint64_t* frame) { return call(g_orig_a, out, self, stream, frame); }
void* __fastcall hook_b(void* out, void* self, void* stream, uint64_t* frame) { return call(g_orig_b, out, self, stream, frame); }
}  // namespace

// Called as early as the hook can go in, before the plugins are loaded: a login it doesn't see isn't filtered. Later calls
// do nothing.
void gateway_out_install() {
    static bool done = false;
    if (done) return;
    done = true;
    // From here an IDENTIFY that doesn't pass the hook (not in yet, or not made) leaves unchanged:
    // the READY after it is partial (core/ready_watch.h).
    cinder_gateway_identify_watched();
    // static_clone: mov rax,rcx; mov [rcx+8],r8; mov [rcx+16],r9; and qword [rcx+24],0; lea rcx,[rip+STATIC_VTABLE]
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
    if (!g_static_vtable) { vp_log("gateway out: bytes STATIC_VTABLE not found, outgoing rewrites off"); return; }
#ifdef __linux__
    void* const targets[] = {cinder_symbol("ws_buffer_frame_a"), cinder_symbol("ws_buffer_frame_b")};   // (before: a hooked function has other bytes)
#endif
    HookUnit unit;   // a websocket's frames pass one or the other: both or neither
    const bool a = cinder_hook("ws_buffer_frame_a", (void*)&hook_a, (void**)&g_orig_a);
    const bool b = cinder_hook("ws_buffer_frame_b", (void*)&hook_b, (void**)&g_orig_b);
#ifdef __linux__
    // Only where the frame's layout is known to be this one, as Cinder makes a frame then.
    const int64_t header = a && b ? cinder_field("ws_frame_header", kNoField) : kNoField;
    if (header == 0x20) {
        g_own = true;
        cinder_js_presence_on(true);
        for (void* target : targets)
            cinder_hooks_when_out(target, [] { g_own = false; cinder_js_presence_on(false); });
    } else {
        vp_log("gateway out: no presence updates of Cinder's own on this build");
        if (header != kNoField) cinder_health("field", "ws_frame_header", false, "a gateway frame is laid out another way: no presence updates of Cinder's own");
    }
#else
    (void)a, (void)b;   // (nothing looks for the frame's layout there yet)
#endif
}
// Whether everything that Discord sends to the gateway passes here (js/cinder.js's feature "gateway.send").
bool gateway_out_on() { return g_orig_a && g_orig_b; }
