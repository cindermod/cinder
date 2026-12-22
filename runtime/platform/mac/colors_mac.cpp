// Name colours on macOS (RoleColorEverywhere, TypingTweaks): the counterparts of ui/role_colors.cpp
// (voice user names) and the colour half of plugins/messageLogger/render.cpp (user mentions, member
// list role headers and typing names, recoloured at paint time). See docs/mac-ui-abi.md, "Name
// colours".
//
// Paint-time recolour: Phoenix paints a text's runs (0x5c bytes: +0x48 length, +0x4c Hsla) through
//   text_paint (decor_mac.cpp's pre-hook calls colors_mac_text_state with the TextLayout state),
//   wrapped_line_paint (x0 = the line entry: +0x08 runs, +0x10 len, +0x18 text SmolStr),
//   shaped_line_paint (x0 = ShapedLine: +0 text, runs SmallVec<[_; 32]> at +0x20, capacity +0xba0),
//   rich_text_glyph_runs (x0 = span: +0x20 Arc<LineLayout>, +0x28 text), which calls
//   shaped_line_paint_runs (x0 = the LineLayout, x3/x4 = the runs slice it paints).
// A run whose text and colour match is given the colour plugins answer through userColor. The
// hooks are pre-hooks (decor_pre_hook): they change the runs in place before Phoenix paints them.
//
// Voice user names: voice_user_row(x8 = out, x0, w1/x2 = Option<GuildId>, x3 = record with the
// user id at +0x48, ...) calls voice_name_leaf(x8 = out Div, x0 = Div (moved), x1 = env), which
// styles the name with role_text_color(x8 = out, x0 = Div (moved), w1 = 0xRRGGBBAA): the theme
// colour, or the "speaking" one when *env[0] is set. The row's pre-hook notes whose row it is;
// the leaf's post-hook applies the plugin colour with a second role_text_color (a later text
// colour replaces the earlier one), as on Windows. Speaking keeps Phoenix's colour.
//
// Phoenix's memory is read in place only once a hook's layout has been checked: the first calls
// of each paint hook read through mac_safe_read, and a hook whose reads fail is turned off.
#include "core/header_color.h"
#include "core/mention_color.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "platform/mac/guard_mac.h"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>

#include "core/log.h"
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb);   // core/js.cpp
bool cinder_js_name_color(const char* kind, const std::string& name, int32_t* rgb);
using PreFn = void (*)(uint64_t* regs, uint64_t* stack);
bool decor_pre_hook(const char* name, PreFn fn);   // platform/mac/decor_mac.cpp

extern "C" {
void cinder_leaf_entry();
// fn(a, b) with x8 = out: Phoenix's sret functions with two register arguments.
void cinder_call_sret2(void* fn, void* out, uint64_t a, uint64_t b);
void cinder_leaf_c(void* out, void* in, void** env);
__attribute__((used)) void* cinder_leaf_orig = nullptr;
}

