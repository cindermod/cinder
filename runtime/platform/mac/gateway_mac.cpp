// Gateway hooks on macOS/arm64: the two inbound text-frame parsers (see patcher/mac_symbols.py,
// gateway_parsers). On Windows they are fn(out, ptr, len); on arm64 Rust returns the parsed value
// through x8 (sret) and takes ptr, len in x0, x1. The thunks below move x8 into the first
// argument, so the detours share the Windows signature and core/gateway_events.cpp's pipeline.
#include "core/gateway_events.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <pthread.h>
#include <string>

void vp_log(const char* fmt, ...);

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
}  // namespace

void gateway_mac_install() {
    const char* mode = getenv("CINDER_GW_PASSTHRU");
    g_passthru = mode != nullptr;
    g_mac_parse_a_c = (void*)&parse_a_c;
    g_mac_parse_b_c = (void*)&parse_b_c;
    cinder_hook("gateway_parse_a", (void*)&cinder_parse_a_entry, &g_parse_a_orig);
    cinder_hook("gateway_parse_b", (void*)&cinder_parse_b_entry, &g_parse_b_orig);
}
