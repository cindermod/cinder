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
// Only voice channel rows build their name this way. Text channel rows draw the name inside the row
// component (0xffda330, reached through a vtable), which was not mapped yet: plugin names show on
// voice rows only for now.
//
// Rows are rebuilt when Phoenix redraws the list; plugins call N.requestRedraw() when their answer
// changes. Answers are cached briefly per channel; the JS runtime is only asked when it is free.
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
    __try {
        const uint8_t* e = (const uint8_t*)id_ptr;
        size_t klen = strlen(key);
        if (e[0x10] != 24 || *(const u64*)(e + 0x20) != klen) return false;
        if (memcmp(*(const char* const*)(e + 0x18), key, klen) != 0) return false;
        *channel = *(const u64*)(e + 8);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool read_arc_str(u64 arc, u64 len, std::string* out) {
    __try {
        if (len > 512) return false;
        u64 strong = *(const u64*)arc;
        if (strong == 0 || strong > (1ull << 40)) return false;
        out->assign((const char*)(arc + 16), (size_t)len);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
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


}  // namespace

bool channel_list_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    uint8_t* target = cinder_symbol_opt("channel_list_label");
    if (!target && memcmp(exe + kLabelRva, kLabelHead, sizeof kLabelHead) == 0) target = exe + kLabelRva;
    if (!target || !g_dealloc) { vp_log("channel list: name label not found on this build, plugin channel names off"); return false; }
    MH_STATUS st = MH_CreateHook(target, (void*)&label_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(target);
    vp_log("channel list: name label hook @ +%#llx: %s", (unsigned long long)(target - exe), MH_StatusToString(st));
    return st == MH_OK;
}
