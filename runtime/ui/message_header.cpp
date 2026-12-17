// Message decorations (Vencord's MessageDecorations API, text only): plugins' text is shown after
// the time in a message's header, in the timestamp's own style. See docs/ui-inject-research.md (A1).
//
// Phoenix (2.0.101321) builds a message header's time in header_time_build (0x6b6c75e, 20 arguments,
// returns a node handle): argument 1 is the message id, argument 10 the visible time ("2:41 PM") as a
// Rust String the builder takes over, argument 17 the full date for its tooltip. The hook replaces
// argument 10 with "2:41 PM  ·  decoration", allocated with Phoenix's own allocator; the old buffer
// is freed with Phoenix's dealloc.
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
#include <cstring>
#include <ctime>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/symbols.h"
#include "ui/native_page.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_message_decoration(uint64_t message_id, std::string& out);   // core/js.cpp
bool cinder_js_message_author_name(uint64_t message_id, const std::string& name, std::string& out);   // core/js.cpp

namespace {

constexpr uint32_t kTimeBodyRva = 0x6b6c75e;
const uint8_t kTimeBodyHead[16] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0x18};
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
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;
std::atomic<bool> g_failed{false};

struct Entry { std::string text; ULONGLONG at = 0; };
std::mutex g_mu;
std::unordered_map<uint64_t, Entry> g_cache;

std::string decoration_for(uint64_t id) {
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(id);
        if (it != g_cache.end() && now - it->second.at < kTtlMs) return it->second.text;
    }
    std::string text;
    bool asked = cinder_js_message_decoration(id, text);
    std::lock_guard<std::mutex> lk(g_mu);
    if (text == "\x01") return std::string();   // author not known yet: ask again next time
    if (!asked) {
        auto it = g_cache.find(id);
        return it != g_cache.end() ? it->second.text : std::string();
    }
    if (g_cache.size() >= kMaxCache) g_cache.clear();
    g_cache[id] = {text, now};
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

u64 __fastcall time_hook(ARGS20) {
    if (g_failed || !a1 || a10 < 0x10000) return g_orig(PASS20);
    if (!g_clock.load(std::memory_order_relaxed)) {
        RString t;
        char text[257];
        if (read_rstring(a10, &t, text)) {   // "2:41 PM" has letters, "14:41" none
            bool letters = false;
            for (u64 i = 0; i < t.len; i++) letters |= (text[i] | 0x20) >= 'a' && (text[i] | 0x20) <= 'z';
            g_clock = letters ? 12 : 24;
        }
    }
    std::string extra = decoration_for(a1);
    if (extra.empty()) return g_orig(PASS20);
    RString old;
    char time[257];
    if (!read_rstring(a10, &old, time)) {
        g_failed = true;
        vp_log("header: unexpected time text layout, message decorations off");
        return g_orig(PASS20);
    }
    std::string full = std::string(time, old.len) + "  \xc2\xb7  " + extra;   // U+00B7 middle dot
    char* buf = (char*)native_alloc(1, full.size());
    if (!buf) return g_orig(PASS20);
    memcpy(buf, full.data(), full.size());
    RString ours{full.size(), buf, full.size()};
    memcpy((void*)a10, &ours, sizeof ours);
    if (old.cap) g_dealloc(old.ptr, old.cap, 1);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 5) vp_log("header: message %llu: \"%s\"", (unsigned long long)a1, full.c_str());
    return g_orig(PASS20);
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
        if (it != g_names.end() && now - it->second.at < kTtlMs) return it->second.text;
    }
    std::string text;
    bool asked = cinder_js_message_author_name(id, name, text);
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_names.size() >= kMaxCache) g_names.clear();
    // Author not known yet: not cached, so the redraw that follows its loading asks again (as for
    // decorations). Only snowflake-shaped ids get here.
    if (text == "\x01") return std::string();
    if (!asked) {
        auto it = g_names.find(key);
        return it != g_names.end() ? it->second.text : std::string();
    }
    g_names[key] = {text, now};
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

u64 __fastcall name_hook(ARGS16) {
    if (g_name_failed || !snowflake_like(a1) || a2 < 0x10000 || !a3) return g_name_orig(PASS16);
    std::string name;
    if (!read_arc_str(a2, a3, &name)) {
        g_name_failed = true;
        vp_log("header: unexpected author name layout, plugin author names off");
        return g_name_orig(PASS16);
    }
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

constexpr uintptr_t kNameRva = 0x6b620b8;
const uint8_t kNameHead[16] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0xb8};

}  // namespace

// 12 or 24: the clock Phoenix uses for message times (learned from the first header drawn); 12 until then.
int cinder_clock_hours() { int c = g_clock.load(); return c ? c : 12; }

bool message_author_name_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe || !g_dealloc) return false;
    uint8_t* target = cinder_symbol_opt("header_author_name");
    if (!target && memcmp(exe + kNameRva, kNameHead, 16) == 0) target = exe + kNameRva;
    if (!target) { vp_log("header: author name producer not found on this build, plugin author names off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&name_hook, (void**)&g_name_orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("header: author name hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}

bool message_header_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* target = cinder_symbol_opt("header_time_build");
    if (!target && memcmp(exe + kTimeBodyRva, kTimeBodyHead, 16) == 0) target = exe + kTimeBodyRva;
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    if (!g_dealloc) { vp_log("header: rust_dealloc not found, message decorations off"); return false; }
    if (!target) { vp_log("header: time body not found on this build, message decorations off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&time_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("header: time builder hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    message_author_name_install();
    return st == MH_OK;
}