asm(R"(
.text
.p2align 4
.globl _cinder_leaf_entry
_cinder_leaf_entry:
    stp x29, x30, [sp, #-0x10]!
    mov x29, sp
    mov x2, x1
    mov x1, x0
    mov x0, x8
    bl _cinder_leaf_c
    ldp x29, x30, [sp], #0x10
    ret
.p2align 4
.globl _cinder_call_sret2
_cinder_call_sret2:
    mov x16, x0
    mov x8, x1
    mov x0, x2
    mov x1, x3
    br x16
)");

namespace {
constexpr size_t kRunSize = 0x5c, kRunLen = 0x48, kRunColor = 0x4c;

uint64_t now_ms() {
    return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

// ---- answers, cached 3 s (paint and view builds run every frame) --------------------------------
struct Entry { int32_t rgb; uint64_t at; };
std::mutex g_mu;
std::unordered_map<std::string, Entry> g_cache;

int32_t cached(const std::string& key, bool (*ask)(const std::string&, int32_t*)) {
    uint64_t now = now_ms();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(key);
        if (it != g_cache.end() && now - it->second.at < 3000) return it->second.rgb;
    }
    int32_t rgb = -1;
    if (!ask(key, &rgb)) {   // JS busy: the last answer, if any
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(key);
        return it != g_cache.end() ? it->second.rgb : -1;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_cache.size() > 2000) g_cache.clear();
    g_cache[key] = {rgb, now};
    return rgb;
}

// key "kind\nname"
int32_t name_color(const char* kind, const char* name, size_t n) {
    std::string key = std::string(kind) + '\n' + std::string(name, n);
    return cached(key, [](const std::string& k, int32_t* rgb) {
        size_t nl = k.find('\n');
        return cinder_js_name_color(k.substr(0, nl).c_str(), k.substr(nl + 1), rgb);
    });
}

// key "kind\tguild\tuser"
int32_t user_color(const char* kind, uint64_t guild, uint64_t user) {
    std::string key = std::string(kind) + '\t' + std::to_string(guild) + '\t' + std::to_string(user);
    return cached(key, [](const std::string& k, int32_t* rgb) {
        size_t a = k.find('\t'), b = k.find('\t', a + 1);
        return cinder_js_user_color(k.substr(0, a).c_str(), strtoull(k.c_str() + a + 1, nullptr, 10),
                                    strtoull(k.c_str() + b + 1, nullptr, 10), rgb);
    });
}

// Whether any plugin that colours names is on (checked at most twice a second).
std::atomic<uint64_t> g_on_at{0};
std::atomic<bool> g_on{false};
bool active() {
    uint64_t now = now_ms();
    if (now - g_on_at.load(std::memory_order_relaxed) > 500) {
        g_on_at = now;
        g_on = cinder_plugin_enabled("RoleColorEverywhere", false) || cinder_plugin_enabled("TypingTweaks", false);
    }
    return g_on.load(std::memory_order_relaxed);
}

// ---- reads ---------------------------------------------------------------------------------------
// Kinds: 0 text_paint lines, 1 wrapped_line_paint, 2 shaped_line_paint, 3 shaped_line_paint_runs,
// 4 rich_text_glyph_runs. A kind reads through mac_safe_read for its first kChecked calls.
constexpr int kKinds = 5;
constexpr long kChecked = 200;
const char* const kKindName[kKinds] = {"text_paint", "wrapped_line_paint", "shaped_line_paint",
                                       "shaped_line_paint_runs", "rich_text_glyph_runs"};
std::atomic<long> g_calls[kKinds];
std::atomic<bool> g_off[kKinds];
thread_local int t_kind = 0;

bool checking() { return g_calls[t_kind].load(std::memory_order_relaxed) <= kChecked; }

// Direct reads only inside run_guarded on a thread whose faults the guard takes (guard_mac.h; the
// UI thread is armed by ui_inject_mac.cpp's hooks too): a bad pointer then turns that kind off
// instead of crashing Phoenix. Elsewhere every read goes through mac_safe_read.
thread_local int t_armed = -1;
thread_local bool t_in_guard = false;

bool rd(void* dst, uint64_t src, size_t n) {
    if (src < 0x10000) return false;
    if (t_in_guard && !checking()) { memcpy(dst, (const void*)src, n); return true; }
    if (mac_safe_read(dst, (const void*)src, n)) return true;
    if (!g_off[t_kind].exchange(true)) vp_log("colors: %s: unreadable layout, recolour there off", kKindName[t_kind]);
    return false;
}
template <class T> bool rdv(T* out, uint64_t src) { return rd(out, src, sizeof(T)); }

template <class F>
void run_guarded(int kind, F&& f) {
    if (t_armed < 0) t_armed = mac_guard_thread() ? 1 : 0;
    if (t_armed != 1) { f(); return; }
    t_in_guard = true;
    bool ok = mac_guarded(f);
    t_in_guard = false;
    if (!ok && !g_off[kind].exchange(true)) vp_log("colors: %s: fault while recolouring, recolour there off", kKindName[kind]);
}

// A SmolStr's text (tag 0..23 inline, 24 &'static str, 25 Arc<str>), at most cap bytes.
bool smol(uint64_t s, char* out, size_t cap, size_t* n) {
    uint8_t h[24];
    if (!rd(h, s, sizeof h)) return false;
    uint8_t tag = h[0];
    if (tag <= 23) { if (tag > cap) return false; memcpy(out, h + 1, tag); *n = tag; return true; }
    if (tag != 24 && tag != 25) return false;
    uint64_t p = *(uint64_t*)(h + 8), len = *(uint64_t*)(h + 16);
    if (len > cap) return false;
    *n = len;
    return len == 0 || rd(out, tag == 25 ? p + 16 : p, len);
}

// ---- recolour (render.cpp's rules) ---------------------------------------------------------------
void rgb_to_hsl(int32_t rgb, float* h, float* s, float* l) {
    float r = ((rgb >> 16) & 255) / 255.0f, g = ((rgb >> 8) & 255) / 255.0f, b = (rgb & 255) / 255.0f;
    float mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    *l = (mx + mn) / 2; *h = 0; *s = 0;
    float d = mx - mn;
    if (d <= 0) return;
    *s = *l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx == r) *h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx == g) *h = (b - r) / d + 2;
    else *h = (r - g) / d + 4;
    *h /= 6;
}

