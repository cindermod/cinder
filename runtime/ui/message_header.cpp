// Message decorations (Vencord's MessageDecorations API, text only): plugins' text is shown after
// the time in a message's header, in the timestamp's own style. See docs/ui-inject-research.md (A1).
//
// Phoenix (2.0.101321) builds a message header's time in header_time_build (0x6b6c75e, 20 arguments,
// returns a node handle): argument 1 is the message id, argument 10 the visible time ("2:41 PM") as a
// Rust String the builder takes over, argument 17 the full date for its tooltip. The hook replaces
// argument 10 with "2:41 PM  ·  decoration", allocated with Phoenix's own allocator; the old buffer
// is freed with Phoenix's dealloc. Tooltips around a decoration are added to argument 17 the same way.
// Found by probing: the closure body in docs/ui-inject-research.md (0xc025e40) never runs for chat
// messages on this build, and the 0x88-byte argument 7 is not the time Div (adding a child to it
// corrupted the heap).
//
// Plugins answer once per message, cached for a few seconds; the JS runtime is only asked when it
// is free (never waited on while Phoenix draws).
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <algorithm>
#include <cctype>
#include <cstring>
#include <ctime>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/smolstr.h"
#include "core/compared_builds.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#include "ui/name_contrast.h"
#include "ui/native_page.h"
#include "ui/themes.h"
#include "ui/tooltip.h"

#include "core/log.h"
#include "core/hook_batch.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
bool cinder_js_message_decoration(uint64_t message_id, std::string& out);   // core/js.cpp
bool cinder_js_message_author_name(uint64_t message_id, const std::string& name, std::string& out);   // core/js.cpp
bool cinder_js_author_color(uint64_t message_id, const std::string& name, bool colored, int32_t* rgb);   // core/js.cpp
void* modal_app();   // ui/modal.cpp
#ifdef _WIN32
bool modal_refresh_views();
#endif

