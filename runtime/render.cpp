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
#include <cstdio>
#include "render.h"
#include "prehook.h"
#include "settings.h"
#include "MinHook.h"

void vp_log(const char* fmt, ...);

namespace {

constexpr size_t kLineSize = 0x38, kRunSize = 0x5c;
constexpr size_t kLineRuns = 0x08, kLineRunsLen = 0x10, kLineText = 0x18;
constexpr size_t kRunColor = 0x4c;

const uint8_t kDel[3] = {0xE2, 0x80, 0x8D};   // U+200D ZWJ
const uint8_t kOld[3] = {0xE2, 0x80, 0x8C};   // U+200C ZWNJ

volatile LONG g_recolored = 0, g_faults = 0, g_odd_tags = 0, g_calls = 0, g_lines = 0, g_logged = 0;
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

void recolor(const uint8_t* text, uint8_t* runs, size_t nruns) {
    const uint8_t* t; size_t n;
    if (!line_text(text, &t, &n) || n < 3 || n > (1u << 20)) return;
    size_t e = n;   // words may carry their trailing space
    while (e > 0 && (t[e - 1] == ' ' || t[e - 1] == '\n')) e--;
    bool del = false, old = false;
    if (e >= 3) {
        del = memcmp(t + e - 3, kDel, 3) == 0 || memcmp(t, kDel, 3) == 0;   // prefix form: URLs
        old = !del && (memcmp(t + e - 3, kOld, 3) == 0 || memcmp(t, kOld, 3) == 0);
    }
    if (!del && !old) {
        // diagnostics: a line that contains a marker but not at the very end
        bool has = false;
        for (size_t i = 0; i + 3 <= n && !has; i++) has = t[i] == 0xE2 && t[i + 1] == 0x80 && (t[i + 2] == 0x8C || t[i + 2] == 0x8D);
        static const char kEd[] = "(edited)";
        bool ed = false;
        for (size_t i = 0; i + 8 <= n && !ed; i++) ed = !memcmp(t + i, kEd, 8);
        if (has && InterlockedIncrement(&g_logged) <= 12) {
            char hex[3 * 24 + 1] = {}; size_t k = n < 24 ? n : 24;
            for (size_t i = 0; i < k; i++) sprintf_s(hex + 3 * i, 4, "%02x ", t[n - k + i]);
            vp_log("render: %s line, no end marker, n=%zu tail=%s", has ? "marker" : "(edited)", n, hex);
        }
        return;
    }
    if (!runs || nruns > 4096) return;
    for (size_t i = 0; i < nruns; i++) {
        float* c = (float*)(runs + i * kRunSize + kRunColor);
        if (del) { c[0] = kRedH; c[1] = kRedS; c[2] = kRedL; }
        else if (c[3] > 0.5f) c[3] *= 0.5f;   // runs are rebuilt on layout, but never fade twice
    }
    if (InterlockedIncrement(&g_recolored) <= 4)
        vp_log("render: recolor %s line n=%zu runs=%zu first color=(%.3f %.3f %.3f %.3f)", del ? "deleted" : "old", n, nruns,
               ((float*)(runs + kRunColor))[0], ((float*)(runs + kRunColor))[1], ((float*)(runs + kRunColor))[2], ((float*)(runs + kRunColor))[3]);
}

// Line entry / WrappedLine: {runs cap, runs ptr, runs len, text, layout}.
void recolor_line(uint8_t* line) {
    recolor(line + kLineText, *(uint8_t**)(line + kLineRuns), *(size_t*)(line + kLineRunsLen));
}

// ShapedLine: {text (SmolStr), layout Arc, runs SmallVec<[DecorationRun; 32]> (data at +0x20, capacity at +0xba0)}.
void recolor_shaped(uint8_t* sl) {
    size_t cap = *(size_t*)(sl + 0xba0);
    if (cap <= 32) recolor(sl, sl + 0x20, cap);
    else recolor(sl, *(uint8_t**)(sl + 0x20), *(size_t*)(sl + 0x28));
}

volatile LONG g_kind_calls[3] = {};

// ctx: 0 = TextLayout paint (state), 1 = WrappedLine::paint (line), 2 = ShapedLine::paint (line)
void __cdecl on_text_paint(uintptr_t ctx, uintptr_t state, uintptr_t, uintptr_t, uintptr_t, uintptr_t) {
    __try {
        if (ctx < 3) InterlockedIncrement(&g_kind_calls[ctx]);
        if (ctx == 1) { recolor_line((uint8_t*)state); return; }
        if (ctx == 2) { recolor_shaped((uint8_t*)state); return; }
        uint8_t* st = (uint8_t*)state;
        size_t count = *(size_t*)(st + 0x30);
        uint8_t* lines; size_t n;
        if (count < 2) { lines = st + 0x38; n = count; }
        else { lines = *(uint8_t**)(st + 0x38); n = *(size_t*)(st + 0x40); }
        if (n > 100000) return;
        InterlockedIncrement(&g_calls);
        InterlockedExchangeAdd(&g_lines, (LONG)n);
        for (size_t i = 0; i < n; i++) recolor_line(lines + i * kLineSize);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        if (InterlockedIncrement(&g_faults) <= 3) vp_log("render: fault reading a text layout (ignored)");
    }
}

} // namespace

static void* g_tramps[3];

bool render_install(int kind, const char* name, uint8_t* target) {
    void* stub = make_prehook_stub((void*)&on_text_paint, (uintptr_t)kind, &g_tramps[kind]);
    MH_STATUS st = stub ? MH_CreateHook(target, stub, &g_tramps[kind]) : MH_ERROR_MEMORY_ALLOC;
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("hook %s: %s", name, MH_StatusToString(st));
    if (st != MH_OK) return false;
    bool first = !g_ok;
    g_ok = true;
    if (first) CreateThread(nullptr, 0, [](LPVOID) -> DWORD { for (;;) { Sleep(15000); render_report(); } }, nullptr, 0, nullptr);
    return g_ok;
}

bool render_active() { return g_ok; }

void render_report() {
    static LONG last = -1;
    LONG now = g_kind_calls[0] + g_kind_calls[1] + g_kind_calls[2];
    if (now == last) return;
    last = now;
    vp_log("render: text=%ld wrapped=%ld shaped=%ld lines=%ld recolored=%ld faults=%ld odd_tags=%ld", g_kind_calls[0],
           g_kind_calls[1], g_kind_calls[2], g_lines, g_recolored, g_faults, g_odd_tags);
}