// Every copy of the run's colour in the run (the underline and strikethrough styles carry one).
void paint_run(uint64_t run, int32_t rgb) {
    uint8_t r[kRunSize];
    if (!rd(r, run, sizeof r)) return;
    float h, s, l, orig[4];
    rgb_to_hsl(rgb, &h, &s, &l);
    memcpy(orig, r + kRunColor, sizeof orig);
    for (size_t o = 0; o + 16 <= kRunSize; o += 4) {
        if (o != kRunColor && memcmp(r + o, orig, sizeof orig)) continue;
        float* c = (float*)(run + o);
        c[0] = h; c[1] = s; c[2] = l;
    }
}

bool run_color(uint64_t runs, size_t i, float c[4]) { return rd(c, runs + i * kRunSize + kRunColor, 16); }

std::atomic<int> g_logged_at{0}, g_mentions{0}, g_headers{0}, g_header_colors{0}, g_typing{0};

void recolor_mention(const char* t, size_t n, uint64_t runs, size_t nruns) {
    if (nruns == 0 || nruns > 4) return;
    float first[4];
    if (!run_color(runs, 0, first)) return;
    if (g_logged_at.fetch_add(1) < 6)
        vp_log("colors: \"@\" text (%zu bytes, %zu runs) in %s, colour %.3f %.3f %.3f %.3f", n, nruns,
               kKindName[t_kind], first[0], first[1], first[2], first[3]);
    if (!mention_color::is(first)) return;
    int32_t rgb = name_color("mention", t + 1, n - 1);
    if (rgb <= 0) return;
    for (size_t i = 0; i < nruns; i++) {
        float c[4];
        if (run_color(runs, i, c) && mention_color::is(c)) paint_run(runs + i * kRunSize, rgb);
    }
    if (g_mentions.fetch_add(1) < 2) vp_log("colors: mention coloured (%06x, %s)", rgb, kKindName[t_kind]);
}

// "Name is typing...": each name is its own run, brighter and greyer than the rest.
void recolor_typing(const char* t, size_t n, uint64_t runs, size_t nruns) {
    if (nruns < 2 || nruns > 16) return;
    float last[4];
    if (!run_color(runs, nruns - 1, last)) return;
    size_t off = 0;
    for (size_t i = 0; i + 1 < nruns; i++) {
        uint8_t r[kRunSize];
        if (!rd(r, runs + i * kRunSize, sizeof r)) return;
        uint32_t len = *(uint32_t*)(r + kRunLen);
        if (len == 0 || off + len > n) return;
        const float* c = (const float*)(r + kRunColor);
        if (c[1] < 0.2f && c[2] > last[2] + 0.1f) {
            int32_t rgb = name_color("typing", t + off, len);
            if (rgb > 0) {
                paint_run(runs + i * kRunSize, rgb);
                if (g_typing.fetch_add(1) < 2) vp_log("colors: typing name coloured (%06x, %s)", rgb, kKindName[t_kind]);
            }
        }
        off += len;
    }
}

