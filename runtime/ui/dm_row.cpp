// Direct message list rows: the MemberListDecorators API for DMs (props.type "dm", text only).
//
// Phoenix (2.0.101321) renders each DM row with 0x162db85 (dm_row_view.rs):
// (out, &DmRowView, &row, window, cx). The view holds the DM channel id at +0x18 and the
// recipient's user id at +0x28 (checked live; a group DM has no single recipient). `row` is a struct
// the render owns and drops; its name is an Arc<str> {ArcInner*, len} at +0x48, which the render
// turns into the SmolStr every name element of the row is made from (the styled-name branch's
// "dm-name" text and the plain branch alike).
//
// Cinder puts a new Arc<str> of "name  decoration" (Phoenix's allocator, counts 1/1) at +0x48 before
// the call and releases Phoenix's reference itself: the render drops ours with the struct. Checked
// live on a styled-name DM, a bot and Discord's system DM. (Putting Phoenix's back after the call is
// wrong: the render has dropped the field by then.)
//
// The render returns an AnyElement through `out` (its last call is an Element's into_any into
// out; 2.0.101989: 0x15adb31, out copied on as 0x20 bytes by the row wrapper 0x15bd7bc). Plugin
// elements for above a row (PinDMs' category headers) wrap it there: the slot "dm-top:<channel>"
// (ui/ui_inject.cpp), drawn only while some plugin fills one.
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
#include "ui/ui_inject.h"

#include "core/log.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out);   // core/js.cpp

void modal_capture(void* window, void* app);   // ui/modal.cpp

namespace {
using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn_t = u64(__fastcall*)(ARGS8);

constexpr size_t kViewChannel = 0x18, kViewUser = 0x28, kRowName = 0x48;

fn_t g_row_orig = nullptr;
using Dealloc = void (*)(void* ptr, size_t size, size_t align);
Dealloc g_dealloc = nullptr;
std::atomic<bool> g_failed{false};

// ---- (channel) -> text, asked again after 3 s; kept while the JS thread is busy
struct Deco { std::string text; ULONGLONG at; uint32_t gen; };
std::mutex g_mu;
std::unordered_map<u64, Deco> g_decos;

std::string decoration_for(u64 channel, u64 user) {
    ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_decos.find(channel);
        if (it != g_decos.end() && now - it->second.at < 3000 && it->second.gen == cinder_deco_gen()) return it->second.text;
    }
    std::string text;
    uint32_t gen = cinder_deco_gen();   // before asking: a change while JS answers asks again
    bool asked = cinder_js_dm_decoration(channel, user, text);
    std::lock_guard<std::mutex> lk(g_mu);
    if (!asked) { auto it = g_decos.find(channel); return it != g_decos.end() ? it->second.text : std::string(); }
    if (g_decos.size() > 2000) g_decos.clear();
    if (text.size() > 200) {   // cut on a UTF-8 character boundary
        size_t cut = 200;
        while (cut > 0 && (uint8_t(text[cut]) & 0xc0) == 0x80) cut--;
        text.resize(cut);
    }
    g_decos[channel] = {text, now, gen};
    return text;
}

bool read_ids(const uint8_t* view, u64* channel, u64* user) {
    SEH_TRY {
        *channel = *(const u64*)(view + kViewChannel);
        *user = *(const u64*)(view + kViewUser);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// The row's name: an Arc<str> whose counts look alive, holding up to 512 bytes.
bool read_name(const uint8_t* row, u64* arc, u64* len, std::string* out) {
    SEH_TRY {
        *arc = *(const u64*)(row + kRowName);
        *len = *(const u64*)(row + kRowName + 8);
        if (*arc < 0x10000 || *len > 512) return false;
        u64 strong = *(const u64*)*arc, weak = *(const u64*)(*arc + 8);
        if (strong == 0 || strong > (1ull << 32) || weak == 0 || weak > (1ull << 32)) return false;
        out->assign((const char*)*arc + 16, (size_t)*len);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void release_arc(u64 arc, u64 len) {
    if (InterlockedDecrement64((volatile LONG64*)arc) == 0 && InterlockedDecrement64((volatile LONG64*)(arc + 8)) == 0)
        g_dealloc((void*)arc, (16 + len + 7) & ~7ull, 8);
}

// The name decoration, put into the row before the render (nothing when there is none).
void decorate_name(u64 a3, u64 channel, u64 user) {
    std::string deco = decoration_for(channel, user < (1ull << 32) ? 0 : user);
    if (deco.empty()) return;
    uint8_t* row = (uint8_t*)a3;
    u64 old = 0, len = 0;
    std::string name;
    if (!read_name(row, &old, &len, &name)) {
        g_failed = true;
        vp_log("dm row: unexpected row layout, DM decorators off");
        return;
    }
    std::string ours = name + "  " + deco;
    size_t size = (16 + ours.size() + 7) & ~(size_t)7;   // ArcInner<str>: two counters, then the bytes
    uint8_t* arc = (uint8_t*)native_alloc(8, size);
    if (!arc) return;
    ((u64*)arc)[0] = 1;
    ((u64*)arc)[1] = 1;
    memcpy(arc + 16, ours.data(), ours.size());
    // The render owns `row` and drops it, ours included; Phoenix's reference is released here.
    *(u64*)(row + kRowName) = (u64)arc;
    *(u64*)(row + kRowName + 8) = ours.size();
    release_arc(old, len);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("dm row: decorators on a DM name (%zu bytes)", ours.size());
}

u64 __fastcall row_hook(ARGS8) {
    // a4: the Window, a5: the Context (App* first). DM rows draw on the home screen, where the
    // chat bar (the other capture point) may not have been drawn yet this session.
    if (a4 >= 0x10000 && a5 >= 0x10000) modal_capture((void*)a4, *(void**)a5);
    u64 channel = 0, user = 0;
    bool ids = a2 >= 0x10000 && read_ids((const uint8_t*)a2, &channel, &user) && channel >= (1ull << 32);
    if (ids && !g_failed && a3 >= 0x10000) decorate_name(a3, channel, user);
    u64 r = g_row_orig(PASS8);
    if (ids && a1 >= 0x10000) ui_inject_dm((void*)a1, channel);   // the slot "dm-top:<channel>" above it
    return r;
}

}  // namespace

bool dm_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* row = cinder_symbol_opt("dm_row_render");
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    if (!row || !g_dealloc) { vp_log("dm row: renderer not found on this build, DM decorators off"); return false; }
    MH_STATUS st = MH_CreateHook(row, (void*)&row_hook, (void**)&g_row_orig);
    if (st == MH_OK) st = MH_EnableHook(row);
    vp_log("dm row: hook @ +%#llx: %s", (unsigned long long)(row - exe), MH_StatusToString(st));
    return st == MH_OK;
}
