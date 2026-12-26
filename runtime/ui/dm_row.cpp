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
// Linux (scanner/src/finders/names.rs): the same render and row, which it owns as well (the DM list
// clones it for each draw). The view's fields have not been compared there, so the channel comes from
// the row, which the render makes its "dm" key from; both offsets are the scan's (dm_row_name,
// dm_row_channel). The recipient is then the channel's (cinder.js dmDecoration).
//
// The render returns an AnyElement through `out` (its last call is an Element's into_any into
// out; 2.0.101989: 0x15adb31, out copied on as 0x20 bytes by the row wrapper 0x15bd7bc). Plugin
// elements for above a row (PinDMs' category headers) wrap it there: the slot "dm-top:<channel>"
// (ui/ui_inject.cpp), drawn only while some plugin fills one.
//
// The DM list does not measure its rows: it declares each one's height (checked live on
// 2.0.101989: a row with a header drawn in its slot overlapped the next one, and scrolling,
// resizing or collapsing did not change that). Its builder (dms.rs) makes a key per DM channel,
// dm_list_keys(&mut Vec<u64>, begin, end), then the list's entries from the keys,
// dm_list_heights(&mut {cap, ptr, len}, iter): 0x18 bytes each, {u64 key, u64, u32 height in
// quarter units at +0x10, ..}. Cinder notes the keys of channels whose slot has a fixed height
// (ui_inject_dm_height) and adds that height to their entries. So a slot is drawn only where both
// were found (2.0.101989 on), and only when its height is fixed; the row's own box keeps Phoenix's
// height and the row is drawn under the slot, in the room added below it.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include "MinHook.h"
#include "core/guarded.h"
#include "core/names_used.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/ui_inject.h"

#include "core/log.h"
#include "core/hook_batch.h"
uint32_t cinder_deco_gen();   // core/js.cpp: bumped when what decorators show changed
bool cinder_js_dm_decoration(unsigned long long channel, unsigned long long user, std::string& out);   // core/js.cpp

void modal_capture(void* window, void* app);   // ui/modal.cpp