// A member list group header ("Name", or "Name — N" in one text) in the headers' colour (core/header_color.h).
// at: where the text is, null for a part of a message or if that isn't known.
thread_local header_color::Row t_row;
void recolor_header(const char* t, size_t n, uint64_t runs, size_t nruns, const header_color::Place* at) {
    float first[4];
    if (nruns == 0 || nruns > 4 || !run_color(runs, 0, first)) { t_row.other(); return; }
    if (t_row.painted(t, n, first, at, [](const char* name, size_t len) { return name_color("roleHeader", name, len) > 0; }) &&
        g_header_colors.fetch_add(1) < 6)
        vp_log("colors: role headers have the colour #%06x", header_color::rgba_of(first) >> 8);
    if (header_color::count(t, n)) return;
    // A header was found by its place, so a text without one (a message) is none.
    if (!at && header_color::g_seen.load(std::memory_order_relaxed)) return;
    const uint8_t* u = (const uint8_t*)t;
    size_t dash = n;
    for (size_t i = 1; i + 5 <= n; i++)
        if (u[i] == ' ' && u[i + 1] == 0xE2 && u[i + 2] == 0x80 && u[i + 3] == 0x94 && u[i + 4] == ' ') { dash = i; break; }
    if (dash < n) for (size_t i = dash + 5; i < n; i++) if (u[i] < '0' || u[i] > '9') return;
    if (u[0] == ' ' || memchr(t, '\n', dash)) return;
    if (!header_color::is(first)) return;
    int32_t rgb = name_color("roleHeader", t, dash);
    if (rgb <= 0) return;
    header_color::confirm(first);
    for (size_t i = 0; i < nruns; i++) paint_run(runs + i * kRunSize, rgb);
    if (g_headers.fetch_add(1) < 2) vp_log("colors: role header coloured (%06x, %s)", rgb, kKindName[t_kind]);
}

void recolor(uint64_t text, uint64_t runs, size_t nruns, const header_color::Place* at = nullptr) {
    if (g_off[t_kind].load(std::memory_order_relaxed) || runs < 0x10000 || nruns == 0 || nruns > 4096) return;
    char t[401];
    size_t n = 0;
    if (!smol(text, t, 400, &n)) { t_row.other(); return; }   // also a text of more than 400 bytes
    if (n == 0) return;
    if (n > 100 || t[0] == '@') t_row.other();
    if (n >= 12 && !memcmp(t + n - 9, "typing...", 9)) recolor_typing(t, n, runs, nruns);
    else if (n >= 2 && n <= 100 && t[0] == '@') recolor_mention(t, n, runs, nruns);
    else if (n <= 100) recolor_header(t, n, runs, nruns, at);
}

// Line entry (text_paint's lines, wrapped_line_paint's self): +0x08 runs, +0x10 len, +0x18 text.
void recolor_line(uint64_t line, const header_color::Place* at = nullptr) {
    uint64_t h[2];
    if (!rd(h, line + 0x08, sizeof h)) return;
    recolor(line + 0x18, h[0], (size_t)h[1], at);
}

void count(int kind) {
    t_kind = kind;
    long n = g_calls[kind].fetch_add(1, std::memory_order_relaxed) + 1;
    if (n == kChecked + 1 && !g_off[kind]) vp_log("colors: %s: layout checked over %ld calls", kKindName[kind], kChecked);
}

// ---- paint hooks ---------------------------------------------------------------------------------
thread_local uint64_t t_span_text = 0, t_span_layout = 0;

void wrapped_pre(uint64_t* r, uint64_t*) {
    if (!active()) return;
    count(1);
    if (!g_off[1]) run_guarded(1, [&] { recolor_line(r[0]); });
}

void shaped_pre(uint64_t* r, uint64_t*) {
    if (!active()) return;
    count(2);
    if (g_off[2]) return;
    run_guarded(2, [&] {
        uint64_t sl = r[0], cap;
        if (!rdv(&cap, sl + 0xba0)) return;
        if (cap <= 32) recolor(sl, sl + 0x20, (size_t)cap);
        else {
            uint64_t h[2];
            if (rd(h, sl + 0x20, sizeof h)) recolor(sl, h[0], (size_t)h[1]);
        }
    });
}

void span_pre(uint64_t* r, uint64_t*) {
    if (!active()) return;
    count(4);
    if (g_off[4]) return;
    uint64_t arc = 0;
    bool got = false;
    run_guarded(4, [&] { got = rdv(&arc, r[0] + 0x20); });
    if (!got) return;
    t_span_text = r[0] + 0x28;
    t_span_layout = arc ? arc + 0x10 : 0;
    static std::atomic<bool> once{false};
    if (!once.exchange(true)) vp_log("colors: first rich text span (layout %#llx)", (unsigned long long)t_span_layout);
}

