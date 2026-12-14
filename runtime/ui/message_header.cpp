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
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include "MinHook.h"
#include "core/symbols.h"
#include "ui/native_page.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
bool cinder_js_message_decoration(uint64_t message_id, std::string& out);   // core/js.cpp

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
    __try {
        memcpy(s, (const void*)p, sizeof *s);
        if (s->len > 256 || s->len > s->cap || !s->ptr) return false;
        memcpy(text, s->ptr, s->len);
        text[s->len] = 0;
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall time_hook(ARGS20) {
    if (g_failed || !a1 || a10 < 0x10000) return g_orig(PASS20);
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

}  // namespace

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
    return st == MH_OK;
}
