// Channel list names (Cinder plugins' channelListName): a plugin can change the name a server's
// channel list shows for a channel, e.g. TypingIndicator appends who is typing.
//
// Phoenix (2.0.101321) makes each row's name label with label_new (0x3fea2db): (out label, &ElementId,
// ArcInner<str>*, len). The ElementId holds a key SmolStr at +0x10 ("ch-name" for channel rows,
// "cat-name" for categories) and the channel id at +8. The name Arc is moved in, as in the message
// header's author name producer (ui/message_header.cpp): a plugin's name goes in as a new Arc<str>
// from Phoenix's allocator and the caller's reference is released here.
// See docs/research-text-injection.md (section 3).
//
// Only voice channel rows build their name this way. Text channel rows come from a sidebar item
// builder (0xffb964e) that takes &item: the item holds the name
// as a SmolStr at +0x28 and the channel id at +0x70. For those Cinder puts a SmolStr of the plugin's
// name there for the call and puts Phoenix's back afterwards.
//
// Rows are rebuilt when Phoenix redraws the list; plugins call N.requestRedraw() when their answer
// changes. Answers are cached briefly per channel; the JS runtime is only asked when it is free.
#include <windows.h>
#include "core/seh.h"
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
bool cinder_js_channel_list_name(uint64_t channel_id, const std::string& name, std::string& out);   // core/js.cpp