void runs_pre(uint64_t* r, uint64_t*) {
    if (!active()) return;
    count(3);
    if (g_off[3] || !t_span_text) return;
    static std::atomic<int> seen{0};
    if (seen.load(std::memory_order_relaxed) < 3 && seen.fetch_add(1) < 3)
        vp_log("colors: runs paint: self %#llx, span layout %#llx, runs %llu", (unsigned long long)r[0],
               (unsigned long long)t_span_layout, (unsigned long long)r[4]);
    if (t_span_layout != r[0]) return;
    t_kind = 3;
    run_guarded(3, [&] { recolor(t_span_text, r[3], (size_t)r[4]); });
}

// ---- voice user names ----------------------------------------------------------------------------
void* g_text_color = nullptr;
thread_local uint64_t t_guild = 0, t_user = 0;

void voice_row_pre(uint64_t* r, uint64_t*) {
    uint64_t user = 0;
    t_guild = (uint32_t)r[1] == 1 ? r[2] : 0;
    if (r[3] < 0x10000 || !mac_safe_read(&user, (const void*)(r[3] + 0x48), 8)) user = 0;
    t_user = user;
}
}  // namespace

extern "C" void cinder_leaf_c(void* out, void* in, void** env) {
    cinder_call_sret2(cinder_leaf_orig, out, (uint64_t)in, (uint64_t)env);
    if (!t_user || !t_guild || !out || !env || !g_text_color) return;
    if (!cinder_plugin_enabled("RoleColorEverywhere", false)) return;
    uint64_t sp = 0;
    uint8_t speaking = 1;
    if (!mac_safe_read(&sp, env, 8) || !mac_safe_read(&speaking, (const void*)sp, 1) || (speaking & 1)) return;
    int32_t rgb = user_color("voice", t_guild, t_user);
    if (rgb <= 0) return;
    alignas(16) uint8_t tmp[0x88];
    memcpy(tmp, out, sizeof tmp);   // moved into text_color, which builds `out` again
    cinder_call_sret2(g_text_color, out, (uint64_t)tmp, ((uint32_t)rgb << 8) | 0xff);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("colors: voice user name coloured (%06x)", rgb);
}

// From decor_mac.cpp's text_paint pre-hook: the TextLayout state's lines (+0x30 count, inline at
// +0x38 when < 2, else {ptr, len} at +0x38), as decor_mac.cpp reads them.
void colors_mac_text_state(uint64_t st) {
    if (!active()) return;
    count(0);
    if (g_off[0]) return;
    run_guarded(0, [&] {
        uint64_t h[3];
        if (!rd(h, st + 0x30, sizeof h)) return;
        uint64_t lines = h[0] < 2 ? st + 0x38 : h[1], n = h[0] < 2 ? h[0] : h[2];
        if (n > 1000) return;
        // The bounds, as decor_mac.cpp reads them: +0x7c valid, +0x80 x, +0x84 y, +0x90 line height.
        uint8_t b[0x18];
        if (!rd(b, st + 0x7c, sizeof b)) return;
        header_color::Place at;
        memcpy(&at.x, b + 0x04, 4);
        memcpy(&at.y, b + 0x08, 4);
        memcpy(&at.line, b + 0x14, 4);
        const bool placed = n == 1 && (b[0] & 1);
        for (uint64_t i = 0; i < n; i++) recolor_line(lines + i * 0x38, placed ? &at : nullptr);
    });
}

void colors_mac_install() {
    int n = decor_pre_hook("wrapped_line_paint", &wrapped_pre) + decor_pre_hook("shaped_line_paint", &shaped_pre) +
            decor_pre_hook("rich_text_glyph_runs", &span_pre) + decor_pre_hook("shaped_line_paint_runs", &runs_pre);
    vp_log("colors: %d/4 paint hooks (text_paint: decor_mac.cpp)", n);
    g_text_color = cinder_symbol_opt("role_text_color");
    if (!g_text_color || !cinder_symbol_opt("voice_name_leaf") || !cinder_symbol_opt("voice_user_row")) {
        vp_log("colors: voice symbols missing, voice user colours off");
        return;
    }
    bool ok = cinder_hook("voice_name_leaf", (void*)&cinder_leaf_entry, &cinder_leaf_orig) &&
              decor_pre_hook("voice_user_row", &voice_row_pre);
    vp_log("colors: voice user names %s", ok ? "ready" : "off (hook failed)");
}
