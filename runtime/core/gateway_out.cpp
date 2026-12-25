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
#include "core/gateway_events.h"
#include "core/gateway_main.h"
#include "core/js.h"
#include "core/sent_frames.h"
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
    // Goes as it came. An IDENTIFY as it leaves: what it asks for (core/gateway_events.cpp tells a partial READY by it).
    // unchecked: although it should have been looked at or changed, why.
    auto as_is = [&](const char* unchecked = nullptr) {
        if (unchecked && (op == 2 || op == 3)) cinder_js_presence_unchecked(op, unchecked);
        if (op == 2) cinder_gateway_identify_sent(ptr, len);
        return orig(out, self, stream, frame);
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
    drop((void*)frame[3], ptr, len);   // drop the old payload
    frame[0] = (uint64_t)g_static_vtable;
    frame[1] = (uint64_t)kept.data();
    frame[2] = kept.size();
    frame[3] = 0;
    return orig(out, self, stream, frame);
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
    HookUnit unit;   // a websocket's frames pass one or the other: both or neither
    cinder_hook("ws_buffer_frame_a", (void*)&hook_a, (void**)&g_orig_a);
    cinder_hook("ws_buffer_frame_b", (void*)&hook_b, (void**)&g_orig_b);
}
// Whether everything that Discord sends to the gateway passes here (js/cinder.js's feature "gateway.send").
bool gateway_out_on() { return g_orig_a && g_orig_b; }