namespace {
using u64 = uint64_t;
#define ARGS8 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8
#define PASS8 a1, a2, a3, a4, a5, a6, a7, a8
using fn_t = u64(__fastcall*)(ARGS8);

constexpr size_t kViewChannel = 0x18, kViewUser = 0x28;
size_t g_row_name = 0x48;
size_t g_row_channel = 0;   // Linux; 0: the view's

fn_t g_row_orig = nullptr;

// ---- the list's declared heights: extra room for the rows that have a slot above them
using keys_fn = void(__fastcall*)(u64* vec, const u64* begin, const u64* end);
using heights_fn = void(__fastcall*)(u64* acc, void* iter);
keys_fn g_keys_orig = nullptr;
heights_fn g_heights_orig = nullptr;
std::atomic<bool> g_heights_on{false};
// Off: live on 2.0.101989 (0.35.8, 0.35.9) the entries' heights grew (the offset at +8 is always
// 0) but the list kept placing the rows below where they were, so a header overlapped the next DM.
// The list keeps its row sizes elsewhere (not found yet); until then no slot is drawn above rows.
constexpr bool kListRoom = false;
std::mutex g_key_mu;
std::unordered_map<u64, uint32_t> g_key_extra;   // list key -> extra height, quarter units

// SEH helpers (no C++ objects in them): ~0 / false when the memory cannot be read.
u64 read_len(const u64* vec) {
    SEH_TRY { return vec[2]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return ~0ull; }
}
bool read_keys(const u64* vec, u64 old, const u64* begin, size_t n, u64* keys, u64* channels) {
    SEH_TRY {
        if (vec[2] != old + n) return false;
        const u64* k = (const u64*)vec[1];
        for (size_t i = 0; i < n; i++) { keys[i] = k[old + i]; channels[i] = begin[i]; }
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// The entries old..len: their keys read out (add == nullptr), or add[i] quarter units put onto
// the height of each entry with a non-zero add[i]. Live on 2.0.101989 (0.35.8) a taller entry drew
// its row lower but the rows after it stayed where they were: the u64 at +8 is taken to be each
// entry's offset in the list (the heights before it), and is moved down by what was added above it
// when the entries show that (every offset = the one before + its height). *shifted: they did.
bool entries_io(const u64* acc, u64 old, u64* keys, size_t cap, const uint32_t* add, size_t* n, bool* shifted) {
    SEH_TRY {
        uint8_t* entries = (uint8_t*)acc[1];
        u64 len = acc[2];
        if (len < old || len - old > cap) return false;
        *n = (size_t)(len - old);
        auto at = [&](size_t i) { return entries + (old + i) * 0x18; };
        if (!add) {
            for (size_t i = 0; i < *n; i++) keys[i] = *(const u64*)at(i);
            return true;
        }
        bool prefix = *n >= 2;
        for (size_t i = 1; i < *n && prefix; i++)
            prefix = *(const u64*)(at(i) + 8) == *(const u64*)(at(i - 1) + 8) + *(const uint32_t*)(at(i - 1) + 0x10);
        u64 below = 0;   // added to the entries above this one
        for (size_t i = 0; i < *n; i++) {
            uint8_t* e = at(i);
            if (prefix) *(u64*)(e + 8) += below;
            if (!add[i]) continue;
            uint32_t* h = (uint32_t*)(e + 0x10);
            *h = *h > 0xffffffffu - add[i] ? 0xffffffffu : *h + add[i];
            below += add[i];
        }
        *shifted = prefix;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// The first entries as {+8, height}, for the log (SEH: nothing when unreadable).
int entries_peek(const u64* acc, u64 old, u64* out, int max) {
    SEH_TRY {
        uint8_t* entries = (uint8_t*)acc[1];
        u64 len = acc[2];
        int k = 0;
        for (u64 i = old; i < len && k < max; i++, k++) {
            out[k * 2] = *(const u64*)(entries + i * 0x18 + 8);
            out[k * 2 + 1] = *(const uint32_t*)(entries + i * 0x18 + 0x10);
        }
        return k;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

void __fastcall keys_hook(u64* vec, const u64* begin, const u64* end) {
    u64 old = read_len(vec);
    g_keys_orig(vec, begin, end);
    std::lock_guard<std::mutex> lk(g_key_mu);
    g_key_extra.clear();
    if (old == ~0ull || end <= begin || end - begin > 20000) return;
    size_t n = (size_t)(end - begin);
    std::vector<u64> keys(n), channels(n);
    if (!read_keys(vec, old, begin, n, keys.data(), channels.data())) return;
    for (size_t i = 0; i < n; i++) {
        float h = ui_inject_dm_height(channels[i]);
        if (h > 0 && h < 400) g_key_extra[keys[i]] = (uint32_t)(h * 4 + 0.5f);
    }
}

void __fastcall heights_hook(u64* acc, void* iter) {
    u64 old = read_len(acc);
    g_heights_orig(acc, iter);
    std::lock_guard<std::mutex> lk(g_key_mu);
    if (old == ~0ull || g_key_extra.empty()) return;
    constexpr size_t kMax = 20000;
    std::vector<u64> keys(kMax);
    size_t n = 0;
    bool shifted = false;
    if (!entries_io(acc, old, keys.data(), kMax, nullptr, &n, &shifted)) return;
    std::vector<uint32_t> add(n, 0);
    int grown = 0;
    for (size_t i = 0; i < n; i++) {
        auto it = g_key_extra.find(keys[i]);
        if (it != g_key_extra.end()) { add[i] = it->second; grown++; }
    }
    u64 peek[8] = {};
    int k = entries_peek(acc, old, peek, 4);
    if (!grown || !entries_io(acc, old, keys.data(), kMax, add.data(), &n, &shifted)) return;
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 3)
        vp_log("dm row: %d DM list row(s) made taller for the slots above them, %s (first %d of %zu: +8/height %llu/%llu %llu/%llu %llu/%llu %llu/%llu)",
               grown, shifted ? "rows below moved down" : "entries carry no offsets", k, n,
               peek[0], peek[1], peek[2], peek[3], peek[4], peek[5], peek[6], peek[7]);
}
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

bool read_ids(const uint8_t* view, const uint8_t* row, u64* channel, u64* user) {
    if (g_row_channel) { *user = 0; return guarded_copy(channel, row + g_row_channel, 8); }
    SEH_TRY {
        *channel = *(const u64*)(view + kViewChannel);
        *user = *(const u64*)(view + kViewUser);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// The row's name: an Arc<str> whose counts look alive, holding up to 512 bytes.
bool read_name(const uint8_t* row, u64* arc, u64* len, std::string* out) {
    SEH_TRY {
        *arc = *(const u64*)(row + g_row_name);
        *len = *(const u64*)(row + g_row_name + 8);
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
    *(u64*)(row + g_row_name) = (u64)arc;
    *(u64*)(row + g_row_name + 8) = ours.size();
    release_arc(old, len);
    static std::atomic<int> logged{0};
    if (logged.fetch_add(1) < 2) vp_log("dm row: decorators on a DM name (%zu bytes)", ours.size());
}

u64 __fastcall row_hook(ARGS8) {
    // a4: the Window, a5: the Context (App* first). DM rows draw on the home screen, where the
    // chat bar (the other capture point) may not have been drawn yet this session.
    void* app = nullptr;
    if (a4 >= 0x10000 && a5 >= 0x10000 && guarded_copy(&app, (const void*)a5, sizeof app)) modal_capture((void*)a4, app);
    const bool text = cinder_names_used(kNamesDm) && !g_failed;
    if (!text && !g_heights_on.load(std::memory_order_relaxed)) return g_row_orig(PASS8);
    u64 channel = 0, user = 0;
    bool ids = a2 >= 0x10000 && a3 >= 0x10000 && read_ids((const uint8_t*)a2, (const uint8_t*)a3, &channel, &user) && channel >= (1ull << 32);
    if (ids && text) decorate_name(a3, channel, user);
    u64 r = g_row_orig(PASS8);
    // The slot "dm-top:<channel>" above it: only where the list has made room for it.
    if (ids && a1 >= 0x10000 && g_heights_on.load(std::memory_order_relaxed)) {
        float h = ui_inject_dm_height(channel);
        if (h > 0) ui_inject_dm((void*)a1, channel);
        else if (h < 0) {
            static std::atomic<int> logged{0};
            if (logged.fetch_add(1) < 2) vp_log("dm row: a dm-top slot without a fixed height is not drawn (give it a height)");
        }
    }
    return r;
}

}  // namespace

bool dm_row_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* row = cinder_symbol_opt("dm_row_render");
    g_dealloc = (Dealloc)cinder_symbol_opt("rust_dealloc");
    if (!row || !g_dealloc) { vp_log("dm row: renderer not found on this build, DM decorators off"); return false; }
#ifdef __linux__
    const int64_t name = cinder_field("dm_row_name", 0), channel = cinder_field("dm_row_channel", 0);
    if (name <= 0 || channel <= 0) { vp_log("dm row: the row's name or channel not found on this build, DM decorators off"); return false; }
    g_row_name = (size_t)name;
    g_row_channel = (size_t)channel;
#endif
    MH_STATUS st = MH_CreateHook(row, (void*)&row_hook, (void**)&g_row_orig);
    if (st == MH_OK) st = cinder_enable_hook(row);
    vp_log("dm row: hook @ +%#llx: %s", (unsigned long long)(row - exe), MH_StatusToString(st));
    uint8_t* keys = cinder_symbol_opt("dm_list_keys");
    uint8_t* heights = cinder_symbol_opt("dm_list_heights");
    if (!kListRoom) {
        vp_log("dm row: elements above DM rows are off (the DM list can't make room for them yet)");
    } else if (st == MH_OK && keys && heights) {
        MH_STATUS a = MH_CreateHook(keys, (void*)&keys_hook, (void**)&g_keys_orig);
        MH_STATUS b = MH_CreateHook(heights, (void*)&heights_hook, (void**)&g_heights_orig);
        if (a == MH_OK) a = cinder_enable_hook(keys);
        if (b == MH_OK) b = cinder_enable_hook(heights);
        g_heights_on = a == MH_OK && b == MH_OK;
        vp_log("dm row: list heights @ +%#llx / +%#llx: %s, %s", (unsigned long long)(keys - exe),
               (unsigned long long)(heights - exe), MH_StatusToString(a), MH_StatusToString(b));
    } else {
        vp_log("dm row: the list's row heights not found on this build, no elements above DM rows");
    }
    return st == MH_OK;
}