namespace {

using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using label_t = u64(__fastcall*)(ARGS8);
label_t g_orig = nullptr;
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;
std::atomic<bool> g_failed{false};

constexpr uintptr_t kLabelRva = 0x3fea2db;
const uint8_t kLabelHead[32] = {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0xe8,0x02,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,
                                0x00,0x00,0x00,0x48,0xc7,0x85,0x60,0x02,0x00,0x00,0xfe,0xff,0xff,0xff,0x48,0x89};
constexpr ULONGLONG kTtlMs = 250;   // short: answers change while the list is open (typing)

struct Entry { std::string text; ULONGLONG at = 0; };
std::mutex g_mu;
std::unordered_map<std::string, Entry> g_cache;   // "id:name" -> answer

// The ElementId's key is the static SmolStr "ch-name" (tag 24: ptr at +0x18, len at +0x20).
bool channel_row(u64 id_ptr, u64* channel, const char* key = "ch-name") {
    SEH_TRY {
        const uint8_t* e = (const uint8_t*)id_ptr;
        size_t klen = strlen(key);
        if (e[0x10] != 24 || *(const u64*)(e + 0x20) != klen) return false;
        if (memcmp(*(const char* const*)(e + 0x18), key, klen) != 0) return false;
        *channel = *(const u64*)(e + 8);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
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

std::string name_for(u64 channel, const std::string& name) {
    std::string key = std::to_string(channel) + ":" + name;
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(key);
        if (it != g_cache.end() && now - it->second.at < kTtlMs) return it->second.text;
    }
    std::string text;
    bool asked = cinder_js_channel_list_name(channel, name, text);
    std::lock_guard<std::mutex> lk(g_mu);
    if (!asked) {   // JS busy: keep the last answer
        auto it = g_cache.find(key);
        return it != g_cache.end() ? it->second.text : std::string();
    }
    if (g_cache.size() >= 2000) g_cache.clear();
    g_cache[key] = {text, now};
    return text;
}

u64 swap_label(label_t orig, const char* key, ARGS8) {
    u64 channel = 0;
    if (g_failed || a3 < 0x10000 || !a4 || !channel_row(a2, &channel, key) || !channel) return orig(PASS8);
    std::string name;
    if (!read_arc_str(a3, a4, &name)) {
        g_failed = true;
        vp_log("channel list: unexpected name layout, plugin channel names off");
        return orig(PASS8);
    }
    std::string ours = name_for(channel, name);
    if (ours.empty() || ours == name) return orig(PASS8);
    size_t size = (16 + ours.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counters, then the bytes
    uint8_t* arc = (uint8_t*)native_alloc(8, size);
    if (!arc) return orig(PASS8);
    ((u64*)arc)[0] = 1;
    ((u64*)arc)[1] = 1;
    memcpy(arc + 16, ours.data(), ours.size());
    // Release the caller's reference to Phoenix's name (what label_new would have done with it).
    if (InterlockedDecrement64((volatile LONG64*)a3) == 0 && InterlockedDecrement64((volatile LONG64*)(a3 + 8)) == 0)
        g_dealloc((void*)a3, (16 + a4 + 7) & ~7ull, 8);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("channel list: name of %llu replaced (%zu bytes)", (unsigned long long)channel, ours.size());
    return orig(a1, a2, (u64)arc, ours.size(), a5, a6, a7, a8);
}

u64 __fastcall label_hook(ARGS8) { return swap_label(g_orig, "ch-name", PASS8); }

// ---- text rows: the sidebar item builder (&item, ...)
label_t g_item_orig = nullptr;
constexpr uintptr_t kItemRva = 0xffb964e;
const uint8_t kItemHead[32] = {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x81,0xec,0xf8,
                               0x05,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00,0x00,0x00,0x0f,0x29,0xbd,0x60,0x05};
size_t g_item_name = 0x28, g_item_id = 0x70;   // set per build in channel_list_install

// SmolStr (24 bytes): tag byte 0..23 = inline length with the bytes after it; 24 = &'static str
// (ptr +8, len +16); 25 = Arc<str> (ArcInner ptr +8, len +16).
// The bytes of a SmolStr, without touching std::string inside SEH_TRY.
bool smol_bytes(const uint8_t* p, const char** data, size_t* len) {
    SEH_TRY {
        uint8_t tag = p[0];
        if (tag <= 23) { *data = (const char*)p + 1; *len = tag; return true; }
        u64 ptr = *(const u64*)(p + 8), n = *(const u64*)(p + 16);
        if (n > 512 || ptr < 0x10000) return false;
        if (tag == 24) { *data = (const char*)ptr; *len = (size_t)n; volatile char c = n ? *(const char*)ptr : 0; (void)c; return true; }
        if (tag == 25) {
            u64 strong = *(const u64*)ptr;
            if (strong == 0 || strong > (1ull << 40)) return false;
            *data = (const char*)(ptr + 16); *len = (size_t)n; return true;
        }
        return false;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool read_u64(const uint8_t* p, u64* out) {
    SEH_TRY { *out = *(const u64*)p; return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool read_smol(const uint8_t* p, std::string* out) {
    const char* data = nullptr;
    size_t len = 0;
    if (!smol_bytes(p, &data, &len)) return false;
    out->assign(data, len);
    return true;
}

u64 __fastcall item_hook(ARGS8) {
    uint8_t* item = (uint8_t*)a1;
    std::string name;
    u64 channel = 0;
    if (g_failed || a1 < 0x10000) return g_item_orig(PASS8);
    if (!read_u64(item + g_item_id, &channel) || channel < (1ull << 32) || !read_smol(item + g_item_name, &name) || name.empty()) return g_item_orig(PASS8);
    std::string ours = name_for(channel, name);
    if (ours.empty() || ours == name) return g_item_orig(PASS8);

    uint8_t saved[24], repl[24] = {};
    uint8_t* arc = nullptr;
    if (ours.size() <= 23) {
        repl[0] = (uint8_t)ours.size();
        memcpy(repl + 1, ours.data(), ours.size());
    } else {
        size_t size = (16 + ours.size() + 7) & ~(size_t)7;
        arc = (uint8_t*)native_alloc(8, size);
        if (!arc) return g_item_orig(PASS8);
        ((u64*)arc)[0] = 1;
        ((u64*)arc)[1] = 1;
        memcpy(arc + 16, ours.data(), ours.size());
        repl[0] = 25;
        *(u64*)(repl + 8) = (u64)arc;
        *(u64*)(repl + 16) = ours.size();
    }
    memcpy(saved, item + g_item_name, 24);
    memcpy(item + g_item_name, repl, 24);
    u64 r = g_item_orig(PASS8);
    memcpy(item + g_item_name, saved, 24);
    // Our reference; the row keeps its own clone if it took one.
    if (arc && InterlockedDecrement64((volatile LONG64*)arc) == 0 && InterlockedDecrement64((volatile LONG64*)(arc + 8)) == 0)
        g_dealloc(arc, (16 + ours.size() + 7) & ~(size_t)7, 8);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3) vp_log("channel list: text row name of %llu replaced (%zu bytes)", (unsigned long long)channel, ours.size());
    return r;
}


}  // namespace

bool channel_list_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    uint8_t* target = cinder_symbol_opt("channel_list_label");
    if (!target && memcmp(exe + kLabelRva, kLabelHead, sizeof kLabelHead) == 0) target = exe + kLabelRva;
    if (!g_dealloc) { vp_log("channel list: rust_dealloc not found, plugin channel names off"); return false; }
    MH_STATUS st = MH_ERROR_NOT_INITIALIZED;
    if (target) {
        st = MH_CreateHook(target, (void*)&label_hook, (void**)&g_orig);
        if (st == MH_OK) st = MH_EnableHook(target);
        vp_log("channel list: name label hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    } else vp_log("channel list: name label not found on this build, plugin names on voice rows off");
    uint8_t* item = cinder_symbol_opt("channel_list_item");
    if (!item && memcmp(exe + kItemRva, kItemHead, sizeof kItemHead) == 0) item = exe + kItemRva;
    // The item's fields moved on 2.0.101652 (name +0x28 -> +0x68, id +0x70 -> +0xc8): read per build.
    int64_t fname = cinder_field("channel_item_name", 0x28), fid = cinder_field("channel_item_id", 0x70);
    if (item && (fname < 0 || fid < 0)) { vp_log("channel list: sidebar item fields unknown, text rows off"); item = nullptr; }
    else if (item) { g_item_name = (size_t)fname; g_item_id = (size_t)fid; }
    if (item) {
        MH_STATUS si = MH_CreateHook(item, (void*)&item_hook, (void**)&g_item_orig);
        if (si == MH_OK) si = MH_EnableHook(item);
        vp_log("channel list: sidebar item hook @ +%#llx: %s", (unsigned long long)(item - exe), MH_StatusToString(si));
        if (si == MH_OK) return true;
    } else vp_log("channel list: sidebar item builder not found, plugin names on text rows off");
    return st == MH_OK;
}
