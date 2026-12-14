// MessageLogger look, Vencord-style: recolor deleted message lines red and fade old
// edit versions, at paint time.
//
// The gateway rewrite (msglog.cpp) ends each such line with an invisible marker:
//   deleted line:  ... U+200B U+200C
//   old edit line: ... U+200C U+200B
// Phoenix lays message text out with gpui's TextLayout; its paint function
// (symbol "text_paint") walks the hard lines of a text block. Each line carries
// its own text and its own decoration runs (the colors actually drawn), so on
// entry we look at every line's text and rewrite the run colors of marked lines.
//
// Layout (Phoenix 2.0.101321, read from the paint loop and live dumps):
//   state+0x30  usize  line count when inline (<2), else SmallVec capacity
//   state+0x38  inline line (count < 2) | heap ptr to lines
//   state+0x40  heap line count
//   line (0x38 bytes): +0x08 runs ptr, +0x10 runs len, +0x18 text (SmolStr, 24 B), +0x30 Arc layout
//   run  (0x5c bytes): +0x48 u32 len, +0x4c Hsla {h, s, l, a} as f32
// The patcher only resolves text_paint when the 0x38/0x5c strides are present.
#include <windows.h>
#include <cstdint>
#include <cstring>
#include "render.h"
#include "prehook.h"
#include "settings.h"
#include "MinHook.h"

void vp_log(const char* fmt, ...);

namespace {

constexpr size_t kLineSize = 0x38, kRunSize = 0x5c;
constexpr size_t kLineRuns = 0x08, kLineRunsLen = 0x10, kLineText = 0x18;
constexpr size_t kRunColor = 0x4c;

const uint8_t kDel[6] = {0xE2, 0x80, 0x8B, 0xE2, 0x80, 0x8C};   // U+200B U+200C
const uint8_t kOld[6] = {0xE2, 0x80, 0x8C, 0xE2, 0x80, 0x8B};   // U+200C U+200B

void* g_tramp = nullptr;
volatile LONG g_recolored = 0, g_faults = 0, g_odd_tags = 0;
bool g_ok = false;

// Vencord's deleted-text color, #f04747, as gpui Hsla.
constexpr float kRedH = 0.0f, kRedS = 0.8505f, kRedL = 0.6098f;

// SmolStr: tag byte 0..23 = inline length (bytes follow), 24 = &'static str, 25 = Arc<str>.
bool line_text(const uint8_t* s, const uint8_t** p, size_t* n) {
    uint8_t tag = s[0];
    if (tag <= 23) { *p = s + 1; *n = tag; return true; }
    const uint8_t* ptr = *(const uint8_t* const*)(s + 8);
    size_t len = *(const size_t*)(s + 16);
    if (tag == 24) { *p = ptr; *n = len; return true; }
    if (tag == 25) { *p = ptr + 16; *n = len; return true; }   // skip ArcInner {strong, weak}
    if (InterlockedIncrement(&g_odd_tags) <= 3) vp_log("render: unknown text repr tag %u", tag);
    return false;
}

void recolor_line(uint8_t* line) {
    const uint8_t* t; size_t n;
    if (!line_text(line + kLineText, &t, &n) || n < 6 || n > (1u << 20)) return;
    bool del = memcmp(t + n - 6, kDel, 6) == 0;
    bool old = !del && memcmp(t + n - 6, kOld, 6) == 0;
    if (!del && !old) return;
    uint8_t* runs = *(uint8_t**)(line + kLineRuns);
    size_t nruns = *(size_t*)(line + kLineRunsLen);
    if (!runs || nruns > 4096) return;
    for (size_t i = 0; i < nruns; i++) {
        float* c = (float*)(runs + i * kRunSize + kRunColor);
        if (del) { c[0] = kRedH; c[1] = kRedS; c[2] = kRedL; }
        else if (c[3] > 0.5f) c[3] *= 0.5f;   // runs are rebuilt on layout, but never fade twice
    }
    InterlockedIncrement(&g_recolored);
}

void __cdecl on_text_paint(uintptr_t, uintptr_t state, uintptr_t, uintptr_t, uintptr_t, uintptr_t) {
    __try {
        uint8_t* st = (uint8_t*)state;
        size_t count = *(size_t*)(st + 0x30);
        uint8_t* lines; size_t n;
        if (count < 2) { lines = st + 0x38; n = count; }
        else { lines = *(uint8_t**)(st + 0x38); n = *(size_t*)(st + 0x40); }
        if (n > 100000) return;
        for (size_t i = 0; i < n; i++) recolor_line(lines + i * kLineSize);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("render: fault reading a text layout (ignored)");
    }
}

} // namespace

bool render_install(uint8_t* target) {
    void* stub = make_prehook_stub((void*)&on_text_paint, 0, &g_tramp);
    MH_STATUS st = stub ? MH_CreateHook(target, stub, &g_tramp) : MH_ERROR_MEMORY_ALLOC;
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook text_paint: %s", MH_StatusToString(st));
    g_ok = st == MH_OK;
    return g_ok;
}

bool render_active() { return g_ok; }

void render_report() {
    vp_log("render: recolored=%ld faults=%ld odd_tags=%ld", g_recolored, g_faults, g_odd_tags);
}