namespace {

constexpr ULONGLONG kTtlMs = 3000;
constexpr size_t kMaxCache = 4000;

// The header time builder takes 20 register/stack arguments and returns a node handle in rax.
// The detour forwards them all unchanged (Win64: the caller owns the stack argument area).
using u64 = uint64_t;
#define ARGS20 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, \
               u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, u64 a17, u64 a18, u64 a19, u64 a20
#define PASS20 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18, a19, a20
using body_t = u64(__fastcall*)(ARGS20);
body_t g_orig = nullptr;
#define ARGS21 ARGS20, u64 a21
#define PASS21 PASS20, a21
using body_21_t = u64(__fastcall*)(ARGS21);
body_21_t g_orig_21 = nullptr;
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;
std::atomic<bool> g_failed{false};

struct Entry { std::string text; ULONGLONG at = 0; uint32_t gen = 0; bool hover = false; };
std::mutex g_mu;
std::unordered_map<uint64_t, Entry> g_cache;

// JS was busy when a message asked for something it has no current answer to: drawn again soon, or it would stay without it
// until something else draws the chat. All messages share the tries, which an answer gives back; those of one moment are one.
struct Retry {
    static constexpr int kTries = 5;
    static constexpr ULONGLONG kMomentMs = 100;
    bool missed(ULONGLONG now) {
        if (!tries || now - last >= kMomentMs) {
            if (tries >= kTries) return false;
            tries++;
            last = now;
        }
        return true;
    }
    int tries = 0;
    ULONGLONG last = 0;
} g_decoration_retry, g_name_retry, g_color_retry;   // (under g_mu)

void draw_again() {
#ifdef _WIN32
    if (modal_refresh_views()) return;   // (at most every half second, however many ask)
#endif
    native_page_request_redraw();
}

std::string decoration_for(uint64_t id) {
    ULONGLONG now = GetTickCount64();
    const bool hover = tooltip_hover_ready();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(id);
        if (it != g_cache.end() && it->second.hover == hover && now - it->second.at < kTtlMs &&
            it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_message_decoration(id, text);
    if (text == "\x01") return std::string();   // author not known yet: ask again next time
    if (!asked) {
        // A busy renderer may keep an expired answer only for the same plugin state.
        bool again;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            auto it = g_cache.find(id);
            if (it != g_cache.end() && it->second.gen == gen && it->second.hover == hover)
                return it->second.text;
            again = g_decoration_retry.missed(now);
        }
        if (again) draw_again();
        return {};
    }
    std::lock_guard<std::mutex> lk(g_mu);
    g_decoration_retry.tries = 0;
    if (g_cache.size() >= kMaxCache) g_cache.clear();
    g_cache[id] = {text, now, gen, hover};
    return text;
}


// The visible time, argument 10: a Rust String {cap, ptr, len} the builder takes over (and frees).
// It is replaced by "time  ·  decoration" in memory from Phoenix's own allocator, and the old
// buffer is freed with Phoenix's dealloc, so ownership stays exactly as Phoenix expects.
struct RString { u64 cap; char* ptr; u64 len; };

bool read_rstring(u64 p, RString* s, char* text /*257*/) {
    SEH_TRY {
        memcpy(s, (const void*)p, sizeof *s);
        if (s->len > 256 || s->len > s->cap || !s->ptr) return false;
        memcpy(text, s->ptr, s->len);
        text[s->len] = 0;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

std::atomic<int> g_clock{0};   // Phoenix's clock in message headers: 0 not seen yet, 12 or 24

// Plugins' tooltips (Vencord's Tooltip around a decoration) go under the full date in the time's
// own tooltip, argument 17 (18 in header_time_build_21): a SmolStr (24 bytes, first byte 0..23
// inline length with the bytes at +1, 24 a static str and 25 an Arc<str>, each {ptr, len} at +8) that the builder takes over
// ("Tuesday, December 15, 2026 9:56 AM", an Arc<str>, on 2.0.101652 and 2.0.101321 alike). It is
// replaced by one made with Phoenix's SmolStr::new and the old one is released. It is only touched
// when it reads as the full date of the visible time (both hold its "h:mm"), so a builder whose
// arguments moved keeps its tooltip and Cinder's tooltips are off (logged once).
std::atomic<bool> g_tip_failed{false};

// "h:mm" (or "hh:mm") in a time text, empty if none.
std::string clock_of(const char* text, u64 len) {
    for (u64 i = 0; i + 2 < len; i++) {
        if (text[i] != ':' || i == 0) continue;
        if (!isdigit((unsigned char)text[i - 1]) || !isdigit((unsigned char)text[i + 1]) || !isdigit((unsigned char)text[i + 2])) continue;
        u64 start = i - 1;
        if (start > 0 && isdigit((unsigned char)text[start - 1])) start--;
        return std::string(text + start, i + 3 - start);
    }
    return std::string();
}

bool read_smol(u64 p, std::string* out, uint8_t* tag) {
    SEH_TRY {
        const uint8_t* b = (const uint8_t*)p;
        *tag = b[0];
        if (b[0] < 24) { out->assign((const char*)b + 1, b[0]); return true; }
        if (b[0] != 24 && b[0] != 25) return false;
        const uint8_t* ptr = *(const uint8_t* const*)(b + 8);
        u64 len = *(const u64*)(b + 16);
        if (!ptr || len > 512) return false;
        if (b[0] == 25) {
            u64 strong = *(const u64*)ptr;
            if (strong == 0 || strong > (1ull << 40)) return false;
            ptr += 16;
        }
        out->assign((const char*)ptr, (size_t)len);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool add_tooltip(u64 time_arg, u64 tip_arg, const std::string& tips) {
    if (g_tip_failed || tip_arg < 0x10000) return false;
    RString time;
    char time_text[257];
    std::string tip, clock;
    uint8_t tag = 0xff;
    if (read_rstring(time_arg, &time, time_text)) clock = clock_of(time_text, time.len);
    bool ok = read_smol(tip_arg, &tip, &tag);
    if (!ok || clock.empty() || tip.find(clock) == std::string::npos) {
        g_tip_failed = true;
        vp_log("header: the time's tooltip is not where it was (first byte %u, read %d), plugin tooltips in "
               "message headers off", (unsigned)tag, (int)ok);
        return false;
    }
    std::string full = tip + "\n" + utf8_cut(tips, 1000);
    uint8_t ours[24] = {};
    if (!cinder_smolstr_make(ours, full.data(), full.size())) return false;
    uint8_t old[24];
    memcpy(old, (const void*)tip_arg, 24);
    memcpy((void*)tip_arg, ours, 24);
    cinder_smolstr_drop(old);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3)
        vp_log("header: %zu plugin tooltip line(s) added to the time's tooltip", (size_t)1 + std::count(tips.begin(), tips.end(), '\n'));
    return true;
}

// Adds the plugins' text for the message to its time, and their tooltips to the date.
void decorate(u64 id, u64 time_arg, u64 tip_arg) {
    if (g_failed || !id || time_arg < 0x10000) return;
    if (!g_clock.load(std::memory_order_relaxed)) {
        RString t;
        char text[257];
        if (read_rstring(time_arg, &t, text)) {   // "2:41 PM" has letters, "14:41" none
            bool letters = false;
            for (u64 i = 0; i < t.len; i++) letters |= (text[i] | 0x20) >= 'a' && (text[i] | 0x20) <= 'z';
            g_clock = letters ? 12 : 24;
        }
    }
    std::string extra = decoration_for(id);
    if (extra.empty()) return;
    std::string tips;
    if (size_t sep = extra.find('\x1e'); sep != std::string::npos) { tips = extra.substr(sep + 1); extra.resize(sep); }
    if (!tips.empty()) add_tooltip(time_arg, tip_arg, tips);
    if (extra.empty()) return;
    RString old;
    char time[257];
    if (!read_rstring(time_arg, &old, time)) {
        g_failed = true;
        vp_log("header: unexpected time text layout, message decorations off");
        return;
    }
    std::string full = std::string(time, old.len) + "  \xc2\xb7  " + extra;   // U+00B7 middle dot
    char* buf = (char*)native_alloc(1, full.size());
    if (!buf) return;
    memcpy(buf, full.data(), full.size());
    RString ours{full.size(), buf, full.size()};
    memcpy((void*)time_arg, &ours, sizeof ours);
    if (old.cap) g_dealloc(old.ptr, old.cap, 1);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 5) vp_log("header: message %llu: %zu bytes added to the time", (unsigned long long)id, full.size() - (size_t)old.len);
}

u64 __fastcall time_hook(ARGS20) {
    decorate(a1, a10, a17);
    return g_orig(PASS20);
}
// Canary 2.0.102307 (header_time_build_21): one more argument before the date and one at the end.
u64 __fastcall time_hook_21(ARGS21) {
    decorate(a1, a10, a18);
    return g_orig_21(PASS21);
}

// ---- author name -------------------------------------------------------------------------------
// The header's name producer (0x6b620b8 on 2.0.101321, 8 arguments) gets the message id (a1) and
// the author name as an Arc<str> moved in: a2 = the ArcInner {strong, weak, bytes}, a3 = length.
// A plugin's name goes in as a new Arc<str> from Phoenix's allocator (the producer releases it like
// its own); the caller's reference is released here instead, as the producer would have.
// 8 arguments on 2.0.101321, 10 on 2.0.101652: the hook passes 16 through, so a producer that grew
// more arguments still gets all of its own (a pass-through with too few crashed Phoenix).
#define ARGS16 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, \
               u64 a9, u64 a10, u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16
#define PASS16 a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16
using name_t = u64(__fastcall*)(ARGS16);
name_t g_name_orig = nullptr;
std::atomic<bool> g_name_failed{false};
std::unordered_map<std::string, Entry> g_names;   // "id:name" -> answer (under g_mu)

std::string author_name_for(uint64_t id, const std::string& name) {
    std::string key = std::to_string(id) + ":" + name;
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_names.find(key);
        if (it != g_names.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_message_author_name(id, name, text);
    std::unique_lock<std::mutex> lk(g_mu);
    if (g_names.size() >= kMaxCache) g_names.clear();
    // Author not known yet: not cached, so the redraw that follows its loading asks again (as for
    // decorations). Only snowflake-shaped ids get here.
    if (text == "\x01") return std::string();
    if (!asked) {
        auto it = g_names.find(key);
        const std::string last = it != g_names.end() ? it->second.text : std::string();
        const bool current = it != g_names.end() && it->second.gen == gen;   // only old: good enough until the next frame
        const bool again = !current && g_name_retry.missed(now);
        lk.unlock();
        if (again) draw_again();
        return last;
    }
    g_name_retry.tries = 0;
    g_names[key] = {text, now, gen};
    return text;
}

bool read_arc_str(u64 arc, u64 len, std::string* out) {
    SEH_TRY {
        if (len > 512) return false;
        u64 strong = *(const u64*)arc;
        if (strong == 0 || strong > (1ull << 40)) return false;
        out->assign((const char*)(arc + 16), (size_t)len);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// A message id is a snowflake: a millisecond timestamp since 2015 in the top 42 bits. The producer has
// a second caller whose first argument was not checked; anything else is left alone.
bool snowflake_like(u64 id) {
    const u64 ms = id >> 22;
    const u64 now = (u64)time(nullptr) * 1000 - 1420070400000ull;
    return ms > 0 && ms < now + 86400000ull;
}

// ---- author colour -----------------------------------------------------------------------------
// Plugins' userColor("author", ..). The producer's argument 4 points to the name's colour,
//   { u8 set; f32 h, s, l, a at +4 }   (set 0: no role colour, the theme's is used)
// which it only reads, once (0x5f0a0a2 on 2.0.101989). The hook passes a pointer to its own.
// A name with a gradient (argument 6, a ready-made element) is drawn over it and keeps its colours.
struct NameColor { uint8_t set, pad[3]; float h, s, l, a; };
static_assert(sizeof(NameColor) == 20);
bool g_color_on = false;

// Whether the producer still reads argument 4 as above: kept in r14 (mov r14, r9 at +0x34), then
// lea rax, [r14 + 4]; cmp byte [r14], 0; cmovne r13, rax; movups xmm0, [r13].
bool reads_name_color(const uint8_t* fn) {
    static const uint8_t keep[] = {0x4d, 0x89, 0xce};
    static const uint8_t use[] = {0x49, 0x8d, 0x46, 0x04, 0x41, 0x80, 0x3e, 0x00, 0x4c, 0x0f, 0x45, 0xe8, 0x41, 0x0f, 0x10, 0x45, 0x00};
    constexpr size_t kLook = 0xc00;
    SEH_TRY {
        if (memcmp(fn + 0x34, keep, sizeof keep) != 0) return false;
        for (size_t i = 0x34 + sizeof keep; i + sizeof use <= kLook; i++)
            if (memcmp(fn + i, use, sizeof use) == 0) return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    return false;
}
std::atomic<bool> g_color_failed{false};
struct ColorEntry { int32_t rgb = -1; ULONGLONG at = 0; uint32_t gen = 0; };
std::unordered_map<std::string, ColorEntry> g_colors;   // "id:colored:name" -> answer (under g_mu)

int32_t author_color_for(u64 id, const std::string& name, bool colored) {
    std::string key = std::to_string(id) + (colored ? ":1:" : ":0:") + name;
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_colors.find(key);
        if (it != g_colors.end() && now - it->second.at < kTtlMs && it->second.gen == cinder_deco_gen()) return it->second.rgb;
    }
    int32_t rgb = -1;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_author_color(id, name, colored, &rgb);
    std::unique_lock<std::mutex> lk(g_mu);
    if (!asked) {
        auto it = g_colors.find(key);
        const int32_t last = it != g_colors.end() ? it->second.rgb : -1;
        const bool current = it != g_colors.end() && it->second.gen == gen;   // only old: good enough until the next frame
        const bool again = !current && g_color_retry.missed(now);
        lk.unlock();
        if (again) draw_again();
        return last;
    }
    g_color_retry.tries = 0;
    if (rgb == -2) return -1;   // author not known yet: ask again next time
    if (g_colors.size() >= kMaxCache) g_colors.clear();
    g_colors[key] = {rgb, now, gen};
    return rgb;
}

// name_readable's answer per colour and background: it searches, and names are drawn every frame.
std::unordered_map<u64, NameHsl> g_readable;   // (under g_mu)

NameHsl readable_for(uint32_t rgb, uint32_t background) {
    u64 key = (u64)rgb << 32 | background;
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_readable.find(key);
    if (it != g_readable.end()) return it->second;
    if (g_readable.size() >= kMaxCache) g_readable.clear();
    return g_readable[key] = name_readable(rgb, background);
}

bool read_color(u64 p, NameColor* c) {
    SEH_TRY { memcpy(c, (const void*)p, sizeof *c); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
    if (c->set > 1) return false;
    if (!c->set) return true;
    for (float* v : {&c->h, &c->s, &c->l, &c->a}) {
        if (!(*v >= 0.0f && *v <= 1.001f)) return false;   // rounding can end just above 1 (#0101ff)
        if (*v > 1.0f) *v = 1.0f;
    }
    return true;
}

// The colour a plugin gives this name, in *ours; false to keep Phoenix's.
bool author_color(u64 id, const std::string& name, u64 arg, NameColor* ours) {
    if (!g_color_on || g_color_failed) return false;
    NameColor theirs;
    if (arg < 0x10000 || !read_color(arg, &theirs)) {
        g_color_failed = true;
        vp_log("header: unexpected author colour layout, plugin author colours off");
        return false;
    }
    int32_t rgb = author_color_for(id, name, theirs.set == 1);
    if (rgb <= 0) return false;
    NameHsl c = readable_for((uint32_t)rgb, themes_token(modal_app(), "chat-background-default", 0x323339ff) >> 8);
    *ours = {1, {}, c.h, c.s, c.l, theirs.set ? theirs.a : 1.0f};
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("header: author name of %llu coloured (%06x)", (unsigned long long)id, (unsigned)rgb);
    return true;
}

u64 __fastcall name_hook(ARGS16) {
    if (g_name_failed || !snowflake_like(a1) || a2 < 0x10000 || !a3) return g_name_orig(PASS16);
    std::string name;
    if (!read_arc_str(a2, a3, &name)) {
        g_name_failed = true;
        vp_log("header: unexpected author name layout, plugin author names off");
        return g_name_orig(PASS16);
    }
    NameColor color;
    if (author_color(a1, name, a4, &color)) a4 = (u64)&color;
    std::string ours = author_name_for(a1, name);
    if (ours.empty() || ours == name) return g_name_orig(PASS16);
    size_t size = (16 + ours.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counters, then the bytes
    uint8_t* arc = (uint8_t*)native_alloc(8, size);
    if (!arc) return g_name_orig(PASS16);
    ((u64*)arc)[0] = 1;
    ((u64*)arc)[1] = 1;
    memcpy(arc + 16, ours.data(), ours.size());
    // Release the caller's reference to Phoenix's name (what the producer would have done).
    if (InterlockedDecrement64((volatile LONG64*)a2) == 0 && InterlockedDecrement64((volatile LONG64*)(a2 + 8)) == 0)
        g_dealloc((void*)a2, (16 + a3 + 7) & ~7ull, 8);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("header: author name of %llu replaced (%zu bytes)", (unsigned long long)a1, ours.size());
    return g_name_orig(a1, (u64)arc, ours.size(), a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16);
}


}  // namespace

// 12 or 24: the clock Phoenix uses for message times (learned from the first header drawn); 12 until then.
int cinder_clock_hours() { int c = g_clock.load(); return c ? c : 12; }

bool message_author_name_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe || !g_dealloc) return false;
    uint8_t* target = cinder_symbol_opt("header_author_name");
    if (!target) { vp_log("header: author name producer not found on this build, plugin author names off"); return false; }
    g_color_on = cinder_name_color_compared();   // where argument 4 was compared
    if (g_color_on && !reads_name_color(target)) {   // looked at before the hook changes its first bytes
        g_color_on = false;
        vp_log("header: the author name producer reads its colour in another way, plugin author colours off");
    }
    MH_STATUS st = MH_CreateHook(target, (void*)&name_hook, (void**)&g_name_orig);
    if (st == MH_OK) st = cinder_enable_hook(target);
    vp_log("header: author name hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}

bool message_header_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* newer = cinder_symbol_opt("header_time_build_21");
    uint8_t* target = newer ? newer : cinder_symbol_opt("header_time_build");
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    if (!g_dealloc) { vp_log("header: rust_dealloc not found, message decorations off"); return false; }
    if (!target) { vp_log("header: time body not found on this build, message decorations off"); return false; }
    MH_STATUS st = newer ? MH_CreateHook(target, (void*)&time_hook_21, (void**)&g_orig_21) : MH_CreateHook(target, (void*)&time_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(target);
    vp_log("header: time builder hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    message_author_name_install();
    return st == MH_OK;
}
// What of it went in (js/cinder.js's features "text.authorName" and "message.authorColor").
bool message_author_names_on() { return g_name_orig != nullptr; }
bool message_author_colors_on() { return g_name_orig && g_color_on; }
